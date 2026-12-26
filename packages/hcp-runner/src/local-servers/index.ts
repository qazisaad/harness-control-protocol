import {randomUUID} from "node:crypto";
import {join} from "node:path";
import {isDeepStrictEqual} from "node:util";
import {SdkError, SdkErrorCode} from "@modelcontextprotocol/client";
import type {HcpLocalServersUpdatedPayload, HcpLocalSubscriptionsPayload, HcpLocalToolCallPayload, LocalEventItem, LocalToolCallOutcome} from "@harness-control/protocol";
import type {LocalServerConfig} from "../config/index.js";
import {redactValue} from "../mcp/redaction.js";
import type {RunnerStateStore} from "../state/index.js";
import {canonicalHash} from "./canonical.js";
import {LocalEventReader, type LocalEventReaderOptions} from "./events.js";
import {LocalEventOutbox} from "./outbox.js";
import type {LocalServerSession} from "./session.js";
import {LocalServerSupervisor} from "./supervisor.js";

const MAX_CATALOG_BYTES = 512 * 1024;
const MAX_ARGUMENTS_BYTES = 256 * 1024;
const MAX_RESULT_BYTES = 512 * 1024;
const DEFAULT_TIMING: LocalEventReaderOptions["timing"] = {minRestartMs: 1_000, maxRestartMs: 300_000, stableMs: 60_000, eventListMs: 60_000, cursorSaveMs: 60_000};
/** Stays in the receipt when the runner itself stops before the server answered. */
const INTERRUPTED: LocalToolCallOutcome = {outcome: "unknown", message: "The runner stopped before the server answered."};

export type LocalServersOptions = {
  servers: LocalServerConfig[];
  store: RunnerStateStore;
  /** The app connection saved calls and events belong to. */
  credentialId: string | undefined;
  /** Holds one private folder per server. */
  directory: string;
  runnerVersion: string;
  onLog: (message: string) => void;
  timing?: Partial<LocalEventReaderOptions["timing"]>;
};

/** The same `call_id` arrived with different content. */
export class LocalCallMismatchError extends Error {
  constructor() {super("This call_id was already used for a different call.");}
}

/** A known `subscription_id` arrived with different content. */
export class LocalSubscriptionMismatchError extends Error {
  constructor(id: string) {super(`The subscription_id '${id}' was already used for a different subscription.`);}
}

type RunningCall = {payloadHash: string; stop: AbortController; outcome: Promise<LocalToolCallOutcome>};

/** MCP servers this runner keeps running for the app, the one saved answer for every call to them, and their saved events. */
export class LocalServers {
  readonly #servers = new Map<string, LocalServerSupervisor>();
  readonly #readers = new Map<string, LocalEventReader>();
  readonly #outbox: LocalEventOutbox;
  readonly #store: RunnerStateStore;
  readonly #stateId: string;
  readonly #running = new Map<string, RunningCall>();
  readonly #listeners = new Set<() => void>();
  #closing = false;

  constructor(options: LocalServersOptions) {
    this.#store = options.store;
    this.#stateId = options.store.openLocalServerState(options.credentialId, {create: options.servers.length > 0}) ?? randomUUID();
    this.#outbox = new LocalEventOutbox(options.store);
    const timing = {...DEFAULT_TIMING, ...options.timing};
    const changed = () => {for (const listener of this.#listeners) listener();};
    for (const config of options.servers) {
      const server = new LocalServerSupervisor({config, timing,
        directory: join(options.directory, config.id), runnerVersion: options.runnerVersion, onLog: options.onLog,
        catalogFits: bytes => [...this.#servers].reduce((sum, [id, server]) => id === config.id ? sum : sum + server.catalogBytes, bytes) <= MAX_CATALOG_BYTES,
        onChange: () => {reader.sync(); changed();}});
      const reader = new LocalEventReader({server, store: options.store, outbox: this.#outbox, timing, onChange: changed});
      this.#servers.set(config.id, server);
      this.#readers.set(config.id, reader);
    }
  }

  start(): void {for (const server of this.#servers.values()) server.start();}

  async close(): Promise<void> {
    this.#closing = true;
    // First, so nothing is recorded once the state file is closed.
    for (const reader of this.#readers.values()) reader.close();
    await Promise.all([...this.#servers.values()].map(server => server.close()));
    await Promise.allSettled([...this.#running.values()].map(call => call.outcome));
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {this.#listeners.delete(listener);};
  }

  /** Event fields are only for an app that asked for events. */
  report({events}: {events: boolean} = {events: false}): HcpLocalServersUpdatedPayload {
    return {state_id: this.#stateId, servers: [...this.#servers].map(([id, {report: {events: types = [], ...report}}]) =>
      events ? {...report, events: types, rejected_subscriptions: this.#readers.get(id)?.rejected ?? []} : report)};
  }

  /** Saves the full set of wanted events, and starts and stops reading to match. */
  subscribeEvents({items}: HcpLocalSubscriptionsPayload): void {
    for (const item of items) {
      const saved = this.#store.localSubscription(item.subscription_id);
      if (saved && !isDeepStrictEqual(saved.subscription, item)) throw new LocalSubscriptionMismatchError(item.subscription_id);
    }
    // Without the server there is nothing to read. The app sends the set again when the server is there.
    this.#store.setLocalSubscriptions(items.filter(item => this.#servers.has(item.server_id) || this.#store.localSubscription(item.subscription_id)));
    for (const reader of this.#readers.values()) reader.sync();
    this.#outbox.release();
    for (const listener of this.#listeners) listener();
  }

  onEvent(listener: () => void): () => void {return this.#outbox.subscribe(listener);}

  /** The oldest unconfirmed events that fit in one message; empty when there are none. */
  nextEvents(): LocalEventItem[] {return this.#outbox.next();}

  commitEvents(throughSequence: number): void {this.#outbox.commit(throughSequence);}

  /** A server is about to report that it is ready or why it is not. */
  get starting(): boolean {return [...this.#servers.values()].some(server => server.report.state === "starting");}

  hasRunningCalls(): boolean {return this.#running.size > 0;}

  /** Runs a new call once. A known call is answered from what was saved, whatever has changed since. */
  async call(payload: HcpLocalToolCallPayload): Promise<LocalToolCallOutcome> {
    const payloadHash = canonicalHash(payload);
    const known = this.#running.get(payload.call_id) ?? this.#store.getLocalCall(payload.call_id);
    if (known) {
      if (known.payloadHash !== undefined && known.payloadHash !== payloadHash) throw new LocalCallMismatchError();
      return known.outcome;
    }
    const stop = new AbortController();
    const outcome = this.#execute(payload, payloadHash, stop.signal).finally(() => {this.#running.delete(payload.call_id);});
    this.#running.set(payload.call_id, {payloadHash, stop, outcome});
    return outcome;
  }

  /** Stops a running call, or makes sure that one which has not arrived never starts. */
  async cancel(callId: string): Promise<LocalToolCallOutcome> {
    const running = this.#running.get(callId);
    if (running) {running.stop.abort(); return running.outcome;}
    const saved = this.#store.getLocalCall(callId);
    if (saved) return saved.outcome;
    const outcome: LocalToolCallOutcome = {outcome: "not_sent", reason_code: "cancelled"};
    this.#store.saveLocalCall(callId, {outcome});
    return outcome;
  }

  async #execute(payload: HcpLocalToolCallPayload, payloadHash: string, stop: AbortSignal): Promise<LocalToolCallOutcome> {
    const save = (outcome: LocalToolCallOutcome) => {this.#store.saveLocalCall(payload.call_id, {payloadHash, outcome}); return outcome;};
    const server = this.#servers.get(payload.server_id);
    // A runner that just started takes calls before its servers are up.
    await server?.started(Date.parse(payload.not_after), stop);
    const session = await server?.current();
    // Nothing waits between these checks and the call, so what they prove is still true when the server receives it.
    const refusal = refuse(payload, server, session, stop);
    if (refusal || !session) {
      const outcome: LocalToolCallOutcome = {outcome: "not_sent", reason_code: refusal ?? "not_ready"};
      // Stopping the runner decides nothing: the app asks again, and the next runner can still make the call.
      return this.#closing && outcome.reason_code === "not_ready" ? outcome : save(outcome);
    }
    save(INTERRUPTED);
    return save(await send(session, payload, stop));
  }
}

type Refusal = Extract<LocalToolCallOutcome, {outcome: "not_sent"}>["reason_code"];

function refuse(payload: HcpLocalToolCallPayload, server: LocalServerSupervisor | undefined, session: LocalServerSession | undefined,
  stop: AbortSignal): Refusal | undefined {
  if (stop.aborted) return "cancelled";
  if (!server?.allows(payload.tool)) return "not_allowed";
  if (!session) return "not_ready";
  const {account, tools} = server.report;
  if (tools.find(tool => tool.name === payload.tool)?.revision !== payload.tool_revision) return "tool_changed";
  if (account?.id !== payload.account_id) return "account_changed";
  if (Buffer.byteLength(JSON.stringify(payload.arguments)) > MAX_ARGUMENTS_BYTES) return "invalid_arguments";
  if (Date.now() > Date.parse(payload.not_after)) return "too_late";
  return undefined;
}

async function send(session: LocalServerSession, payload: HcpLocalToolCallPayload, stop: AbortSignal): Promise<LocalToolCallOutcome> {
  try {
    const result = await session.call(payload.tool, payload.arguments, {signal: stop, timeoutMs: payload.timeout_ms});
    const fits = Buffer.byteLength(JSON.stringify(result)) <= MAX_RESULT_BYTES;
    return {outcome: "completed", is_error: result.isError === true, result: fits ? result : null};
  } catch (error) {
    // The server may have received the call, so every failure from here on has the same meaning.
    return {outcome: "unknown", message: unknownMessage(error, stop)};
  }
}

function unknownMessage(error: unknown, stop: AbortSignal): string {
  if (stop.aborted) return "The call was stopped while it ran.";
  if (error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout) return "The server did not answer in time.";
  if (error instanceof SdkError && error.code === SdkErrorCode.ConnectionClosed) return "The server stopped before it answered.";
  return String(redactValue(error instanceof Error ? error.message : String(error))).slice(0, 1000) || "The call failed.";
}
