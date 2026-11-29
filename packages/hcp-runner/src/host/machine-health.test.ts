import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { HCP_VERSION, createHcpEnvelope, hcpMachineHealthSchema, parseJsonHcpMessage, type HcpMachineHealth, type HcpMessage } from "@harness-control/protocol";
import { WebSocketServer } from "ws";

import { RunnerConfigSchema } from "../config/index.js";
import { RunnerConnection } from "../connection/index.js";
import { DISK_LOW_FREE_BYTES, MachineHealthReporter, MachineHealthSampler, fractionMemory, parseDarwinMemory, systemProbes, type MachineProbes } from "./machine-health.js";

const GiB = 1024 ** 3;

function probes(overrides: Partial<MachineProbes> = {}): MachineProbes {
  const volumes: Record<string, { device: number; total_bytes: number; free_bytes: number }> = {
    "/home/.hcp-runner": { device: 1, total_bytes: 500 * GiB, free_bytes: 100 * GiB },
    "/home/repo-a": { device: 1, total_bytes: 500 * GiB, free_bytes: 100 * GiB },
    "/mnt/ext/repo-b": { device: 2, total_bytes: 64 * GiB, free_bytes: GiB },
  };
  return {
    platform: "linux",
    memory: async () => fractionMemory(16 * GiB, 8 * GiB),
    volume: async path => volumes[path],
    loadAverage1m: () => 2.345,
    logicalCores: () => 8,
    now: () => new Date("2026-11-29T00:00:00.000Z"),
    ...overrides,
  };
}

const workspaces = [{ id: "a", path: "/home/repo-a" }, { id: "b", path: "/mnt/ext/repo-b" }, { id: "gone", path: "/missing" }];

describe("MachineHealthSampler", () => {
  it("groups workspaces by volume, includes the runner home and flags a low disk", async () => {
    const health = await new MachineHealthSampler({ workspaces }, { runnerHome: "/home/.hcp-runner", probes: probes() }).sample();
    assert.deepEqual(hcpMachineHealthSchema.parse(health), health);
    assert.deepEqual(health, {
      sampled_at: "2026-11-29T00:00:00.000Z",
      cpu: { load_average_1m: 2.35, logical_cores: 8 },
      memory: { total_bytes: 16 * GiB, available_bytes: 8 * GiB, pressure: "normal" },
      disks: [
        { workspace_ids: ["a"], includes_runner_home: true, total_bytes: 500 * GiB, free_bytes: 100 * GiB },
        { workspace_ids: ["b"], includes_runner_home: false, total_bytes: 64 * GiB, free_bytes: GiB },
      ],
      conditions: ["disk_low"],
    });
    assert.ok(GiB < DISK_LOW_FREE_BYTES);
  });

  it("reports critical memory as memory_low and omits the meaningless Windows load average", async () => {
    const health = await new MachineHealthSampler({ workspaces: [] }, { runnerHome: "/home/.hcp-runner",
      probes: probes({ platform: "win32", memory: async () => fractionMemory(16 * GiB, 0.5 * GiB) }) }).sample();
    assert.equal(health.cpu, undefined);
    assert.equal(health.memory.pressure, "critical");
    assert.deepEqual(health.conditions, ["memory_low"]);
  });

  it("reads macOS memory from the kernel memorystatus level, not freemem", () => {
    assert.deepEqual(parseDarwinMemory("38\n2\n", 32 * GiB), { total_bytes: 32 * GiB, available_bytes: Math.round(32 * GiB * 0.38), pressure: "warning" });
    assert.equal(parseDarwinMemory("3\n4\n", 32 * GiB).pressure, "critical");
    assert.equal(parseDarwinMemory("60\n1\n", 32 * GiB).pressure, "normal");
    assert.throws(() => parseDarwinMemory("sysctl: unknown oid\n", 32 * GiB), /Unexpected macOS memory status/);
  });

  it("samples this machine with the real OS probes", async () => {
    const home = await mkdtemp(join(tmpdir(), "hcp-health-"));
    try {
      const health = await new MachineHealthSampler({ workspaces: [{ id: "tmp", path: home }] }, { runnerHome: home, probes: systemProbes() }).sample();
      hcpMachineHealthSchema.parse(health);
      assert.equal(health.disks.length, 1);
      assert.deepEqual(health.disks[0]?.workspace_ids, ["tmp"]);
      assert.ok(health.memory.available_bytes > 0 && health.memory.available_bytes <= health.memory.total_bytes);
    } finally { await rm(home, { recursive: true, force: true }); }
  });
});

describe("MachineHealthReporter", () => {
  it("samples at most once per interval, and promptly after a failure", async () => {
    let now = 0;
    let samples = 0;
    const sample = async (): Promise<HcpMachineHealth> => { samples++; return { sampled_at: new Date(now).toISOString(), memory: fractionMemory(1, 1), disks: [], conditions: samples === 1 ? ["disk_low"] : [] }; };
    const reporter = new MachineHealthReporter(sample, 300, () => now);
    assert.ok(await reporter.take(false));
    assert.deepEqual(reporter.conditions, ["disk_low"]);
    now = 299_000;
    assert.equal(await reporter.take(false), undefined);
    assert.deepEqual(reporter.conditions, ["disk_low"], "conditions persist between samples");
    assert.ok(await reporter.take(true), "a failure samples after the short gap");
    now += 5_000;
    assert.equal(await reporter.take(true), undefined, "failure bursts are rate-limited");
    assert.equal(samples, 2);
    assert.deepEqual(reporter.conditions, []);
  });
});

describe("RunnerConnection machine health", () => {
  async function heartbeats(acceptedExtra: Record<string, number>): Promise<{ hello: HcpMessage; beats: HcpMessage[] }> {
    const sockets = new WebSocketServer({ port: 0, host: "127.0.0.1" });
    await new Promise(resolve => sockets.once("listening", resolve));
    const address = sockets.address();
    assert.ok(address && typeof address !== "string");
    const received: HcpMessage[] = [];
    sockets.on("connection", socket => socket.on("message", raw => {
      const message = parseJsonHcpMessage(raw.toString());
      received.push(message);
      if (message.type === "host.hello") socket.send(JSON.stringify(createHcpEnvelope("host.accepted", { protocol_version: HCP_VERSION, heartbeat_interval_seconds: 1, ...acceptedExtra })));
    }));
    const health: HcpMachineHealth = { sampled_at: new Date().toISOString(), memory: fractionMemory(GiB, GiB / 2), disks: [], conditions: ["disk_low"] };
    const config = RunnerConfigSchema.parse({ runner_id: "r", control_plane_url: `ws://127.0.0.1:${address.port}` });
    const connection = new RunnerConnection({ config, runnerVersion: "test", machineHealth: async () => health });
    try {
      await connection.connect();
      const deadline = Date.now() + 5_000;
      while (received.filter(message => message.type === "host.heartbeat").length < 2 && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
    } finally {
      await connection.close();
      await new Promise(resolve => sockets.close(resolve));
    }
    return { hello: received.find(message => message.type === "host.hello")!, beats: received.filter(message => message.type === "host.heartbeat") };
  }

  it("advertises the capability and attaches health only when the control plane opts in", async () => {
    const optedIn = await heartbeats({ machine_health_interval_seconds: 60 });
    assert.ok(optedIn.hello.type === "host.hello" && optedIn.hello.payload.capabilities.includes("machine_health"));
    const [first, second] = optedIn.beats;
    assert.ok(first?.type === "host.heartbeat" && second?.type === "host.heartbeat");
    assert.deepEqual(first.payload.machine_health?.conditions, ["disk_low"]);
    assert.equal(first.payload.status, "degraded");
    assert.equal(second.payload.machine_health, undefined, "the next sample waits for the interval");
    assert.equal(second.payload.status, "degraded", "the latest conditions keep the host degraded");

    const optedOut = await heartbeats({});
    assert.ok(optedOut.beats.length >= 1);
    for (const beat of optedOut.beats) assert.ok(beat.type === "host.heartbeat" && beat.payload.machine_health === undefined && beat.payload.status === "online");
  });
});
