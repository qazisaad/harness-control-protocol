import { createHash, randomUUID } from "node:crypto";
import { closeSync, existsSync, linkSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { tryLock } from "fs-native-extensions";
import { z } from "zod";
import { normalizeControlPlaneUrl } from "./pairing/index.js";

const ownerSchema = z.object({ version: z.literal(1), pid: z.number().int().positive(), token: z.string().uuid() }).strict();

export const HCP_RUNNER_SERVICE_NAME_ENV = "HCP_RUNNER_SERVICE_NAME";

export type ConnectionOwnerMode = "service" | "terminal" | "detached";

const provenanceSchema = z.object({
  version: z.literal(1),
  pid: z.number().int().positive(),
  token: z.string().uuid(),
  mode: z.enum(["service", "terminal", "detached"]),
  service_name: z.string().min(1).optional(),
  has_tty: z.boolean(),
  started_at: z.string().min(1),
}).strict();

export type ConnectionOwnerInfo = {
  pid: number;
  token: string;
  mode?: ConnectionOwnerMode;
  serviceName?: string;
  hasTty?: boolean;
  startedAt?: string;
};

export type ConnectionOwnerOptions = {
  mode?: ConnectionOwnerMode;
  serviceName?: string;
  hasTty?: boolean;
};

export const ALREADY_RUNNING = "HCP is already running for this server. Check the connection status in your app. To restart a terminal connection, press Ctrl+C in that terminal, then run this command again. For a background service, use `hcp-runner service status <control-plane-url>`.";

/** The optional opaque key separates local state for grants on one server. */
export function connectionKey(runnerId: string): string | undefined {
  return /[.]hcp-([a-f0-9]{32})$/.exec(runnerId)?.[1];
}

export function parseConnection(args: string[]): { args: string[]; connection?: string } {
  const index = args.indexOf("--connection");
  if (index === -1) return { args };
  const connection = args[index + 1];
  if (!connection || !/^[a-f0-9]{32}$/.test(connection) || args.lastIndexOf("--connection") !== index)
    throw new Error("--connection requires one 32-character lowercase hex key.");
  return { args: [...args.slice(0, index), ...args.slice(index + 2)], connection };
}

export function connectionDirectory(controlPlaneUrl: string, home: string = homedir(), connection?: string): string {
  const key = createHash("sha256").update(normalizeControlPlaneUrl(controlPlaneUrl) + (connection ? "\0" + connection : "")).digest("hex").slice(0, 16);
  return join(home, ".hcp-runner", "connections", key);
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error ? String(error.code) : undefined;
}

function readMarker(path: string): string | undefined {
  try { return readFileSync(path, "utf8"); }
  catch (error) { if (errorCode(error) !== "ENOENT") throw error; return undefined; }
}

function takeLock(path: string): number | undefined {
  // This inode must remain in place: unlinking it would let two owners lock different files.
  const fd = openSync(path, "a+", 0o600);
  try { if (tryLock(fd)) return fd; }
  catch (error) { closeSync(fd); throw error; }
  closeSync(fd);
  return undefined;
}

function checkLegacyOwner(marker: string, path: string): void {
  let parsed: unknown;
  try { parsed = JSON.parse(marker); }
  catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new Error(`HCP cannot identify the older runner lock at ${path}. No files were removed. Stop any older HCP runner and contact support with this path.`);
  }
  // New owners are proved absent by the OS lock, even if their PID has been reused.
  if (ownerSchema.safeParse(parsed).success) return;
  if (!Number.isSafeInteger(parsed) || typeof parsed !== "number" || parsed <= 0) {
    throw new Error(`HCP cannot identify the older runner lock at ${path}. No files were removed. Stop any older HCP runner and contact support with this path.`);
  }
  try { process.kill(parsed, 0); }
  catch (error) {
    if (errorCode(error) === "ESRCH") return;
    throw new Error(`HCP cannot verify whether process ${parsed} still owns this connection. No files were removed. Check that process before restarting.`, { cause: error });
  }
  throw new Error(`An older HCP runner may still be running (process ${parsed}). Press Ctrl+C in its terminal, then run this command again. No files were removed.`);
}

function resolveProvenance(pid: number, token: string, options?: ConnectionOwnerOptions): string {
  const envServiceName = process.env[HCP_RUNNER_SERVICE_NAME_ENV]?.trim() || undefined;
  const serviceName = options?.serviceName ?? envServiceName;
  const hasTty = options?.hasTty ?? (serviceName ? false : Boolean(process.stdin.isTTY || process.stdout.isTTY));
  const mode: ConnectionOwnerMode = options?.mode ?? (serviceName ? "service" : hasTty ? "terminal" : "detached");
  return JSON.stringify({
    version: 1,
    pid,
    token,
    mode,
    ...(serviceName ? { service_name: serviceName } : {}),
    has_tty: hasTty,
    started_at: new Date().toISOString(),
  });
}

function writeAtomic(path: string, content: string): void {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, content, { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

/** Reads the current lock holder's metadata without mutating any lock files. */
export function inspectConnectionOwner(directory: string): ConnectionOwnerInfo | undefined {
  const rawMarker = readMarker(join(directory, "runner.json.lock"));
  if (rawMarker === undefined) return undefined;
  let parsedMarker: unknown;
  try { parsedMarker = JSON.parse(rawMarker); }
  catch { return undefined; }
  const marker = ownerSchema.safeParse(parsedMarker);
  if (!marker.success) return undefined;

  const info: ConnectionOwnerInfo = { pid: marker.data.pid, token: marker.data.token };
  const rawProvenance = readMarker(join(directory, "runner.owner.json"));
  if (rawProvenance !== undefined) {
    try {
      const provenance = provenanceSchema.safeParse(JSON.parse(rawProvenance));
      if (provenance.success && provenance.data.token === marker.data.token && provenance.data.pid === marker.data.pid) {
        info.mode = provenance.data.mode;
        if (provenance.data.service_name) info.serviceName = provenance.data.service_name;
        info.hasTty = provenance.data.has_tty;
        info.startedAt = provenance.data.started_at;
      }
    } catch {
      // Ignore malformed sidecar provenance; pid/token from runner.json.lock remain authoritative.
    }
  }
  return info;
}

/** Side-effect-free probe of whether another live process currently holds the OS connection lock. */
export function probeConnectionOwner(directory: string): { locked: false } | { locked: true; owner?: ConnectionOwnerInfo } {
  const ownerPath = join(directory, "runner.owner");
  if (!existsSync(ownerPath)) return { locked: false };
  const fd = takeLock(ownerPath);
  if (fd !== undefined) {
    closeSync(fd);
    return { locked: false };
  }
  const owner = inspectConnectionOwner(directory);
  return owner ? { locked: true, owner } : { locked: true };
}

export class ConnectionOwnership {
  readonly #fd: number;
  readonly #markerPath: string;
  readonly #marker: string;
  readonly #provenancePath: string;
  readonly #provenance: string;
  #released = false;

  private constructor(fd: number, markerPath: string, marker: string, provenancePath: string, provenance: string) {
    this.#fd = fd;
    this.#markerPath = markerPath;
    this.#marker = marker;
    this.#provenancePath = provenancePath;
    this.#provenance = provenance;
    process.once("exit", this.release);
  }

  static acquire(directory: string, options?: ConnectionOwnerOptions): ConnectionOwnership | "already_running" {
    mkdirSync(directory, { recursive: true, mode: 0o700 });
    const fd = takeLock(join(directory, "runner.owner"));
    if (fd === undefined) return "already_running";
    const token = randomUUID();
    const markerPath = join(directory, "runner.json.lock");
    const provenancePath = join(directory, "runner.owner.json");
    const marker = JSON.stringify({ version: 1, pid: process.pid, token });
    const provenance = resolveProvenance(process.pid, token, options);
    const temporary = `${markerPath}.${randomUUID()}.tmp`;
    try {
      const prior = readMarker(markerPath);
      if (prior !== undefined) checkLegacyOwner(prior, markerPath);
      writeFileSync(temporary, marker, { flag: "wx", mode: 0o600 });
      if (prior === undefined) {
        // An older CLI does not take the OS lock, so publication must also be exclusive.
        try { linkSync(temporary, markerPath); }
        catch (error) {
          if (errorCode(error) !== "EEXIST") throw error;
          throw new Error("Another HCP command started setup. Let it finish, then run this command again.");
        }
      } else {
        renameSync(temporary, markerPath);
        console.log("Recovered the previous HCP connection. Reusing saved setup.");
      }
      // Keep runner.json.lock strictly v1 for older CLI compatibility; publish richer provenance beside it.
      writeAtomic(provenancePath, provenance);
      return new ConnectionOwnership(fd, markerPath, marker, provenancePath, provenance);
    } catch (error) {
      closeSync(fd);
      throw error;
    } finally {
      if (existsSync(temporary)) unlinkSync(temporary);
    }
  }

  release = (): void => {
    if (this.#released) return;
    this.#released = true;
    process.removeListener("exit", this.release);
    try {
      if (readMarker(this.#provenancePath) === this.#provenance) unlinkSync(this.#provenancePath);
      if (readMarker(this.#markerPath) === this.#marker) unlinkSync(this.#markerPath);
    } finally { closeSync(this.#fd); }
  };
}

export type StateOwnership = { path: string; release: () => void };

export function acquireStateOwnership(path: string): StateOwnership {
  const absolute = resolve(path);
  mkdirSync(dirname(absolute), { recursive: true, mode: 0o700 });
  const canonical = existsSync(absolute) ? realpathSync(absolute) : join(realpathSync(dirname(absolute)), basename(absolute));
  const fd = takeLock(`${canonical}.owner`);
  if (fd === undefined) throw new Error("This runner's saved state is already in use by another HCP process. Stop that runner before starting another connection.");
  let released = false;
  return { path: canonical, release: () => { if (!released) { released = true; closeSync(fd); } } };
}
