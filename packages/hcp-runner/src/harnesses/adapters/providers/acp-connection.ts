import {HARNESS_CONTENT_MAX_BYTES} from "@harness-control/protocol";
import {StringDecoder} from "node:string_decoder";
import {z} from "zod";
import {HarnessAdapterError} from "../types.js";
import {NativeProcess} from "./native-process.js";

/**
 * Agent Client Protocol (https://agentclientprotocol.com) v1 over a child process's stdio:
 * newline-delimited JSON-RPC 2.0. This module owns the wire format, the process, and every
 * request deadline. It knows nothing about HCP turns; the adapter maps sessions onto them.
 */
export const ACP_PROTOCOL_VERSION = 1;

/** Initialize answers immediately on a healthy agent; session setup may start the agent's MCP servers. */
export const ACP_DEADLINES = {initializeMs: 30_000, sessionMs: 120_000, cancelMs: 30_000};
export type AcpDeadlines = typeof ACP_DEADLINES;

// JSON-RPC 2.0 error code ACP reserves for "authentication required".
const ACP_AUTH_REQUIRED = -32000;
const JSON_RPC_METHOD_NOT_FOUND = -32601;

const idSchema = z.union([z.string().min(1).max(512), z.number().int()]);
const messageSchema = z.object({
  jsonrpc: z.literal("2.0").optional(),
  id: idSchema.optional(),
  method: z.string().min(1).optional(),
  params: z.unknown().optional(),
  result: z.unknown().optional(),
  error: z.object({code: z.number().int(), message: z.string()}).passthrough().optional(),
});
type Message = z.infer<typeof messageSchema>;
function parseFrame(line: string): Message | undefined {
  let value: unknown;
  try {value = JSON.parse(line);} catch (error: unknown) {
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
  const parsed = messageSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

export const acpInitializeResultSchema = z.object({
  protocolVersion: z.number().int(),
  agentCapabilities: z.object({
    loadSession: z.boolean().optional(),
    mcpCapabilities: z.object({http: z.boolean().optional()}).passthrough().optional(),
  }).passthrough().optional(),
  agentInfo: z.object({name: z.string().min(1), version: z.string().min(1).optional()}).passthrough().optional(),
  authMethods: z.array(z.object({id: z.string()}).passthrough()).optional(),
}).passthrough();
export type AcpInitializeResult = z.infer<typeof acpInitializeResultSchema>;

/** The agent abilities HCP relies on, normalized once from the initialize response. */
export type AcpAgentProfile = {
  loadSession: boolean;
  mcpHttp: boolean;
  /** `name version` from agentInfo, when the agent reports it. */
  version?: string;
};
export function acpAgentProfile(result: AcpInitializeResult): AcpAgentProfile {
  const info = result.agentInfo;
  return {
    loadSession: result.agentCapabilities?.loadSession === true,
    mcpHttp: result.agentCapabilities?.mcpCapabilities?.http === true,
    ...(info ? {version: info.version ? `${info.name} ${info.version}` : info.name} : {}),
  };
}

/** The agent answered a request with a JSON-RPC error. */
export class AcpRequestError extends HarnessAdapterError {
  constructor(readonly method: string, readonly nativeCode: number, nativeMessage: string) {
    super(nativeCode === ACP_AUTH_REQUIRED ? "acp_auth_required" : "acp_request_failed", nativeCode === ACP_AUTH_REQUIRED
      ? "The ACP agent requires sign-in. Sign in with the agent's own command, then start the session again."
      : `The ACP agent rejected ${method}: ${nativeMessage.slice(0, 500)}`);
  }
}
/** A request outlived its deadline; its outcome is unknown, so the agent process is retired. */
export class AcpUnresponsiveError extends HarnessAdapterError {
  constructor(readonly method: string, readonly deadlineMs: number) {
    super("native_runtime_unresponsive", `The ACP agent did not answer ${method} within ${Math.round(deadlineMs / 1000)} s; its process was stopped.`);
  }
}
export class AcpAgentExitedError extends HarnessAdapterError {
  constructor(detail: string) {super("acp_agent_exited", `The ACP agent process exited (${detail}).`);}
}

export type AcpRequestHandler = (params: unknown) => Promise<unknown>;
type Pending = {method: string; resolve: (value: unknown) => void; reject: (error: Error) => void; deadline?: NodeJS.Timeout};

export class AcpConnection {
  readonly process: NativeProcess;
  readonly #pending = new Map<number, Pending>();
  readonly #handlers = new Map<string, AcpRequestHandler>();
  readonly #decoder = new StringDecoder("utf8");
  #buffer = "";
  #nextId = 1;
  #failure: Error | undefined;
  onNotification: (method: string, params: unknown) => void = () => {};

  constructor(executable: string, args: readonly string[], cwd: string, env: NodeJS.ProcessEnv, readonly deadlines: AcpDeadlines = ACP_DEADLINES) {
    this.process = new NativeProcess(executable, [...args], cwd, env);
    // Agents log to stderr; HCP never parses or retains it because it may contain credentials.
    this.process.child.stderr.resume();
    this.process.child.stdout.on("data", (chunk: Buffer) => this.#read(chunk));
    void this.process.closed.then(() => {
      const {exitCode, signalCode} = this.process.child;
      this.#fail(new AcpAgentExitedError(signalCode ? `signal ${signalCode}` : `exit code ${exitCode ?? "unknown"}`));
    });
  }

  /** The cause that ended this connection, once it has ended. */
  get failure(): Error | undefined {return this.#failure;}

  /**
   * Sends a request. Every request has a deadline except a prompt, whose liveness belongs
   * to the turn's NativeTurnMonitor; `bound` adds a deadline to a running request later.
   */
  request(method: string, params: unknown, deadlineMs: number | "turn_monitor"): {id: number; result: Promise<unknown>} {
    const id = this.#nextId++;
    const result = new Promise<unknown>((resolve, reject) => {
      if (this.#failure) {reject(this.#failure); return;}
      this.#pending.set(id, {method, resolve, reject});
      if (deadlineMs !== "turn_monitor") this.bound(id, deadlineMs);
      this.#write({jsonrpc: "2.0", id, method, params});
    });
    return {id, result};
  }

  /** Arms a deadline on a pending request; expiry stops the agent and fails every request with the same cause. */
  bound(id: number, deadlineMs: number): void {
    const pending = this.#pending.get(id);
    if (!pending || pending.deadline) return;
    if (!Number.isFinite(deadlineMs) || deadlineMs < 1) throw new RangeError("ACP request deadlines must be positive.");
    pending.deadline = setTimeout(() => {void this.retire(new AcpUnresponsiveError(pending.method, deadlineMs));}, deadlineMs);
  }

  notify(method: string, params: unknown): void {
    if (!this.#failure) this.#write({jsonrpc: "2.0", method, params});
  }

  /** Handles an agent-to-client request. Unregistered methods get the standard method-not-found reply. */
  setRequestHandler(method: string, handler: AcpRequestHandler): void {
    if (this.#handlers.has(method)) throw new Error(`An ACP request handler is already registered for ${method}.`);
    this.#handlers.set(method, handler);
  }

  stop(): Promise<void> {
    return this.retire(new HarnessAdapterError("acp_connection_closed", "The ACP agent connection was closed."));
  }

  /** Ends the connection with `cause`: pending requests reject with it and the process group is stopped. */
  async retire(cause: Error): Promise<void> {
    this.#fail(cause);
    await this.process.stop();
  }

  #read(chunk: Buffer): void {
    this.#buffer += this.#decoder.write(chunk);
    let newline: number;
    while (!this.#failure && (newline = this.#buffer.indexOf("\n")) >= 0) {
      const line = this.#buffer.slice(0, newline).trim();
      this.#buffer = this.#buffer.slice(newline + 1);
      if (!line) continue;
      const message = Buffer.byteLength(line) <= HARNESS_CONTENT_MAX_BYTES ? parseFrame(line) : undefined;
      if (message) this.#receive(message);
      else this.#protocolError();
    }
    if (Buffer.byteLength(this.#buffer) > HARNESS_CONTENT_MAX_BYTES) this.#protocolError();
  }

  /** A malformed frame makes every later frame untrustworthy, so the agent is retired. */
  #protocolError(): void {
    this.#buffer = "";
    void this.retire(new HarnessAdapterError("acp_protocol_error", "The ACP agent wrote an invalid JSON-RPC frame to stdout."));
  }

  #receive(message: Message): void {
    if (this.#failure) return;
    if (message.method !== undefined && message.id !== undefined) {
      void this.#answer(message.id, message.method, message.params);
    } else if (message.method !== undefined) {
      this.onNotification(message.method, message.params);
    } else if (typeof message.id === "number") {
      const pending = this.#pending.get(message.id);
      if (!pending) return;
      this.#pending.delete(message.id);
      clearTimeout(pending.deadline);
      if (message.error) pending.reject(new AcpRequestError(pending.method, message.error.code, message.error.message));
      else pending.resolve(message.result ?? null);
    }
  }

  async #answer(id: string | number, method: string, params: unknown): Promise<void> {
    const handler = this.#handlers.get(method);
    if (!handler) {
      this.#write({jsonrpc: "2.0", id, error: {code: JSON_RPC_METHOD_NOT_FOUND, message: `The client does not implement ${method}.`}});
      return;
    }
    let result: unknown;
    try {
      result = await handler(params);
    } catch (error: unknown) {
      if (this.#failure) return;
      if (error instanceof z.ZodError) {
        this.#write({jsonrpc: "2.0", id, error: {code: -32602, message: "Invalid request parameters."}});
        return;
      }
      // An unexpected client failure leaves the agent waiting on an unknown outcome; retire it explicitly.
      this.#write({jsonrpc: "2.0", id, error: {code: -32603, message: "The client could not complete the request."}});
      await this.retire(new HarnessAdapterError("acp_client_request_failed",
        `HCP could not answer the agent's ${method} request: ${error instanceof Error ? error.message : "unknown failure"}`));
      return;
    }
    if (!this.#failure) this.#write({jsonrpc: "2.0", id, result});
  }

  #write(message: object): void {
    this.process.child.stdin.write(`${JSON.stringify(message)}\n`, error => {
      if (error) this.#fail(new HarnessAdapterError("acp_transport_closed", "The ACP agent's input closed."));
    });
  }

  #fail(error: Error): void {
    if (this.#failure) return;
    this.#failure = error;
    for (const pending of this.#pending.values()) {clearTimeout(pending.deadline); pending.reject(error);}
    this.#pending.clear();
  }
}
