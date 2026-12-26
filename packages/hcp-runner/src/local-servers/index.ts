import {randomUUID} from "node:crypto";
import {join} from "node:path";
import {SdkError, SdkErrorCode} from "@modelcontextprotocol/client";
import type {HcpLocalServersUpdatedPayload, HcpLocalToolCallPayload, LocalToolCallOutcome} from "@harness-control/protocol";
import type {LocalServerConfig} from "../config/index.js";
import {redactValue} from "../mcp/redaction.js";
import type {RunnerStateStore} from "../state/index.js";
import {canonicalHash} from "./canonical.js";
import type {LocalServerSession} from "./session.js";
import {LocalServerSupervisor, type LocalServerTiming} from "./supervisor.js";

const MAX_CATALOG_BYTES = 512 * 1024;
const MAX_ARGUMENTS_BYTES = 256 * 1024;
const MAX_RESULT_BYTES = 512 * 1024;
const DEFAULT_TIMING: LocalServerTiming = {minRestartMs: 1_000, maxRestartMs: 300_000, stableMs: 60_000};
/** Stays in the receipt when the runner itself stops before the server answered. */
const INTERRUPTED: LocalToolCallOutcome = {outcome: "unknown", message: "The runner stopped before the server answered."};

export type LocalServersOptions = {
  servers: LocalServerConfig[];
  store: RunnerStateStore;
  /** The app connection saved calls belong to. */
  credentialId: string | undefined;
  /** Holds one private folder per server. */
  directory: string;
  runnerVersion: string;
  onLog: (message: string) => void;
  timing?: Partial<LocalServerTiming>;
};

/** The same `call_id` arrived with different content. */
export class LocalCallMismatchError extends Error {
  constructor() {super("This call_id was already used for a different call.");}
}

type RunningCall = {payloadHash: string; stop: AbortController; outcome: Promise<LocalToolCallOutcome>};

/** MCP servers this runner keeps running for the app, and the one saved answer for every call to them. */
export class LocalServers {
  readonly #servers = new Map<string, LocalServerSupervisor>();
  readonly #store: RunnerStateStore;
  readonly #stateId: string;
  readonly #running = new Map<string, RunningCall>();
  readonly #listeners = new Set<() => void>();

  constructor(options: LocalServersOptions) {
    this.#store = options.store;
    this.#stateId = options.store.openLocalServerState(options.credentialId, {create: options.servers.length > 0}) ?? randomUUID();
    for (const config of options.servers) this.#servers.set(config.id, new LocalServerSupervisor({config,
      directory: join(options.directory, config.id), runnerVersion: options.runnerVersion, onLog: options.onLog,
      timing: {...DEFAULT_TIMING, ...options.timing},
      catalogFits: bytes => [...this.#servers].reduce((sum, [id, server]) => id === config.id ? sum : sum + server.catalogBytes, bytes) <= MAX_CATALOG_BYTES,
      onChange: () => {for (const listener of this.#listeners) listener();}}));
  }

  start(): void {for (const server of this.#servers.values()) server.start();}

  async close(): Promise<void> {
    await Promise.all([...this.#servers.values()].map(server => server.close()));
    await Promise.allSettled([...this.#running.values()].map(call => call.outcome));
  }

  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {this.#listeners.delete(listener);};
  }

  report(): HcpLocalServersUpdatedPayload {
    return {state_id: this.#stateId, servers: [...this.#servers.values()].map(server => server.report)};
  }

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
    const session = await server?.current();
    // Nothing waits between these checks and the call, so what they prove is still true when the server receives it.
    const refusal = refuse(payload, server, session, stop);
    if (refusal || !session) return save({outcome: "not_sent", reason_code: refusal ?? "not_ready"});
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
