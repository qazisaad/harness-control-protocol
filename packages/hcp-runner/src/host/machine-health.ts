import { execFile } from "node:child_process";
import { stat, statfs } from "node:fs/promises";
import { availableParallelism, freemem, homedir, loadavg, totalmem } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import type { HcpMachineDiskHealth, HcpMachineHealth, HcpMachineHealthCondition } from "@harness-control/protocol";

import type { RunnerConfig } from "../config/index.js";

const execFileAsync = promisify(execFile);

/** Below this a coding agent's writes (npm installs, builds, git objects, runner state) start failing. */
export const DISK_LOW_FREE_BYTES = 2 * 1024 ** 3;
/** Linux has no kernel pressure level we can read cheaply; MemAvailable below these fractions is treated as one. */
const LINUX_WARNING_AVAILABLE_FRACTION = 0.1;
const LINUX_CRITICAL_AVAILABLE_FRACTION = 0.05;

export type MemorySample = HcpMachineHealth["memory"];
export type VolumeSample = { device: number; total_bytes: number; free_bytes: number };

/** The OS reads behind a health sample; replaced in tests. */
export type MachineProbes = {
  platform: NodeJS.Platform;
  memory: () => Promise<MemorySample>;
  /** `undefined` when the path does not exist (a workspace removed on disk is not a sampling failure). */
  volume: (path: string) => Promise<VolumeSample | undefined>;
  loadAverage1m: () => number;
  logicalCores: () => number;
  now: () => Date;
};

/**
 * The one owner of judging the runner host's resources. Callers get a typed sample with the
 * runner's conclusions (`conditions`) so control planes never re-derive thresholds.
 */
export class MachineHealthSampler {
  readonly #config: Pick<RunnerConfig, "workspaces">;
  readonly #runnerHome: string;
  readonly #probes: MachineProbes;

  constructor(config: Pick<RunnerConfig, "workspaces">, options: { runnerHome?: string; probes?: MachineProbes } = {}) {
    this.#config = config;
    this.#runnerHome = options.runnerHome ?? join(homedir(), ".hcp-runner");
    this.#probes = options.probes ?? systemProbes();
  }

  async sample(): Promise<HcpMachineHealth> {
    const probes = this.#probes;
    const [memory, disks] = await Promise.all([probes.memory(), this.#disks()]);
    const conditions: HcpMachineHealthCondition[] = [];
    if (memory.pressure === "critical") conditions.push("memory_low");
    if (disks.some(disk => disk.free_bytes < DISK_LOW_FREE_BYTES)) conditions.push("disk_low");
    return {
      sampled_at: probes.now().toISOString(),
      // Windows reports a load average of zero, which would read as an idle machine.
      ...(probes.platform === "win32" ? {} : { cpu: { load_average_1m: round(probes.loadAverage1m()), logical_cores: probes.logicalCores() } }),
      memory,
      disks,
      conditions,
    };
  }

  /** Workspaces are read per sample because workspace management edits the shared config in place. */
  async #disks(): Promise<HcpMachineDiskHealth[]> {
    const targets = [{ path: this.#runnerHome, workspaceId: undefined as string | undefined },
      ...this.#config.workspaces.map(workspace => ({ path: workspace.path, workspaceId: workspace.id as string | undefined }))];
    const samples = await Promise.all(targets.map(async target => ({ target, volume: await this.#probes.volume(target.path) })));
    const byDevice = new Map<number, HcpMachineDiskHealth>();
    for (const { target, volume } of samples) {
      if (!volume) continue;
      const disk = byDevice.get(volume.device) ?? { workspace_ids: [], includes_runner_home: false, total_bytes: volume.total_bytes, free_bytes: volume.free_bytes };
      if (target.workspaceId === undefined) disk.includes_runner_home = true;
      else disk.workspace_ids.push(target.workspaceId);
      byDevice.set(volume.device, disk);
    }
    return [...byDevice.values()];
  }
}

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

export function systemProbes(platform: NodeJS.Platform = process.platform): MachineProbes {
  return {
    platform,
    memory: () => platform === "darwin" ? darwinMemory() : Promise.resolve(fractionMemory(totalmem(), freemem())),
    volume: async path => {
      try {
        const [info, fs] = await Promise.all([stat(path), statfs(path)]);
        return { device: info.dev, total_bytes: fs.blocks * fs.bsize, free_bytes: fs.bavail * fs.bsize };
      } catch (error: unknown) {
        if (errorCode(error) === "ENOENT") return undefined;
        throw error;
      }
    },
    loadAverage1m: () => loadavg()[0] ?? 0,
    logicalCores: availableParallelism,
    now: () => new Date(),
  };
}

/** Linux `freemem` is MemAvailable (reclaimable cache counted as available), so the fraction is meaningful. */
export function fractionMemory(total: number, available: number): MemorySample {
  const fraction = total > 0 ? available / total : 0;
  return { total_bytes: total, available_bytes: available,
    pressure: fraction < LINUX_CRITICAL_AVAILABLE_FRACTION ? "critical" : fraction < LINUX_WARNING_AVAILABLE_FRACTION ? "warning" : "normal" };
}

/**
 * macOS `freemem` counts only never-used pages and is usually tiny on a healthy Mac. The kernel's
 * memorystatus level (the percentage `memory_pressure` prints) and pressure level are the honest signals.
 */
async function darwinMemory(): Promise<MemorySample> {
  const { stdout } = await execFileAsync("/usr/sbin/sysctl", ["-n", "kern.memorystatus_level", "kern.memorystatus_vm_pressure_level"], { timeout: 5_000 });
  return parseDarwinMemory(stdout, totalmem());
}

export function parseDarwinMemory(stdout: string, total: number): MemorySample {
  const [levelText, pressureText] = stdout.trim().split(/\s+/);
  const level = Number(levelText);
  const pressure = Number(pressureText);
  if (!Number.isFinite(level) || level < 0 || level > 100 || !Number.isInteger(pressure)) {
    throw new Error(`Unexpected macOS memory status output: ${JSON.stringify(stdout.slice(0, 200))}`);
  }
  // kVMPressureNormal = 1, kVMPressureWarning = 2, kVMPressureCritical = 4.
  return { total_bytes: total, available_bytes: Math.round(total * level / 100),
    pressure: pressure >= 4 ? "critical" : pressure >= 2 ? "warning" : "normal" };
}

/** A failure report within this gap of the previous sample reuses nothing and sends nothing extra. */
const FAILURE_REPORT_MIN_GAP_MS = 10_000;

/**
 * Decides when a heartbeat carries a health sample: at most once per the control plane's interval,
 * plus one prompt sample after a failed turn so the failure has a cause attached. No timers of its own.
 */
export class MachineHealthReporter {
  readonly #sample: () => Promise<HcpMachineHealth>;
  readonly #intervalMs: number;
  readonly #now: () => number;
  #lastSampleAt: number | undefined;
  #conditions: HcpMachineHealthCondition[] = [];

  constructor(sample: () => Promise<HcpMachineHealth>, intervalSeconds: number, now: () => number = Date.now) {
    this.#sample = sample;
    this.#intervalMs = intervalSeconds * 1000;
    this.#now = now;
  }

  /** Conditions from the latest sample; they hold the heartbeat at "degraded" between samples. */
  get conditions(): readonly HcpMachineHealthCondition[] { return this.#conditions; }

  /** A fresh sample when one is due (`afterFailure` shortens the wait), else `undefined`. */
  async take(afterFailure: boolean): Promise<HcpMachineHealth | undefined> {
    const now = this.#now();
    const gap = afterFailure ? FAILURE_REPORT_MIN_GAP_MS : this.#intervalMs;
    if (this.#lastSampleAt !== undefined && now - this.#lastSampleAt < gap) return undefined;
    // Claim the slot before sampling so overlapping heartbeats cannot sample twice.
    this.#lastSampleAt = now;
    const health = await this.#sample();
    this.#conditions = health.conditions;
    return health;
  }
}
