import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

import { loadRunnerConfig } from "../config/index.js";
import { savedConfigPath } from "../connect.js";
import { ConnectionOwnership, connectionDirectory, inspectConnectionOwner, probeConnectionOwner } from "../ownership.js";
import { loadRunnerCredential, normalizeControlPlaneUrl } from "../pairing/index.js";
import type { ProviderPackageInstaller } from "../provider-setup/index.js";
import { runnerLogPath, serviceName } from "./definition.js";
import { ServiceCommandError, type ServiceCommandRunner, type ServiceManager, type ServiceState } from "./manager.js";
import { readRunnerReady, type RunnerReady } from "./ready.js";
import { RUNNER_PACKAGE, RunnerRuntime } from "./runtime.js";
import { SERVICE_STOP_TIMEOUT_SECONDS } from "../host/drain.js";

export { ServiceUnsupportedPlatformError } from "./manager.js";

/** A step the user must take first, or a start that failed its health check. The message says what to do. */
export class RunnerServiceError extends Error {
  override name = "RunnerServiceError";
}

export type ProcessInspection = {
  alive: boolean;
  /** True only when the live process command line matches an HCP runner. */
  isHcpRunner: boolean;
  /** Controlling terminal name (e.g. `ttys004`), or `undefined` when detached/headless. */
  tty?: string;
};

export type ServiceLifecycleOptions = {
  connection?: string | undefined;
  /** Also stop an interactive terminal runner holding this connection. */
  replace?: boolean | undefined;
};

export type RunnerServiceContext = {
  home: string;
  manager: ServiceManager;
  exec: ServiceCommandRunner;
  installer: ProviderPackageInstaller;
  /** The Node that services run with; fixed at install. */
  nodePath: string;
  /** PATH copied into the service so it finds npm, git and agent CLIs. */
  path: string;
  /** This CLI's version: the runtime a first install pins. */
  runnerVersion: string;
  readyTimeoutMs?: number;
  /** How long a stopping runner may keep finishing its agent turns; defaults to the service stop timeout. */
  stopTimeoutMs?: number;
  /** Process inspector used before auto-recovering an unmanaged runner lock. */
  inspectProcess?: (pid: number) => Promise<ProcessInspection>;
  /** Process signal sender used when auto-recovering an unmanaged runner lock. */
  signalProcess?: (pid: number, signal: NodeJS.Signals) => void;
  log: (message: string) => void;
};

const READY_TIMEOUT_MS = 90_000;
const READY_POLL_MS = 500;
const FORCE_KILL_WAIT_MS = 2_000;
const HCP_RUNNER_COMMAND_RE = /@harness-control\/runner\b|\bhcp-runner\b|packages\/hcp-runner\/(?:dist|src)\/index\.[jt]s\b/;

const stopTimeoutOf = (context: RunnerServiceContext): number => context.stopTimeoutMs ?? SERVICE_STOP_TIMEOUT_SECONDS * 1000;

function pollIntervalMs(timeoutMs: number): number {
  return Math.min(READY_POLL_MS, Math.max(25, Math.floor(timeoutMs / 10)));
}

export async function inspectProcessWithPs(exec: ServiceCommandRunner, pid: number): Promise<ProcessInspection> {
  const result = await exec("ps", ["-p", String(pid), "-o", "tty=,args="]);
  const line = result.stdout.trim();
  if (result.code !== 0 || !line) return { alive: false, isHcpRunner: false };
  const match = /^(\S+)\s+([\s\S]+)$/.exec(line);
  if (!match) return { alive: true, isHcpRunner: false };
  const rawTty = match[1]!;
  const command = match[2]!;
  const tty = rawTty === "??" || rawTty === "?" || rawTty === "-" ? undefined : rawTty;
  return { alive: true, isHcpRunner: HCP_RUNNER_COMMAND_RE.test(command), ...(tty ? { tty } : {}) };
}

function sendSignal(context: RunnerServiceContext, pid: number, signal: NodeJS.Signals): void {
  const signaler = context.signalProcess ?? ((targetPid, sig) => { process.kill(targetPid, sig); });
  try { signaler(pid, signal); }
  catch (error: unknown) {
    if (error instanceof Error && "code" in error && error.code === "ESRCH") return;
    throw error;
  }
}

async function waitForConnectionFree(directory: string, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const interval = pollIntervalMs(timeoutMs);
  for (;;) {
    const ownership = ConnectionOwnership.acquire(directory);
    if (ownership !== "already_running") {
      ownership.release();
      return true;
    }
    if (Date.now() >= deadline) return false;
    await new Promise(resolve => setTimeout(resolve, interval));
  }
}

/**
 * Ensures no process holds the connection lock before service lifecycle mutations.
 * Automatically stops orphaned service or detached background runners, while refusing
 * to interrupt an active interactive terminal runner unless `replace` is explicitly set.
 */
async function ensureConnectionFree(context: RunnerServiceContext, service: ConnectionService, options: { replace?: boolean | undefined; refuseTerminal?: boolean | undefined } = {}): Promise<void> {
  await stopService(context, service);
  const ownership = ConnectionOwnership.acquire(service.directory);
  if (ownership !== "already_running") {
    ownership.release();
    return;
  }

  const owner = inspectConnectionOwner(service.directory);
  if (!owner) {
    throw new RunnerServiceError("Another HCP process is holding this connection, but its lock metadata could not be read. Stop that process, then retry.");
  }

  const inspect = context.inspectProcess ?? (pid => inspectProcessWithPs(context.exec, pid));
  // Never signal our own process (e.g., in-process callers or tests holding the lock).
  if (owner.pid === process.pid) {
    if (owner.mode === "terminal" || owner.mode === undefined) {
      throw new RunnerServiceError(`HCP is running in a terminal for this server (pid ${owner.pid}). Press Ctrl+C there, or re-run with --replace to stop it automatically.`);
    }
    throw new RunnerServiceError(`This process (pid ${owner.pid}) already holds the connection lock for this server.`);
  }

  const proc = await inspect(owner.pid);
  if (!proc.alive) {
    if (await waitForConnectionFree(service.directory, Math.min(1_000, stopTimeoutOf(context)))) return;
    throw new RunnerServiceError(`Connection lock for pid ${owner.pid} did not clear after the process exited. Retry setup.`);
  }

  const isTerminal = owner.mode === "terminal" || (owner.mode === undefined && proc.tty !== undefined);
  if (isTerminal && !options.replace) {
    if (options.refuseTerminal === false) return;
    const where = proc.tty ? ` (pid ${owner.pid} on ${proc.tty})` : ` (pid ${owner.pid})`;
    throw new RunnerServiceError(`HCP is running in a terminal for this server${where}. Press Ctrl+C there, or re-run with --replace to stop it automatically.`);
  }

  if (!proc.isHcpRunner) {
    throw new RunnerServiceError(`Process ${owner.pid} is holding this connection lock, but it does not look like an HCP runner. Stop it manually, then retry.`);
  }

  if (isTerminal) {
    context.log(`Stopping terminal HCP runner (pid ${owner.pid}${proc.tty ? ` on ${proc.tty}` : ""}) so the background service can take over …`);
  } else {
    context.log(`Found unmanaged background HCP runner (pid ${owner.pid}); stopping it so the background service can take over …`);
  }

  sendSignal(context, owner.pid, "SIGTERM");
  const stopTimeout = stopTimeoutOf(context);
  if (await waitForConnectionFree(service.directory, stopTimeout)) return;

  // Escalate to SIGKILL only after re-verifying the PID still belongs to an HCP runner.
  const stillRunning = await inspect(owner.pid);
  if (stillRunning.alive && stillRunning.isHcpRunner) {
    sendSignal(context, owner.pid, "SIGKILL");
    if (await waitForConnectionFree(service.directory, Math.min(FORCE_KILL_WAIT_MS, stopTimeout))) return;
  } else if (await waitForConnectionFree(service.directory, Math.min(500, stopTimeout))) {
    return;
  }

  throw new RunnerServiceError(`Unmanaged HCP runner (pid ${owner.pid}) did not stop within ${Math.max(1, Math.round(stopTimeout / 1000))} seconds. Stop it manually, then retry.`);
}

type ConnectionService = { directory: string; name: string; logPath: string };

function serviceFor(context: RunnerServiceContext, directory: string): ConnectionService {
  return { directory, name: serviceName(context.manager.platform, directory), logPath: runnerLogPath(context.home, directory) };
}

function runtimeOf(context: RunnerServiceContext): RunnerRuntime {
  return new RunnerRuntime({ home: context.home, installer: context.installer, exec: context.exec, nodePath: context.nodePath });
}

/**
 * Waits until the runner started at or after `since` reports it connected with `version`.
 * Returns the reason it did not, for the user and for rollback.
 */
async function awaitReady(context: RunnerServiceContext, service: ConnectionService, version: string, since: number, drainingPid?: number): Promise<{ ok: true; ready: RunnerReady } | { ok: false; reason: string }> {
  const readyTimeout = context.readyTimeoutMs ?? READY_TIMEOUT_MS;
  let deadline = Date.now() + readyTimeout;
  const drainDeadline = Date.now() + stopTimeoutOf(context);
  let reportedDrain = false;
  for (;;) {
    const ready = await readRunnerReady(service.directory);
    if (ready && ready.version === version && Date.parse(ready.connected_at) >= since) return { ok: true, ready };
    if (drainingPid !== undefined && Date.now() < drainDeadline) {
      // The previous runner finishes its running agent turns before it exits; the new
      // version's connect window starts only once it has gone.
      const state = await context.manager.state(service.name);
      if (state.kind === "running" && state.pid === drainingPid) {
        if (!reportedDrain) { context.log("Waiting for running agent turns to finish before the runner restarts …"); reportedDrain = true; }
        deadline = Date.now() + readyTimeout;
        await new Promise(resolve => setTimeout(resolve, READY_POLL_MS));
        continue;
      }
    }
    if (Date.now() >= deadline) {
      const state = await context.manager.state(service.name);
      return { ok: false, reason: `HCP ${version} did not connect within ${Math.round((context.readyTimeoutMs ?? READY_TIMEOUT_MS) / 1000)} seconds (service ${describeState(state)}). See ${service.logPath}` };
    }
    await new Promise(resolve => setTimeout(resolve, READY_POLL_MS));
  }
}

/**
 * Writes the connection's canonical definition, which starts the runtime through the `current` link.
 * Returns whether the file changed, because the OS keeps running a changed definition until it is reloaded.
 */
async function writeDefinition(context: RunnerServiceContext, service: ConnectionService, configPath: string): Promise<boolean> {
  const definitionPath = context.manager.definitionPath(service.name);
  const definition = context.manager.render({ name: service.name, nodePath: context.nodePath, entryPath: runtimeOf(context).currentEntry,
    configPath, logPath: service.logPath, workingDirectory: context.home, path: context.path });
  const existing = await readFile(definitionPath, "utf8").catch((error: unknown) => {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  });
  if (existing === definition) return false;
  await mkdir(dirname(definitionPath), { recursive: true });
  await writeFile(definitionPath, definition, { mode: 0o644 });
  return true;
}

function describeState(state: ServiceState): string {
  return state.kind === "running" ? `running, pid ${state.pid}` : state.kind === "stopped" ? "stopped" : "not loaded";
}

/**
 * Registers the connection `connect` already saved and approved as a per-user background service,
 * then keeps it only if it connects. The terminal runner must be stopped first: one runner per connection.
 */
export async function installService(context: RunnerServiceContext, controlPlaneUrl: string, options: ServiceLifecycleOptions = {}): Promise<void> {
  const url = normalizeControlPlaneUrl(controlPlaneUrl);
  const directory = connectionDirectory(url, context.home, options.connection);
  const configPath = await savedConfigPath(directory);
  const connect = `hcp-runner connect ${url}${options.connection ? " --connection " + options.connection : ""}`;
  if (!configPath) throw new RunnerServiceError(`This computer has no saved connection for ${url}. Run \`${connect}\` first and approve it in your browser.`);
  if (!await loadRunnerCredential(await loadRunnerConfig(configPath))) {
    throw new RunnerServiceError(`This connection is not approved yet. Run \`${connect}\`, approve it in your browser, press Ctrl+C, then run this command again.`);
  }
  const service = serviceFor(context, directory);
  const manager = context.manager;
  // Reinstalling replaces the running service and auto-recovers orphaned/detached runners;
  // an interactive terminal runner requires explicit `--replace`.
  await ensureConnectionFree(context, service, { replace: options.replace });

  const runtime = runtimeOf(context);
  const version = await runtime.current() ?? context.runnerVersion;
  context.log(`Preparing HCP ${version} for the background service in ${runtime.root} …`);
  await runtime.ensure(version);
  if (await runtime.current() === undefined) await runtime.switchTo(version);

  const definitionPath = manager.definitionPath(service.name);
  await mkdir(dirname(service.logPath), { recursive: true, mode: 0o700 });
  await writeDefinition(context, service, configPath);
  const since = Date.now();
  await manager.load(service.name);
  const ready = await awaitReady(context, service, version, since);
  if (!ready.ok) {
    // Never leave a service that cannot connect restarting in the background.
    await manager.unload(service.name);
    await rm(definitionPath, { force: true });
    throw new RunnerServiceError(`${ready.reason}\nThe background service was removed. Fix the problem, or run \`${connect}\` in a terminal to see it.`);
  }
  context.log(`HCP ${version} is running in the background and starts when you log in (${definitionPath}).`);
  context.log(`Logs: ${service.logPath}`);
  if (manager.installNote) context.log(manager.installNote);
}

/** Wait for the process to release its connection after the OS accepts a stop request. */
async function stopService(context: RunnerServiceContext, service: ConnectionService): Promise<void> {
  const state = await context.manager.state(service.name);
  await context.manager.unload(service.name);
  if (state.kind !== "running") return;
  // The stopping runner first finishes its running agent turns (bounded by the service stop timeout).
  const deadline = Date.now() + stopTimeoutOf(context) + (context.readyTimeoutMs ?? READY_TIMEOUT_MS);
  for (;;) {
    const ownership = ConnectionOwnership.acquire(service.directory);
    if (ownership !== "already_running") { ownership.release(); return; }
    if (Date.now() >= deadline) throw new RunnerServiceError("The previous runner has not stopped yet. Retry setup after it exits.");
    await new Promise(resolve => setTimeout(resolve, READY_POLL_MS));
  }
}

/** Pair under connection ownership, then use the existing verified runtime update/install lifecycle. */
export async function setupService(context: RunnerServiceContext, controlPlaneUrl: string, prepare: () => Promise<number>, options: ServiceLifecycleOptions = {}): Promise<void> {
  const url = normalizeControlPlaneUrl(controlPlaneUrl);
  const service = serviceFor(context, connectionDirectory(url, context.home, options.connection));
  const previousState = await context.manager.state(service.name);
  const wasLoaded = previousState.kind !== "not_loaded";
  await ensureConnectionFree(context, service, { replace: options.replace });
  try {
    if (await prepare() !== 0) throw new RunnerServiceError("Connection setup did not complete. The background service was not changed.");
  } finally {
    // Keep the existing service available if pairing fails; updateRunner also needs loaded services for rollback.
    if (wasLoaded) await context.manager.load(service.name);
  }
  const current = await runtimeOf(context).current();
  if (current && current !== context.runnerVersion) await updateRunner(context, context.runnerVersion);
  await installService(context, url, options);
}

export async function uninstallService(context: RunnerServiceContext, controlPlaneUrl: string, options: ServiceLifecycleOptions = {}): Promise<void> {
  const url = normalizeControlPlaneUrl(controlPlaneUrl);
  const service = serviceFor(context, connectionDirectory(url, context.home, options.connection));
  const definitionPath = context.manager.definitionPath(service.name);
  await ensureConnectionFree(context, service, { replace: false, refuseTerminal: false });
  await rm(definitionPath, { force: true });
  context.log(`Stopped and removed the background service for ${url}. Your setup is saved; run \`hcp-runner connect ${url}${options.connection ? " --connection " + options.connection : ""}\` to connect in a terminal.`);
}

export async function serviceStatus(context: RunnerServiceContext, controlPlaneUrl: string, options: ServiceLifecycleOptions = {}): Promise<ServiceState> {
  const url = normalizeControlPlaneUrl(controlPlaneUrl);
  const service = serviceFor(context, connectionDirectory(url, context.home, options.connection));
  const state = await context.manager.state(service.name);
  const ready = await readRunnerReady(service.directory);
  context.log(`Background service for ${url}: ${describeState(state)}.`);
  context.log(`Runtime: ${await runtimeOf(context).current() ?? "not installed"}`);
  if (ready && state.kind === "running" && ready.pid === state.pid) context.log(`Connected as HCP ${ready.version} since ${ready.connected_at}.`);
  if (state.kind !== "running") {
    const probe = probeConnectionOwner(service.directory);
    if (probe.locked) {
      const detail = probe.owner ? `pid ${probe.owner.pid}${probe.owner.mode ? `, ${probe.owner.mode}` : ""}` : "unknown pid";
      context.log(`Warning: An unmanaged HCP runner (${detail}) is holding this connection outside the background service. Run \`hcp-runner setup ${url}\` to recover.`);
    }
  }
  context.log(`Logs: ${service.logPath}`);
  return state;
}

/**
 * Safe update of the background runtime: install the new version beside the current one, prove it
 * starts, switch `current`, restart every service and keep the switch only if each reconnects with
 * the new version. Otherwise switch back and restart. A restarting runner first finishes its running
 * agent turns (see host/drain.ts), so an update never cancels them.
 */
export async function updateRunner(context: RunnerServiceContext, requestedVersion?: string): Promise<void> {
  const runtime = runtimeOf(context);
  const previous = await runtime.current();
  if (!previous) {
    throw new RunnerServiceError(`No background service is installed, so there is nothing to update. For a terminal connection, install the new version with: npm install --global ${RUNNER_PACKAGE}@latest`);
  }
  const target = requestedVersion ?? await latestVersion(context.exec);
  if (target === previous) { context.log(`HCP ${previous} is already the background runtime.`); return; }

  context.log(`Installing HCP ${target} beside ${previous} …`);
  await runtime.ensure(target);
  const services = (await context.manager.installedConnectionKeys()).map(key => serviceFor(context, join(context.home, ".hcp-runner", "connections", key)));
  // The update owns what its services start. A definition that names another runtime (for example a
  // hand-installed folder) would ignore the `current` switch and fail the health check on both sides,
  // so restore the canonical definition first and reload it once instead of restarting the stale one.
  const reload = new Set<string>();
  for (const service of services) {
    const configPath = await savedConfigPath(service.directory);
    if (configPath && await writeDefinition(context, service, configPath)) reload.add(service.name);
  }

  type Outcome = { ok: true } | { ok: false; reason: string };
  const restartAll = async (version: string): Promise<string[]> => {
    const since = Date.now();
    const outcomes = await Promise.all(services.map(async (service): Promise<Outcome> => {
      const before = await context.manager.state(service.name);
      try {
        if (reload.delete(service.name)) {
          await stopService(context, service);
          await context.manager.load(service.name);
        } else await context.manager.restart(service.name);
      }
      catch (error: unknown) {
        if (!(error instanceof ServiceCommandError)) throw error;
        return { ok: false, reason: error.message };
      }
      return awaitReady(context, service, version, since, before.kind === "running" ? before.pid : undefined);
    }));
    return outcomes.flatMap(outcome => outcome.ok ? [] : [outcome.reason]);
  };
  const rollBack = async (): Promise<string> => {
    context.log(`Rolling back to HCP ${previous} …`);
    await runtime.switchTo(previous);
    const unrecovered = await restartAll(previous);
    return unrecovered.length ? `Rollback to ${previous} also failed: ${unrecovered.join("; ")}` : `HCP ${previous} is running again.`;
  };

  await runtime.switchTo(target);
  let failed: string[];
  try { failed = await restartAll(target); }
  catch (error: unknown) {
    // Whatever interrupted the health check, the unproven version must not stay selected.
    await rollBack();
    throw error;
  }
  if (failed.length === 0) {
    await runtime.prune([target, previous]);
    context.log(services.length ? `Updated ${services.length} background service(s) to HCP ${target}.` : `HCP ${target} is the background runtime.`);
    return;
  }
  context.log(`HCP ${target} failed its health check.`);
  throw new RunnerServiceError(`Update to HCP ${target} was rolled back: ${failed.join("; ")}\n${await rollBack()}`);
}

async function latestVersion(exec: ServiceCommandRunner): Promise<string> {
  const result = await exec("npm", ["view", RUNNER_PACKAGE, "version"]);
  const version = result.stdout.trim();
  if (result.code !== 0 || !version) throw new RunnerServiceError(`Could not look up the latest HCP version with npm: ${(result.stderr || result.stdout).trim().slice(-400) || `exit ${result.code}`}`);
  return version;
}
