import {appendFileSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {dirname} from "node:path";
import type {HcpHarnessEventPayload} from "@harness-control/protocol";
import {z} from "zod";

/** Sections that hold one replaceable record per key. Events are append-only and exits derive from them. */
const recordSections = ["commandReceipts", "localActionReceipts", "providerSetupReceipts", "mcpReviews", "nativeConversations", "nativeWork", "providerAuthentications", "localCalls", "localServerState", "localSubscriptions", "localEvents"] as const;
export type RecordSection = typeof recordSections[number];

const stateChangeSchema = z.discriminatedUnion("op", [
  z.object({op: z.literal("set"), section: z.enum(recordSections), key: z.string(), value: z.unknown()}).strict(),
  z.object({op: z.literal("delete"), section: z.enum(recordSections), key: z.string()}).strict(),
  // `first` is the oldest sequence still retained once the change applies.
  z.object({op: z.literal("event"), event: z.object({session_id: z.string(), sequence: z.number(), event_type: z.string()}).passthrough(), first: z.number()}).strict(),
  z.object({op: z.literal("trim"), session_id: z.string(), first: z.number()}).strict(),
]);
export type StateChange =
  | {op: "set"; section: RecordSection; key: string; value: unknown}
  | {op: "delete"; section: RecordSection; key: string}
  | {op: "event"; event: HcpHarnessEventPayload; first: number}
  | {op: "trim"; session_id: string; first: number};

const journalHeaderSchema = z.object({journal: z.string()}).strict();
// Version 2 names the journal that completes it, so a runner that cannot read journals refuses
// the file instead of silently losing command receipts and event sequences.
const journaledSnapshotSchema = z.object({version: z.literal(2), journal: z.string()}).passthrough();
const COMPACT_MIN_BYTES = 4 * 1024 * 1024;

type Sections = Record<RecordSection, Record<string, unknown>>
  & {events: Record<string, {sequence: number}[]>; exitedSessions: Record<string, true>};

/**
 * One state file: a full snapshot, plus a journal of the changes made since it was written.
 * Every write is on disk before it returns, and costs the change rather than the whole history.
 */
export class JournaledStateFile {
  readonly #path: string;
  readonly #journalPath: string;
  // Absent until this process writes its own snapshot, and again after a failed append, whose
  // partial line must never be followed by another one.
  #journal: {id: string; bytes: number; limit: number} | undefined;
  // Whether the file on disk needs a journal to be complete.
  #journaled = false;

  constructor(path: string) {
    this.#path = path;
    this.#journalPath = `${path}.journal`;
  }

  /** The stored state in snapshot form, or undefined when nothing was stored. The caller validates it. */
  read(): unknown {
    const raw = readIfPresent(this.#path);
    if (raw === undefined) return undefined;
    const stored: unknown = JSON.parse(raw);
    const journaled = journaledSnapshotSchema.safeParse(stored);
    if (!journaled.success) return stored;
    this.#journaled = true;
    const {journal, version: _version, ...sections} = journaled.data;
    const state = sections as unknown as Sections;
    // Keys are external ids, including Object.prototype names.
    for (const key of ["events", "exitedSessions", ...recordSections] as const)
      Object.assign(state, {[key]: Object.assign(Object.create(null), state[key])});
    for (const changes of this.#changesSince(journal)) for (const change of changes) apply(state, change);
    return {...state, version: 1};
  }

  /** Makes one atomic group of changes durable; `state` already contains them. */
  write(state: object, changes: StateChange[]): void {
    const journal = this.#journal;
    if (!journal || journal.bytes >= journal.limit) {
      this.#journal = this.#snapshot(state);
      return;
    }
    const line = `${JSON.stringify(changes)}\n`;
    this.#journal = undefined;
    if (journal.bytes === 0) writeFileSync(this.#journalPath, `${JSON.stringify({journal: journal.id})}\n${line}`, {encoding: "utf8", mode: 0o600});
    else appendFileSync(this.#journalPath, line, {encoding: "utf8", mode: 0o600});
    this.#journal = {...journal, bytes: journal.bytes + Buffer.byteLength(line)};
  }

  /** Folds the journal back into a plain version 1 file, which every runner version reads. */
  close(state: object): void {
    if (!this.#journaled) return;
    this.#journal = undefined;
    this.#replace(JSON.stringify({...compatible(state), version: 1}));
    this.#journaled = false;
    rmSync(this.#journalPath, {force: true});
  }

  #snapshot(state: object): {id: string; bytes: number; limit: number} {
    // A fresh identity detaches the previous journal the moment the snapshot replaces its file.
    const id = randomUUID();
    const content = JSON.stringify({...compatible(state), version: 2, journal: id});
    this.#replace(content);
    this.#journaled = true;
    return {id, bytes: 0, limit: Math.max(COMPACT_MIN_BYTES, content.length)};
  }

  #replace(content: string): void {
    mkdirSync(dirname(this.#path), {recursive: true, mode: 0o700});
    const temporaryPath = `${this.#path}.${process.pid}.tmp`;
    writeFileSync(temporaryPath, `${content}\n`, {encoding: "utf8", mode: 0o600});
    renameSync(temporaryPath, this.#path);
  }

  #changesSince(journal: string): z.infer<typeof stateChangeSchema>[][] {
    const raw = readIfPresent(this.#journalPath);
    // Text after the last newline is a write the process never finished, so nothing depended on it.
    const [header, ...lines] = (raw ?? "").split("\n").slice(0, -1);
    if (header === undefined || journalHeaderSchema.parse(JSON.parse(header)).journal !== journal) return [];
    return lines.map(line => z.array(stateChangeSchema).parse(JSON.parse(line)));
  }
}

/** Earlier runners refuse a file that names a section they do not know, so an unused newer section is left out. */
const newerSections: readonly string[] = ["providerAuthentications", "localCalls", "localServerState", "localSubscriptions", "localEvents"] satisfies RecordSection[];
function compatible(state: object): object {
  return Object.fromEntries(Object.entries(state).filter(([name, section]) => !newerSections.includes(name) || Object.keys(section as object).length));
}

function apply(state: Sections, change: z.infer<typeof stateChangeSchema>): void {
  switch (change.op) {
    case "set": state[change.section][change.key] = change.value; return;
    case "delete": delete state[change.section][change.key]; return;
    case "event": {
      const {session_id: sessionId} = change.event;
      const events = state.events[sessionId] ??= [];
      events.push(change.event);
      while (events[0]!.sequence < change.first) events.shift();
      if (change.event.event_type === "session.exited") state.exitedSessions[sessionId] = true;
      return;
    }
    case "trim": state.events[change.session_id] = (state.events[change.session_id] ?? []).filter(event => event.sequence >= change.first);
  }
}

function readIfPresent(path: string): string | undefined {
  try {return readFileSync(path, "utf8");} catch (error: unknown) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
}
