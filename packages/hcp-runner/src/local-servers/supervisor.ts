import {existsSync, mkdirSync, renameSync, statSync, writeFileSync, appendFileSync} from "node:fs";
import {join} from "node:path";
import {setTimeout as delay} from "node:timers/promises";
import {isDeepStrictEqual} from "node:util";
import {localServerSchema, type LocalServer} from "@harness-control/protocol";
import type {LocalServerConfig} from "../config/index.js";
import {redactValue} from "../mcp/redaction.js";
import {listEventTypes} from "./events.js";
import {LocalServerSession, type LocalServerStatus} from "./session.js";

const LOG_MAX_BYTES = 1024 * 1024;

export type LocalServerTiming = {
  /** First wait before a stopped server is started again; it doubles up to `maxRestartMs`. */
  minRestartMs: number;
  maxRestartMs: number;
  /** A server that worked this long starts again from the first wait. */
  stableMs: number;
  /** How often the event types are read again. MCP has no change notice for them. */
  eventListMs: number;
};

export type LocalServerSupervisorOptions = {
  config: LocalServerConfig;
  /** Private to this server: working folder by default, its log and its lock. */
  directory: string;
  runnerVersion: string;
  timing: LocalServerTiming;
  /** Whether this many bytes of tools and events still fit in the report beside the other servers. */
  catalogFits: (bytes: number) => boolean;
  onChange: () => void;
  onLog: (message: string) => void;
};

/** Keeps one server running and knows its current state. A failure here never reaches anything else in the runner. */
export class LocalServerSupervisor {
  readonly #options: LocalServerSupervisorOptions;
  readonly #allowed: ReadonlySet<string> | undefined;
  readonly #allowedEvents: ReadonlySet<string>;
  readonly #stop = new AbortController();
  #report: LocalServer;
  #session: LocalServerSession | undefined;
  #running: Promise<void> | undefined;
  #readEvents: () => void = () => undefined;
  #endStart!: () => void;
  readonly #started = new Promise<void>(resolve => {this.#endStart = resolve;});

  constructor(options: LocalServerSupervisorOptions) {
    this.#options = options;
    this.#allowed = options.config.allowed_tools ? new Set(options.config.allowed_tools) : undefined;
    this.#allowedEvents = new Set(options.config.allowed_events);
    this.#report = {id: options.config.id, label: options.config.label, state: "starting", tools: [], events: []};
  }

  get report(): LocalServer {return this.#report;}
  get catalogBytes(): number {return catalogBytes(this.#report);}
  allows(tool: string): boolean {return !this.#allowed || this.#allowed.has(tool);}
  allowsEvent(event: string): boolean {return this.#allowedEvents.has(event);}
  /** The running server while its state is `ready`. */
  get ready(): LocalServerSession | undefined {return this.#report.state === "ready" ? this.#session : undefined;}
  /** Reads the event types again; a change arrives as a new report. */
  refreshEvents(): void {this.#readEvents();}

  start(): void {this.#running ??= this.#run();}

  async close(): Promise<void> {
    this.#stop.abort();
    this.#endStart();
    await this.#running;
  }

  /** Waits while the server has not said yet whether it works, at most until `deadline`. */
  async started(deadline: number, signal: AbortSignal): Promise<void> {
    if (this.#report.state !== "starting") return;
    const timer = new AbortController();
    const aborted = delay(Math.max(0, deadline - Date.now()), undefined, {signal: AbortSignal.any([signal, timer.signal])}).catch(() => undefined);
    await Promise.race([this.#started, aborted]);
    timer.abort();
  }

  /** The running server with its sign-in status read just now, or undefined when it cannot take a call. */
  async current(): Promise<LocalServerSession | undefined> {
    const session = this.ready;
    if (!session) return undefined;
    try {this.#applyStatus(session, await session.status());} catch (error) {
      if (!(error instanceof Error)) throw error;
      return undefined;
    }
    return session === this.ready ? session : undefined;
  }

  async #run(): Promise<void> {
    const {minRestartMs, maxRestartMs, stableMs} = this.#options.timing;
    let wait = minRestartMs;
    while (!this.#stop.signal.aborted) {
      const started = Date.now();
      try {await this.#serve();} catch (error) {
        // The one place where every way a server can fail ends: it is reported, and the server is tried again.
        const message = this.safe(error instanceof Error ? error.message : String(error));
        if (this.#stop.signal.aborted) break;
        this.#update({state: "failed", message, account: undefined});
        this.#options.onLog(`Local server '${this.#options.config.id}': ${message}`);
      }
      if (Date.now() - started >= stableMs) wait = minRestartMs;
      await delay(wait, undefined, {signal: this.#stop.signal}).catch(() => undefined);
      wait = Math.min(wait * 2, maxRestartMs);
    }
  }

  /** Runs the server until it stops, and always throws the reason. */
  async #serve(): Promise<never> {
    const {config, directory, runnerVersion} = this.#options;
    mkdirSync(directory, {recursive: true, mode: 0o700});
    const session = await LocalServerSession.open({command: config.command, args: config.args, env: config.env, cwd: config.cwd ?? directory,
      lockPath: join(directory, "process.lock"), onStderr: chunk => this.#log(chunk)}, runnerVersion, this.#stop.signal)
      .catch((error: unknown) => {throw this.#startError(error);});
    let eventTimer: NodeJS.Timeout | undefined;
    try {
      let fail: (reason: unknown) => void = () => undefined;
      const failed = new Promise<never>((_, reject) => {fail = reject;});
      failed.catch(() => undefined);
      // Reads run one after another, so an older answer never replaces a newer one.
      let reads: Promise<void> = Promise.resolve();
      const read = (task: () => Promise<void>) => {
        reads = reads.then(task);
        reads.catch(fail);
        return reads;
      };
      const updateCatalog = (change: Partial<Pick<LocalServer, "tools" | "events">>) => {
        if (!this.#options.catalogFits(catalogBytes({...this.#report, ...change})))
          throw new Error("This server's list of tools and events is too large to report. List fewer in `allowed_tools` and `allowed_events`.");
        this.#update(change);
      };
      const readTools = async () => {updateCatalog({tools: await session.tools(this.#allowed)});};
      const readEvents = async () => {updateCatalog({events: await listEventTypes(session.events, this.#allowedEvents)});};
      this.#readEvents = () => {void read(readEvents).catch(() => undefined);};
      if (this.#allowedEvents.size) eventTimer = setInterval(this.#readEvents, this.#options.timing.eventListMs);
      const readStatus = async () => {this.#applyStatus(session, await session.status());};
      await Promise.race([failed, session.ended, (async () => {
        await session.watch({tools: () => {void read(readTools).catch(() => undefined);}, status: () => {void read(readStatus).catch(() => undefined);},
          lost: () => fail(new Error("The server stopped sending updates."))});
        await read(readTools);
        await read(readEvents);
        this.#session = session;
        await read(readStatus);
      })()]);
      await Promise.race([failed, session.ended]);
      throw new Error(`${session.exitMessage} Its own output is in server.log in this server's folder on the computer.`);
    } finally {
      clearInterval(eventTimer);
      this.#readEvents = () => undefined;
      this.#session = undefined;
      await session.close();
    }
  }

  #applyStatus(session: LocalServerSession, status: LocalServerStatus): void {
    if (session !== this.#session) return;
    this.#update({state: status.state, message: status.message === undefined ? undefined : this.safe(status.message), account: status.account});
  }

  #update(change: {[K in keyof LocalServer]?: LocalServer[K] | undefined}): void {
    const {message, account, ...rest} = {...this.#report, ...change};
    const next = localServerSchema.parse({...rest, ...(message ? {message} : {}), ...(account ? {account} : {})});
    if (isDeepStrictEqual(next, this.#report)) return;
    this.#report = next;
    if (next.state !== "starting") this.#endStart();
    this.#options.onChange();
  }

  /** Apps save and show messages, so neither a credential nor a configured value may be in one. */
  safe(message: string): string {
    let text = String(redactValue(message));
    for (const value of Object.values(this.#options.config.env)) if (value.length >= 8) text = text.replaceAll(value, "[redacted]");
    return text.slice(0, 1000) || "The server failed.";
  }

  #startError(error: unknown): unknown {
    if (error instanceof Error && "code" in error && (error.code === "ENOENT" || error.code === "EACCES"))
      return new Error(`The command '${this.#options.config.command}' could not be started. Check \`command\` and \`cwd\` in the runner configuration.`, {cause: error});
    return error;
  }

  /** The server's own output stays on the computer: it can hold a sign-in code. */
  #log(chunk: Buffer): void {
    const path = join(this.#options.directory, "server.log");
    if (!existsSync(path)) writeFileSync(path, "", {mode: 0o600});
    else if (statSync(path).size > LOG_MAX_BYTES) {renameSync(path, `${path}.1`); writeFileSync(path, "", {mode: 0o600});}
    appendFileSync(path, chunk);
  }
}

function catalogBytes({tools, events}: Pick<LocalServer, "tools" | "events">): number {return Buffer.byteLength(JSON.stringify([tools, events]));}
