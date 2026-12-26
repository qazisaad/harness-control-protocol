import assert from "node:assert/strict";
import {mkdtempSync, rmSync, writeFileSync, mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {WebSocketServer, type WebSocket} from "ws";
import {HCP_LOCAL_SERVERS_CAPABILITY, HCP_VERSION, createHcpEnvelope, parseJsonHcpMessage, type HcpMessage, type LocalServer} from "@harness-control/protocol";
import {RunnerConfigSchema} from "../config/index.js";
import {RunnerConnection} from "./index.js";

const fixture = fileURLToPath(new URL("../../test-fixtures/local-server.mjs", import.meta.url));

/** A host and a runner with one scripted local server. The runner may sleep as soon as it is idle. */
async function connected(accepted: {local_servers?: true}, control: unknown = {}) {
  const directory = mkdtempSync(join(tmpdir(), "hcp-local-connection-"));
  mkdirSync(join(directory, "one"));
  writeFileSync(join(directory, "one", "control.json"), JSON.stringify(control));
  const server = new WebSocketServer({port: 0, host: "127.0.0.1"});
  await new Promise(resolve => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const received: HcpMessage[] = [], closes: number[] = [];
  let socket: WebSocket | undefined;
  server.on("connection", opened => {
    socket = opened;
    opened.on("close", code => {closes.push(code);});
    opened.on("message", raw => {
      const message = parseJsonHcpMessage(raw.toString());
      received.push(message);
      if (message.type === "host.hello") opened.send(JSON.stringify(createHcpEnvelope("host.accepted",
        {protocol_version: HCP_VERSION, heartbeat_interval_seconds: 30, ...accepted})));
    });
  });
  const config = RunnerConfigSchema.parse({runner_id: "runner", control_plane_url: `ws://127.0.0.1:${address.port}`,
    local_servers: [{id: "one", label: "One", command: process.execPath, args: [fixture]}]});
  const connection = new RunnerConnection({config, runnerVersion: "test", localServersDirectory: directory, idleMs: 300,
    demandSource: {subscribe: update => {update({generation: 0, pending: false}); return () => undefined;}}});
  await connection.connect();
  const next = async <T>(read: () => T | undefined): Promise<T> => {
    for (const deadline = Date.now() + 20_000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 10))) {
      const value = read();
      if (value !== undefined) return value;
    }
    throw new Error(`The expected message did not arrive after ${received.map(message => message.type).join(", ")}.`);
  };
  return {received, closes, next, send: (message: HcpMessage) => {socket!.send(JSON.stringify(message));},
    close: async () => {await connection.close(); await new Promise(resolve => server.close(resolve)); rmSync(directory, {recursive: true, force: true});}};
}

const reports = (messages: HcpMessage[]): LocalServer[] => messages.flatMap(message => message.type === "host.local_servers.updated" ? message.payload.servers : []);

test("a host that did not ask receives no local-server messages, and its call is refused", async () => {
  const host = await connected({});
  try {
    const hello = await host.next(() => host.received[0]);
    assert.ok(hello.type === "host.hello" && hello.payload.capabilities.includes(HCP_LOCAL_SERVERS_CAPABILITY));
    const cancel = createHcpEnvelope("host.local_servers.cancel", {call_id: "call"});
    host.send(cancel);
    const nack = await host.next(() => host.received.find(message => message.type === "hcp.command.nack"));
    assert.ok(nack.type === "hcp.command.nack" && nack.payload.command_id === cancel.id && nack.payload.error.code === "local_servers_not_enabled");
    assert.deepEqual(host.received.filter(message => message.type.startsWith("host.local_servers")), []);
  } finally {await host.close();}
});

test("the list is the first message after acceptance, and the connection does not sleep while a call runs", async () => {
  const host = await connected({local_servers: true}, {hold_ms: 1_500});
  try {
    await host.next(() => host.received[1]);
    assert.equal(host.received[1]!.type, "host.local_servers.updated");
    const ready = await host.next(() => reports(host.received).find(server => server.state === "ready"));
    const tool = ready.tools.find(candidate => candidate.name === "act")!;
    const call = createHcpEnvelope("host.local_servers.call", {call_id: "call", server_id: "one", tool: "act", tool_revision: tool.revision, arguments: {},
      not_after: new Date(Date.now() + 30_000).toISOString(), timeout_ms: 30_000});
    host.send(call);
    const result = await host.next(() => host.received.find(message => message.type === "host.local_servers.call_result"));
    assert.ok(result.type === "host.local_servers.call_result" && result.payload.outcome.outcome === "completed");
    assert.deepEqual(host.closes, []);
    const changed = createHcpEnvelope("host.local_servers.call", {...call.payload, arguments: {other: true}});
    host.send(changed);
    const nack = await host.next(() => host.received.find(message => message.type === "hcp.command.nack"));
    assert.ok(nack.type === "hcp.command.nack" && nack.payload.command_id === changed.id && nack.payload.error.code === "duplicate_call_payload_mismatch");
    // With nothing left to do it sleeps, and its servers keep running.
    assert.equal(await host.next(() => host.closes[0]), 4001);
  } finally {await host.close();}
});

test("a quiet but living connection stays open, and one that answers nothing is replaced", async () => {
  const server = new WebSocketServer({port: 0, host: "127.0.0.1"});
  await new Promise(resolve => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const sockets: WebSocket[] = [];
  server.on("connection", opened => {
    sockets.push(opened);
    opened.once("message", () => opened.send(JSON.stringify(createHcpEnvelope("host.accepted", {protocol_version: HCP_VERSION, heartbeat_interval_seconds: 1}))));
  });
  const connection = new RunnerConnection({runnerVersion: "test", reconnect: {initialDelayMs: 10},
    config: RunnerConfigSchema.parse({runner_id: "runner", control_plane_url: `ws://127.0.0.1:${address.port}`})});
  await connection.connect();
  try {
    await new Promise(resolve => setTimeout(resolve, 5_000));
    assert.equal(sockets.length, 1);
    sockets[0]!.pause();
    for (const deadline = Date.now() + 10_000; sockets.length < 2 && Date.now() < deadline;) await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(sockets.length, 2);
  } finally {
    for (const socket of sockets) socket.terminate();
    await connection.close();
    await new Promise(resolve => server.close(resolve));
  }
});
