import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createHcpEnvelope, parseJsonHcpMessage, type HcpMessage } from "@harness-control/protocol";
import { RunnerConfigSchema } from "../config/index.js";
import { HarnessSessionManager } from "../harnesses/index.js";
import { providerSupport } from "../harnesses/provider-releases.js";
import { createLocalHcpConnection } from "./local-transport.js";
import { httpPollRunnerDemandSource } from "./runner-demand.js";

test("createLocalHcpConnection completes handshake, mock turn, and direct worktree cleanup with zero sockets", async () => {
  const dir = await mkdtemp(join(tmpdir(), "hcp-local-transport-"));
  try {
    const config = RunnerConfigSchema.parse({
      runner_id: "local-runner",
      host_id: "local-host",
      control_plane_url: "http://127.0.0.1:8787",
      state_path: join(dir, "state.json"),
      workspaces: [{ id: "ws-1", path: dir }],
      provider_instances: [{ id: "mock-1", driver_kind: "mock", enabled: true }],
      version_policy: "minimum_compatible",
    });
    const manager = new HarnessSessionManager(config);
    const received: HcpMessage[] = [];
    const transport = createLocalHcpConnection({
      config,
      harnessSessions: manager,
      sendToHost: (raw) => received.push(parseJsonHcpMessage(raw)),
    });

    transport.start();
    assert.equal(received[0]?.type, "host.hello");
    assert.ok(received[0].payload.capabilities.includes("worktree_cleanup_v1"));
    assert.ok(received[0].payload.capabilities.includes("local_in_process_transport"));

    await transport.receiveFromHost(JSON.stringify(createHcpEnvelope("host.accepted", {
      protocol_version: "hcp.v0",
      heartbeat_interval_seconds: 30,
    })));
    assert.ok(received.some((m) => m.type === "host.capabilities.updated"));

    const cleanupReq = createHcpEnvelope("host.worktree.cleanup.request", {
      workspace_id: "ws-1",
      worktree_key: "thread-abc_1",
    });
    await transport.receiveFromHost(JSON.stringify(cleanupReq));
    const cleanupRes = received.find((m) => m.type === "host.worktree.cleanup.result");
    assert.ok(cleanupRes && cleanupRes.type === "host.worktree.cleanup.result");
    assert.equal(cleanupRes.payload.command_id, cleanupReq.id);
    assert.equal(cleanupRes.payload.outcome, "already_absent");

    await transport.close();
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("httpPollRunnerDemandSource sends non-minting credential_hash and never raw credential_secret", async () => {
  let capturedBody: Record<string, unknown> | undefined;
  const fakeFetch = (async (_url: unknown, init?: RequestInit) => {
    capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
    return new Response(JSON.stringify({ generation: 7, pending: true }), { status: 200 });
  }) as unknown as typeof fetch;

  const secret = "super-secret-runner-token-value";
  const source = httpPollRunnerDemandSource(
    "https://example.test/hcp/demand",
    {
      credential_id: "cred-1",
      credential_secret: secret,
      runner_id: "runner-1",
      host_id: "host-1",
      control_plane_url: "https://example.test/hcp/runner",
      issued_at: new Date().toISOString(),
      mcp_proof_secret: "proof-secret",
    },
    5,
    fakeFetch,
  );

  const state = await new Promise<{ generation: number; pending: boolean }>((resolve, reject) => {
    const stop = source.subscribe(
      (next) => {
        stop();
        resolve(next);
      },
      () => {
        stop();
        reject(new Error("Unexpected unavailable"));
      },
    );
  });

  assert.deepEqual(state, { generation: 7, pending: true });
  assert.equal(capturedBody?.credential_id, "cred-1");
  assert.equal(capturedBody?.credential_hash, createHash("sha256").update(secret).digest("hex"));
  assert.equal("credential_secret" in (capturedBody ?? {}), false);
});

test("providerSupport respects strict_pinned vs minimum_compatible policy", () => {
  assert.equal(providerSupport("codex", "codex-cli 0.165.0", "strict_pinned"), "graceful");
  assert.equal(providerSupport("codex", "codex-cli 0.165.0", "minimum_compatible"), "supported");
  assert.equal(providerSupport("codex", "codex-cli 0.159.0", "minimum_compatible"), "graceful");
  assert.equal(providerSupport("opencode", "opencode 1.19.0", "strict_pinned"), "graceful");
  assert.equal(providerSupport("opencode", "opencode 1.19.0", "minimum_compatible"), "supported");
  assert.equal(providerSupport("opencode", "opencode 2.0.0", "minimum_compatible"), "unsupported");
});
