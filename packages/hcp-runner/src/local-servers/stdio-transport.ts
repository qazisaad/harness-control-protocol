import {spawn, type ChildProcess} from "node:child_process";
import {closeSync, openSync} from "node:fs";
import {setTimeout as delay} from "node:timers/promises";
import {ReadBuffer, serializeMessage, type JSONRPCMessage, type Transport} from "@modelcontextprotocol/client";
import {getDefaultEnvironment} from "@modelcontextprotocol/client/stdio";
import {tryLock} from "fs-native-extensions";

const STOP_STEP_MS = 2_000;
const EARLIER_COPY_WAIT_MS = 10_000;

export class EarlierCopyRunningError extends Error {
  constructor() {super("An earlier copy of this server is still running.");}
}

export type LocalServerTransportOptions = {
  command: string;
  args: string[];
  env: Record<string, string>;
  cwd: string;
  /** Held by the server process itself, so it outlives a killed runner. */
  lockPath: string;
  onStderr: (chunk: Buffer) => void;
};

/**
 * Runs one server process, and never two. The library's own stdio transport starts a second copy to learn the
 * server's protocol version, which can disturb a login that allows one session; any other transport is asked in place.
 */
export class LocalServerTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: <T extends JSONRPCMessage>(message: T) => void;
  readonly #options: LocalServerTransportOptions;
  readonly #input = new ReadBuffer();
  #child: ChildProcess | undefined;
  #ended: Promise<void> = Promise.resolve();
  #stopping = false;
  #exited = false;
  /** How the process ended, if it ended by itself. */
  exit: {code: number | null; signal: NodeJS.Signals | null} | undefined;

  constructor(options: LocalServerTransportOptions) {this.#options = options;}

  // The library recognizes a stdio transport by these two members.
  get pid(): number | null {return this.#child?.pid ?? null;}
  readonly stderr = null;

  async start(): Promise<void> {
    if (this.#child) throw new Error("This server process was already started.");
    const {command, args, env, cwd, lockPath, onStderr} = this.#options;
    const lock = await takeProcessLock(lockPath);
    try {
      // Stopped while it waited for the lock, when there was no process to stop yet.
      if (this.#stopping) throw new Error("The server was stopped before it started.");
      const child = spawn(command, args, {cwd, env: {...getDefaultEnvironment(), ...env}, shell: false, windowsHide: true,
        // Its own group, so launchers such as npx and uv stop together with the server they start,
        // and Ctrl+C in the runner's terminal does not cut a running call short.
        detached: process.platform !== "win32",
        stdio: ["pipe", "pipe", "pipe", ...(lock === undefined ? [] : [lock])]});
      this.#child = child;
      child.stdout!.on("data", (chunk: Buffer) => this.#receive(chunk));
      child.stderr!.on("data", onStderr);
      for (const stream of [child.stdin!, child.stdout!, child.stderr!]) stream.on("error", error => this.onerror?.(error));
      this.#ended = new Promise(resolve => child.once("close", (code, signal) => {
        this.#exited = true;
        if (!this.#stopping) this.exit = {code, signal};
        resolve();
        this.onclose?.();
      }));
      await new Promise<void>((resolve, reject) => {
        child.once("spawn", resolve);
        child.on("error", error => {reject(error); this.onerror?.(error);});
      });
    } finally {if (lock !== undefined) closeSync(lock);}
  }

  async send(message: JSONRPCMessage): Promise<void> {
    const input = this.#child?.stdin;
    if (!input?.writable) throw new Error("The server is not running.");
    await new Promise<void>((resolve, reject) => {input.write(serializeMessage(message), error => error ? reject(error) : resolve());});
  }

  /** Resolves when the process has ended. */
  async close(): Promise<void> {
    const child = this.#child;
    if (this.#exited) return;
    this.#stopping = true;
    if (!child) return;
    child.stdin!.end();
    for (const signal of ["SIGTERM", "SIGKILL"] as const) {
      if (await this.#endsWithin(STOP_STEP_MS)) return;
      signalGroup(child, signal);
    }
    await this.#endsWithin(STOP_STEP_MS);
  }

  async #endsWithin(ms: number): Promise<boolean> {
    const timer = new AbortController();
    const ended = await Promise.race([this.#ended.then(() => true), delay(ms, false, {signal: timer.signal}).catch(() => false)]);
    timer.abort();
    return ended;
  }

  #receive(chunk: Buffer): void {
    try {this.#input.append(chunk);} catch (error) {
      // More than the library's buffer without a line end: this is not an MCP server.
      if (!(error instanceof Error)) throw error;
      this.onerror?.(error);
      void this.close();
      return;
    }
    for (;;) {
      try {
        const message = this.#input.readMessage();
        if (message === null) return;
        this.onmessage?.(message);
      } catch (error) {
        // One line that is not MCP, such as a stray print. The next line may be valid.
        if (!(error instanceof Error)) throw error;
        this.onerror?.(error);
      }
    }
  }
}

function signalGroup(child: ChildProcess, signal: NodeJS.Signals): void {
  if (process.platform === "win32" || child.pid === undefined) {child.kill(signal); return;}
  try {process.kill(-child.pid, signal);} catch (error) {
    if (!(error instanceof Error && "code" in error && error.code === "ESRCH")) throw error;
  }
}

/**
 * A server started by a runner that was killed can still be finishing. The lock belongs to the open file, which the
 * server inherits, so it is free only when that server has ended. Windows has no such inheritance.
 */
async function takeProcessLock(path: string): Promise<number | undefined> {
  if (process.platform === "win32") return undefined;
  for (const deadline = Date.now() + EARLIER_COPY_WAIT_MS;; await delay(100)) {
    const file = openSync(path, "a+", 0o600);
    if (tryLock(file)) return file;
    closeSync(file);
    if (Date.now() >= deadline) throw new EarlierCopyRunningError();
  }
}
