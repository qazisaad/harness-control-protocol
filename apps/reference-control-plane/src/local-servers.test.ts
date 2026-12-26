import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { fileURLToPath } from "node:url";

import type { HcpLocalServersUpdatedPayload, LocalServer, LocalToolCallOutcome } from "@harness-control/protocol";
import { pairWithReferenceControlPlane, writeRunnerCredentials } from "@harness-control/runner/pairing";

import { installedProtocolSchemaSha256, startReferenceControlPlane, type ReferenceControlPlane } from "./index.js";

/** The runner under test. The release check points this at the installed package. */
const runnerCommand = process.env.HCP_TEST_RUNNER ?? fileURLToPath(new URL("../../../packages/hcp-runner/dist/index.js", import.meta.url));
const chatServer = fileURLToPath(new URL("../../sample-mcp-server/dist/chat-server.js", import.meta.url));
const scriptedServer = fileURLToPath(new URL("../../../packages/hcp-runner/test-fixtures/local-server.mjs", import.meta.url));
const adminToken = "reference-test-admin-token-0123456789";

type CallView = { call_id: string; outcome: LocalToolCallOutcome | null };

async function until<T>(read: () => Promise<T | undefined> | T | undefined, what: string): Promise<T> {
  for (const deadline = Date.now() + 25_000; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 25))) {
    const value = await read();
    if (value !== undefined) return value;
  }
  throw new Error(`Did not happen: ${what}.`);
}

async function freePort(): Promise<number> {
  const probe = createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  assert.ok(address && typeof address === "object");
  await new Promise((resolve) => probe.close(resolve));
  return address.port;
}

/** The network between the computer and the app. `cut` is what sleep or a changed Wi-Fi leaves behind: open connections that never carry anything again. */
async function startNetwork(appPort: number) {
  const links = new Set<Socket>();
  let down = false;
  const server = createServer((near) => {
    if (down) { near.destroy(); return; }
    const far = connect(appPort, "127.0.0.1");
    for (const [from, to] of [[near, far], [far, near]] as const) {
      links.add(from);
      from.on("error", () => from.destroy());
      from.on("close", () => { links.delete(from); to.destroy(); });
      from.pipe(to);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    url: `http://127.0.0.1:${address.port}`,
    cut: () => { down = true; for (const link of links) { link.unpipe(); link.pause(); } },
    /** New connections work again. The old ones stay dead. */
    restore: () => { down = false; },
    close: async () => { const closed = new Promise((resolve) => server.close(resolve)); for (const link of links) link.destroy(); await closed; },
  };
}

/** One app and one computer with two local servers: a chat service, and a scripted one that is slow to stop. */
async function setUp() {
  const directory = mkdtempSync(join(tmpdir(), "hcp-local-e2e-"));
  const chatHome = join(directory, "chat"), scriptedHome = join(directory, "scripted");
  mkdirSync(chatHome); mkdirSync(scriptedHome);
  const port = await freePort();
  const network = await startNetwork(port);
  const startApp = () => startReferenceControlPlane({ databasePath: join(directory, "app.sqlite"), adminToken, port, publicUrl: network.url, heartbeatIntervalSeconds: 1, protocolSchemaSha256: installedProtocolSchemaSha256() });
  let app: ReferenceControlPlane = await startApp();
  const request = async (path: string, body?: unknown): Promise<Response> => fetch(new URL(path, `http://127.0.0.1:${port}`), { headers: { authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });

  const pairing = await pairWithReferenceControlPlane({ controlPlaneUrl: app.runnerUrl, runnerId: "laptop", hostId: "laptop",
    onPairingCode: async (code) => { assert.equal((await request("/admin/approve", { request_id: code.request_id, pairing_code: code.pairing_code })).status, 200); } });
  const credentialsPath = join(directory, "credentials.json"), configPath = join(directory, "runner.json");
  await writeRunnerCredentials(credentialsPath, pairing.credential);
  writeFileSync(configPath, JSON.stringify({ runner_id: "laptop", host_id: "laptop", control_plane_url: pairing.controlPlaneUrl, credentials_path: credentialsPath,
    state_path: join(directory, "state.json"), local_servers: [
      { id: "chat", label: "My chat", command: process.execPath, args: [chatServer], env: { SAMPLE_CHAT_HOME: chatHome }, allowed_tools: ["send_message", "list_chats"] },
      { id: "scripted", label: "Scripted", command: process.execPath, args: [scriptedServer], cwd: scriptedHome },
    ] }));

  let runner: ChildProcess | undefined;
  const startRunner = (): void => {
    const { NODE_OPTIONS: _options, ...env } = process.env;
    runner = spawn(process.execPath, [runnerCommand, "run", "--config", configPath], { env: { ...env, HOME: directory }, stdio: ["ignore", "ignore", "inherit"] });
  };
  const stopRunner = async (signal: NodeJS.Signals): Promise<void> => {
    if (!runner || runner.exitCode !== null || runner.signalCode !== null) return;
    const ended = new Promise((resolve) => runner!.once("exit", resolve));
    runner.kill(signal);
    await ended;
  };
  const credential_id = pairing.credential.credential_id;
  const report = async (): Promise<HcpLocalServersUpdatedPayload | undefined> => {
    const response = await request(`/admin/local-servers?credential_id=${encodeURIComponent(credential_id)}`);
    return response.status === 200 ? await response.json() as HcpLocalServersUpdatedPayload : undefined;
  };
  const server = (id: string, state: LocalServer["state"]) => until(async () => (await report())?.servers.find((candidate) => candidate.id === id && candidate.state === state), `${id} is ${state}`);
  const call = async (from: LocalServer, tool: string, arguments_: Record<string, unknown> = {}, account_id = from.account?.id): Promise<CallView> => {
    const response = await request("/admin/local-servers/call", { credential_id, server_id: from.id, tool, tool_revision: from.tools.find((candidate) => candidate.name === tool)?.revision,
      ...(account_id ? { account_id } : {}), arguments: arguments_ });
    assert.equal(response.status, 200, await response.clone().text());
    return await response.json() as CallView;
  };
  const chat = (...values: string[]): void => { execFileSync(process.execPath, [chatServer, ...values, "--home", chatHome]); };
  const lines = (path: string): string[] => existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
  startRunner();
  return {
    request, report, server, call, chat, startRunner, stopRunner, network,
    outcome: (callId: string) => until(async () => (await (await request(`/admin/local-servers/call?call_id=${callId}`)).json() as CallView).outcome ?? undefined, "the outcome arrived"),
    /** The runner and the scripted server stand still, as in sleep. */
    signalComputer: (signal: "SIGSTOP" | "SIGCONT") => {
      runner!.kill(signal);
      process.kill(Number(lines(join(scriptedHome, "processes.log")).at(-1)!.split(" ")[1]), signal);
    },
    /** The one call the app has saved and not yet answered. */
    openCall: (): string | undefined => {
      const database = new DatabaseSync(join(directory, "app.sqlite"), { readOnly: true });
      try { return (database.prepare("SELECT call_id FROM local_calls WHERE outcome IS NULL").get() as { call_id: string } | undefined)?.call_id; } finally { database.close(); }
    },
    restartApp: async () => { await app.close(); app = await startApp(); },
    sent: () => lines(join(chatHome, "sent.jsonl")).length,
    scripted: { control: (value: unknown) => writeFileSync(join(scriptedHome, "control.json"), JSON.stringify(value)),
      calls: () => lines(join(scriptedHome, "calls.log")), processes: () => lines(join(scriptedHome, "processes.log")) },
    close: async () => { await stopRunner("SIGTERM"); await app.close(); await network.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}

const completed = (call: CallView) => {
  assert.equal(call.outcome?.outcome, "completed", JSON.stringify(call));
  return call.outcome as Extract<LocalToolCallOutcome, { outcome: "completed" }>;
};

test("the app sees a local chat server, its sign-in and its account, and sends one message", { timeout: 60_000 }, async () => {
  const machine = await setUp();
  try {
    const waiting = await machine.server("chat", "needs_setup");
    assert.match(waiting.message ?? "", /chat-server signin/);
    machine.chat("signin", "work");
    const ready = await machine.server("chat", "ready");
    assert.equal(ready.account?.label, "work");
    assert.deepEqual(ready.tools.map((tool) => tool.name).sort(), ["list_chats", "send_message"]);

    assert.equal(completed(await machine.call(ready, "send_message", { chat: "family", text: "Hello" })).is_error, false);
    assert.equal(completed(await machine.call(ready, "send_message", { chat: "" })).is_error, true);
    assert.deepEqual((completed(await machine.call(ready, "list_chats")).result as { structuredContent?: unknown }).structuredContent, { chats: ["family"], sent_count: 1 });

    // Another person signs in on the computer: nothing goes out from their account until the app accepts it.
    machine.chat("signin", "private");
    const switched = await until(async () => { const found = await machine.server("chat", "ready"); return found.account?.label === "private" ? found : undefined; }, "the switch was reported");
    assert.deepEqual((await machine.call(switched, "send_message", { chat: "family", text: "Hello" }, ready.account?.id)).outcome, { outcome: "not_sent", reason_code: "account_changed" });
    assert.equal(machine.sent(), 1);
    machine.chat("signout");
    await machine.server("chat", "needs_setup");
  } finally { await machine.close(); }
});

test("a killed runner, and an app that restarts during a call, never repeat it", { timeout: 90_000 }, async () => {
  const machine = await setUp();
  try {
    // The app goes away while the call runs. It asks again after it is back and receives the real outcome.
    machine.scripted.control({ hold_ms: 3_000 });
    const first = await machine.server("scripted", "ready");
    const stateId = (await machine.report())!.state_id;
    const during = machine.call(first, "act", { number: 1 });
    await until(() => machine.scripted.calls().length === 1 || undefined, "the first call reached the server");
    await machine.restartApp();
    const open = await during;
    assert.equal(open.outcome, null);
    assert.equal((await machine.outcome(open.call_id)).outcome, "completed");
    assert.equal(machine.scripted.calls().length, 1);

    // The runner is killed while the call runs. Its server needs a moment to end, and the next runner waits for it.
    machine.scripted.control({ hold_ms: 60_000, linger_ms: 1_500 });
    await machine.stopRunner("SIGTERM");
    machine.startRunner();
    const second = await machine.server("scripted", "ready");
    const interrupted = machine.call(second, "act", { number: 2 });
    await until(() => machine.scripted.calls().length === 2 || undefined, "the second call reached the server");
    await machine.stopRunner("SIGKILL");
    machine.startRunner();
    assert.equal((await interrupted).outcome, null);
    assert.equal((await machine.outcome((await interrupted).call_id)).outcome, "unknown");
    await machine.server("scripted", "ready");
    assert.equal((await machine.report())!.state_id, stateId);
    assert.equal(machine.scripted.calls().filter((line) => line.includes("number")).length, 2);

    let alive = 0;
    for (const line of machine.scripted.processes()) {
      alive += line.startsWith("start") ? 1 : -1;
      assert.ok(alive <= 1, `Two copies ran at once: ${machine.scripted.processes().join(", ")}`);
    }
    assert.equal(alive, 1);
  } finally { await machine.close(); }
});

test("the app stops a running call", { timeout: 60_000 }, async () => {
  const machine = await setUp();
  try {
    machine.scripted.control({ hold_ms: 60_000 });
    const server = await machine.server("scripted", "ready");
    const running = machine.call(server, "act");
    await until(() => machine.scripted.calls().length === 1 || undefined, "the call reached the server");
    const callId = machine.openCall();
    const cancelled = await (await machine.request("/admin/local-servers/cancel", { call_id: callId })).json() as CallView;
    assert.equal(cancelled.outcome?.outcome, "unknown");
    assert.deepEqual((await running).outcome, cancelled.outcome);
  } finally { await machine.close(); }
});

test("a network that dies silently, and a computer that sleeps, end in one outcome", { timeout: 90_000 }, async () => {
  const machine = await setUp();
  try {
    // The network dies while the call runs, so its answer is sent into a dead connection.
    machine.scripted.control({ hold_ms: 1_500 });
    const server = await machine.server("scripted", "ready");
    void machine.call(server, "act", { number: 1 });
    await until(() => machine.scripted.calls().length === 1 || undefined, "the first call reached the server");
    const first = await until(machine.openCall, "the first call was saved");
    machine.network.cut();
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    machine.network.restore();
    assert.equal((await machine.outcome(first)).outcome, "completed");

    // The computer sleeps, and its connection is dead when it wakes. The app calls before it knows.
    machine.signalComputer("SIGSTOP");
    machine.network.cut();
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    void machine.call(server, "act", { number: 2 });
    const second = await until(machine.openCall, "the second call was saved");
    machine.network.restore();
    machine.signalComputer("SIGCONT");
    assert.equal((await machine.outcome(second)).outcome, "completed");
    assert.equal(machine.scripted.calls().length, 2);
    assert.equal(machine.scripted.processes().length, 1);
  } finally { await machine.close(); }
});
