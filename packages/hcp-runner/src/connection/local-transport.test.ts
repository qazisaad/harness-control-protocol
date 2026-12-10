import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createHcpEnvelope, parseJsonHcpMessage, type HcpMessage } from "@harness-control/protocol";
import { RunnerConfigSchema } from "../config/index.js";
import { HarnessSessionManager } from "../harnesses/index.js";
import { WebSocketServer } from "ws";
import { createLocalHcpConnection } from "./local-transport.js";
import { websocketRunnerDemandSource } from "./runner-demand.js";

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

test("websocketRunnerDemandSource sends non-minting credential_hash header and receives push wake frames", async () => {
  const secret = "super-secret-runner-token-value";
  const expectedHash = createHash("sha256").update(secret).digest("hex");
  let capturedHeaders: Record<string, string | string[] | undefined> | undefined;

  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => wss.once("listening", resolve));
  const address = wss.address();
  assert.ok(address && typeof address === "object");

  wss.on("connection", (ws, req) => {
    capturedHeaders = req.headers;
    ws.send(JSON.stringify({ generation: 7, pending: true }));
  });

  try {
    const source = websocketRunnerDemandSource(`ws://127.0.0.1:${address.port}/ws`, {
      credential_id: "cred-1",
      credential_secret: secret,
      runner_id: "runner-1",
      host_id: "host-1",
      control_plane_url: "https://example.test/hcp/runner",
      issued_at: new Date().toISOString(),
      mcp_proof_secret: "proof-secret",
    });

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
    assert.equal(capturedHeaders?.["x-hcp-credential-id"], "cred-1");
    assert.equal(capturedHeaders?.["x-hcp-credential-hash"], expectedHash);
    assert.equal(capturedHeaders?.["x-hcp-runner-id"], "runner-1");
    assert.equal(capturedHeaders?.["x-hcp-host-id"], "host-1");
    assert.equal(JSON.stringify(capturedHeaders).includes(secret), false);
  } finally {
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }
});

test("websocketRunnerDemandSource replaces a demand socket that stops answering pings", async () => {
  // The first socket's path has died silently: the server never answers pings, like a relay
  // behind a NAT that dropped the idle connection. The second socket is healthy.
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0, autoPong: false });
  await new Promise<void>((resolve) => wss.once("listening", resolve));
  const address = wss.address();
  assert.ok(address && typeof address === "object");
  let connections = 0;
  wss.on("connection", (ws) => {
    connections += 1;
    if (connections === 2) {
      ws.on("ping", () => ws.pong());
      ws.send(JSON.stringify({ generation: 9, pending: true }));
    }
  });
  try {
    const source = websocketRunnerDemandSource(`ws://127.0.0.1:${address.port}/ws`, {
      credential_id: "cred-1", credential_secret: "secret", runner_id: "runner-1", host_id: "host-1",
      control_plane_url: "https://example.test/hcp/runner", issued_at: new Date().toISOString(), mcp_proof_secret: "proof",
    }, { keepaliveMs: 20 });
    let unavailable = 0;
    const state = await new Promise<{ generation: number; pending: boolean }>((resolve) => {
      const stop = source.subscribe((next) => { stop(); resolve(next); }, () => { unavailable += 1; });
    });
    assert.deepEqual(state, { generation: 9, pending: true });
    assert.equal(connections, 2);
    // The dead socket was reported, so a sleeping runner wakes instead of trusting it.
    assert.ok(unavailable >= 1);
  } finally {
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }
});

test("websocketRunnerDemandSource keeps a demand socket that answers pings", async () => {
  const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 });
  await new Promise<void>((resolve) => wss.once("listening", resolve));
  const address = wss.address();
  assert.ok(address && typeof address === "object");
  let pings = 0;
  let connections = 0;
  const sixPings = new Promise<void>((resolve) => wss.on("connection", (ws) => {
    connections += 1;
    ws.on("ping", () => { pings += 1; if (pings === 6) resolve(); });
  }));
  try {
    const source = websocketRunnerDemandSource(`ws://127.0.0.1:${address.port}/ws`, {
      credential_id: "cred-1", credential_secret: "secret", runner_id: "runner-1", host_id: "host-1",
      control_plane_url: "https://example.test/hcp/runner", issued_at: new Date().toISOString(), mcp_proof_secret: "proof",
    }, { keepaliveMs: 10 });
    let unavailable = 0;
    const stop = source.subscribe(() => {}, () => { unavailable += 1; });
    await sixPings;
    stop();
    assert.equal(connections, 1);
    assert.equal(unavailable, 0);
  } finally {
    await new Promise<void>((resolve) => wss.close(() => resolve()));
  }
});
