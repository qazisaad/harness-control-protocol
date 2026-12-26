import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, appendFileSync } from "node:fs";
import { connect, createServer, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

import type { HcpLocalServersUpdatedPayload, LocalEventItem, LocalServer, LocalSubscription, LocalToolCallOutcome } from "@harness-control/protocol";
import { pairWithReferenceControlPlane, writeRunnerCredentials } from "@harness-control/runner/pairing";
import { WebSocketServer } from "ws";

/** Test support: a real app, a real runner process and real local servers on one computer. */

import { installedProtocolSchemaSha256, startReferenceControlPlane, type ReferenceControlPlane } from "./index.js";
import type { StoredLocalEvent } from "./store.js";

/** The runner under test. The release check points this at the installed package. */
const runnerCommand = process.env.HCP_TEST_RUNNER ?? fileURLToPath(new URL("../../../packages/hcp-runner/dist/index.js", import.meta.url));
const chatServer = fileURLToPath(new URL("../../sample-mcp-server/dist/chat-server.js", import.meta.url));
const scriptedServer = fileURLToPath(new URL("../../../packages/hcp-runner/test-fixtures/local-server.mjs", import.meta.url));
const adminToken = "reference-test-admin-token-0123456789";

export type CallView = { call_id: string; outcome: LocalToolCallOutcome | null };

export async function until<T>(read: () => Promise<T | undefined> | T | undefined, what: string, patienceMs = 25_000): Promise<T> {
  for (const deadline = Date.now() + patienceMs; Date.now() < deadline; await new Promise((resolve) => setTimeout(resolve, 25))) {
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
  const links = new Set<Socket>(), fromApp = new Set<Socket>();
  let down = false;
  const server = createServer((near) => {
    if (down) { near.destroy(); return; }
    const far = connect(appPort, "127.0.0.1");
    fromApp.add(far);
    for (const [from, to] of [[near, far], [far, near]] as const) {
      links.add(from);
      from.on("error", () => from.destroy());
      from.on("close", () => { links.delete(from); fromApp.delete(from); to.destroy(); });
      from.pipe(to);
    }
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address === "object");
  return {
    url: `http://127.0.0.1:${address.port}`,
    cut: () => { down = true; for (const link of links) { link.unpipe(); link.pause(); } },
    /** What the app says on its open connections no longer arrives. What the computer says still does. */
    cutAnswers: () => { for (const link of fromApp) { link.unpipe(); link.pause(); } },
    /** New connections work again. The old ones stay dead. */
    restore: () => { down = false; },
    close: async () => { const closed = new Promise((resolve) => server.close(resolve)); for (const link of links) link.destroy(); await closed; },
  };
}

/** Where an idle runner waits for work. This one never has any. */
async function startRelay() {
  const relay = new WebSocketServer({ port: 0, host: "127.0.0.1" });
  await new Promise((resolve) => relay.once("listening", resolve));
  relay.on("connection", (socket) => socket.send(JSON.stringify({ generation: 0, pending: false })));
  const address = relay.address();
  assert.ok(address && typeof address === "object");
  return { url: `ws://127.0.0.1:${address.port}`, close: async () => { const closed = new Promise((resolve) => relay.close(resolve)); for (const client of relay.clients) client.terminate(); await closed; } };
}

/** One app and one computer with two local servers: a chat service, and a scripted one that is slow to stop. */
export async function setUp({ sleeps = false } = {}) {
  const directory = mkdtempSync(join(tmpdir(), "hcp-local-e2e-"));
  const chatHome = join(directory, "chat"), scriptedHome = join(directory, "scripted");
  mkdirSync(chatHome); mkdirSync(scriptedHome);
  const port = await freePort();
  const network = await startNetwork(port);
  const relay = sleeps ? await startRelay() : undefined;
  const startApp = () => startReferenceControlPlane({ ...(relay ? { demand: { transport: "websocket" as const, url: relay.url, idle_seconds: 30 } } : {}), databasePath: join(directory, "app.sqlite"), adminToken, port, publicUrl: network.url, heartbeatIntervalSeconds: 1, protocolSchemaSha256: installedProtocolSchemaSha256() });
  let app: ReferenceControlPlane = await startApp();
  const request = async (path: string, body?: unknown): Promise<Response> => fetch(new URL(path, `http://127.0.0.1:${port}`), { headers: { authorization: `Bearer ${adminToken}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }) });

  const pairing = await pairWithReferenceControlPlane({ controlPlaneUrl: app.runnerUrl, runnerId: "laptop", hostId: "laptop",
    onPairingCode: async (code) => { assert.equal((await request("/admin/approve", { request_id: code.request_id, pairing_code: code.pairing_code })).status, 200); } });
  const credentialsPath = join(directory, "credentials.json"), configPath = join(directory, "runner.json");
  await writeRunnerCredentials(credentialsPath, pairing.credential);
  writeFileSync(configPath, JSON.stringify({ runner_id: "laptop", host_id: "laptop", control_plane_url: pairing.controlPlaneUrl, credentials_path: credentialsPath,
    state_path: join(directory, "state.json"), local_servers: [
      { id: "chat", label: "My chat", command: process.execPath, args: [chatServer], env: { SAMPLE_CHAT_HOME: chatHome }, allowed_tools: ["send_message", "list_chats"], allowed_events: ["message_received"] },
      { id: "scripted", label: "Scripted", command: process.execPath, args: [scriptedServer], cwd: scriptedHome, allowed_events: ["noted", "spoken"] },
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
  /** What a person does when they choose an event in the app: the app copies its revision and the account from the list. */
  const wanted = (from: LocalServer, event: string, arguments_: LocalSubscription["arguments"] = {}): Omit<LocalSubscription, "subscription_id"> => ({
    server_id: from.id, event, event_revision: from.events!.find((candidate) => candidate.name === event)!.revision, ...(from.account ? { account_id: from.account.id } : {}), arguments: arguments_ });
  const subscribe = async (...items: Omit<LocalSubscription, "subscription_id">[]): Promise<string[]> => {
    const response = await request("/admin/local-servers/subscriptions", { credential_id, items });
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json() as { items: LocalSubscription[] }).items.map((item) => item.subscription_id);
  };
  const events = async (): Promise<LocalEventItem[]> => {
    const found: LocalEventItem[] = [];
    for (let after = 0; ;) {
      const page = (await (await request(`/admin/local-servers/events?credential_id=${encodeURIComponent(credential_id)}&after=${after}`)).json() as { events: StoredLocalEvent[] }).events;
      if (!page.length) return found;
      found.push(...page.map((stored) => stored.item));
      after = page.at(-1)!.id;
    }
  };
  const chat = (...values: string[]): void => { execFileSync(process.execPath, [chatServer, ...values, "--home", chatHome]); };
  const lines = (path: string): string[] => existsSync(path) ? readFileSync(path, "utf8").split("\n").filter(Boolean) : [];
  startRunner();
  return {
    request, report, server, call, wanted, subscribe, events, chat, startRunner, stopRunner, network,
    outcome: (callId: string) => until(async () => (await (await request(`/admin/local-servers/call?call_id=${callId}`)).json() as CallView).outcome ?? undefined, "the outcome arrived"),
    /** The texts of all events the app has stored. */
    texts: async () => (await events()).map((item) => item.kind === "event" ? String(item.data.text) : item.reason),
    /** The runner's saved state, as text. */
    saved: () => readdirSync(directory).filter((name) => name.startsWith("state.json")).map((name) => readFileSync(join(directory, name), "utf8")).join("\n"),
    loseState: () => { for (const name of readdirSync(directory)) if (name.startsWith("state.json")) rmSync(join(directory, name), { recursive: true }); },
    connected: async () => (await report()) !== undefined,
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
    scripted: { happen: (...texts: string[]) => appendFileSync(join(scriptedHome, "events.log"), texts.map((text) => `${JSON.stringify({ id: text, text })}\n`).join("")),
      control: (value: unknown) => writeFileSync(join(scriptedHome, "control.json"), JSON.stringify(value)),
      calls: () => lines(join(scriptedHome, "calls.log")), processes: () => lines(join(scriptedHome, "processes.log")) },
    close: async () => { await stopRunner("SIGTERM"); await app.close(); await network.close(); await relay?.close(); rmSync(directory, { recursive: true, force: true }); },
  };
}
