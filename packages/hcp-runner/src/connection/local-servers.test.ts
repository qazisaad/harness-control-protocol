import assert from "node:assert/strict";
import {appendFileSync, mkdtempSync, rmSync, writeFileSync, mkdirSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {WebSocketServer, type WebSocket} from "ws";
import {HCP_LOCAL_SERVERS_CAPABILITY, HCP_LOCAL_SERVER_EVENTS_CAPABILITY, HCP_VERSION, createHcpEnvelope, parseJsonHcpMessage, type HcpMessage, type LocalServer} from "@harness-control/protocol";
import {RunnerConfigSchema} from "../config/index.js";
import {RunnerConnection} from "./index.js";

const fixture = fileURLToPath(new URL("../../test-fixtures/local-server.mjs", import.meta.url));

/** A host and a runner with one scripted local server. The runner may sleep as soon as it is idle. */
async function connected(accepted: {local_servers?: true; local_server_events?: true; heartbeat_interval_seconds?: number}, control: unknown = {}, startSeconds = 0) {
  const directory = mkdtempSync(join(tmpdir(), "hcp-local-connection-"));
  mkdirSync(join(directory, "one"));
  writeFileSync(join(directory, "one", "control.json"), JSON.stringify(control));
  const server = new WebSocketServer({port: 0, host: "127.0.0.1"});
  await new Promise(resolve => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const received: HcpMessage[] = [], closes: number[] = [];
  let socket: WebSocket | undefined, connections = 0;
  server.on("connection", opened => {
    socket = opened; connections++;
    opened.on("close", code => {closes.push(code);});
    opened.on("message", raw => {
      const message = parseJsonHcpMessage(raw.toString());
      received.push(message);
      if (message.type === "host.hello") opened.send(JSON.stringify(createHcpEnvelope("host.accepted",
        {protocol_version: HCP_VERSION, heartbeat_interval_seconds: 30, ...accepted})));
    });
  });
  const config = RunnerConfigSchema.parse({runner_id: "runner", control_plane_url: `ws://127.0.0.1:${address.port}`,
    local_servers: [{id: "one", label: "One", ...(startSeconds ? {command: "/bin/sh", args: ["-c", `sleep ${startSeconds}; exec "$0" "$1"`, process.execPath, fixture]}
      : {command: process.execPath, args: [fixture]}), allowed_events: ["noted"]}]});
  const connection = new RunnerConnection({config, runnerVersion: "test", localServersDirectory: directory, idleMs: 300, reconnect: {initialDelayMs: 20},
    demandSource: {subscribe: update => {update({generation: 0, pending: false}); return () => undefined;}}});
  await connection.connect();
  const next = async <T>(read: () => T | undefined): Promise<T> => {
    for (const deadline = Date.now() + 20_000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 10))) {
      const value = read();
      if (value !== undefined) return value;
    }
    throw new Error(`The expected message did not arrive after ${received.map(message => message.type).join(", ")}.`);
  };
  return {received, closes, next, connections: () => connections,
    status: (status: unknown) => writeFileSync(join(directory, "one", "control.json"), JSON.stringify({status})),
    /** The network fails: no goodbye. */
    drop: () => {socket!.terminate();},
    happen: (...ids: string[]) => appendFileSync(join(directory, "one", "events.log"), ids.map(id => `${JSON.stringify({id, text: id})}\n`).join("")),
    send: (message: HcpMessage) => {socket!.send(JSON.stringify(message));},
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

type EventsMessage = Extract<HcpMessage, {type: "host.local_servers.events"}>;
const eventMessages = (messages: HcpMessage[]): EventsMessage[] => messages.filter(message => message.type === "host.local_servers.events");
const eventIds = (message: EventsMessage): string[] => message.payload.items.map(item => item.kind === "event" ? item.event_id : item.reason);
const taking = {local_servers: true, local_server_events: true, heartbeat_interval_seconds: 1} as const;
type Host = Awaited<ReturnType<typeof connected>>;

const confirm = (host: Host, message: EventsMessage) =>
  host.send(createHcpEnvelope("host.local_servers.events_committed", {through_sequence: message.payload.items.at(-1)!.sequence}));

async function subscribed(host: Host) {
  const ready = await host.next(() => reports(host.received).find(server => server.state === "ready"));
  const subscribe = createHcpEnvelope("host.local_servers.subscribe", {items: [{subscription_id: "s", server_id: "one", event: "noted",
    event_revision: ready.events!.find(type => type.name === "noted")!.revision, arguments: {}}]});
  host.send(subscribe);
  await host.next(() => host.received.find(message => message.type === "hcp.command.ack" && message.payload.command_id === subscribe.id));
  // The first exchange with the server decides from where events count.
  await new Promise(resolve => setTimeout(resolve, 200));
  return {ready, subscribe};
}

test("a host that asked only for local servers gets no event fields, and cannot subscribe", async () => {
  const host = await connected({local_servers: true});
  try {
    const hello = await host.next(() => host.received[0]);
    assert.ok(hello.type === "host.hello" && hello.payload.capabilities.includes(HCP_LOCAL_SERVER_EVENTS_CAPABILITY));
    const ready = await host.next(() => reports(host.received).find(server => server.state === "ready"));
    assert.deepEqual([ready.events, ready.rejected_subscriptions], [undefined, undefined]);
    const subscribe = createHcpEnvelope("host.local_servers.subscribe", {items: []});
    host.send(subscribe);
    const nack = await host.next(() => host.received.find(message => message.type === "hcp.command.nack"));
    assert.ok(nack.type === "hcp.command.nack" && nack.payload.command_id === subscribe.id && nack.payload.error.code === "local_server_events_not_enabled");
  } finally {await host.close();}
});

test("signing in while the connection sleeps reaches the host without other work", async () => {
  const host = await connected({local_servers: true}, {status: {state: "needs_setup", message: "Scan the code."}});
  try {
    await host.next(() => reports(host.received).find(server => server.state === "needs_setup"));
    assert.equal(await host.next(() => host.closes[0]), 4001);
    host.status({state: "ready", account: {id: "a", label: "Work"}});
    const ready = await host.next(() => reports(host.received).find(server => server.state === "ready"));
    assert.deepEqual([ready.account?.id, host.connections()], ["a", 2]);
    // Nothing else happens, so it sleeps again.
    assert.equal(await host.next(() => host.closes[1]), 4001);
  } finally {await host.close();}
});

test("the connection stays open while a server is still starting", async () => {
  const host = await connected({local_servers: true}, {}, 1);
  try {
    await host.next(() => reports(host.received).find(server => server.state === "ready"));
    assert.equal(host.connections(), 1);
  } finally {await host.close();}
});

test("after reporting a change the connection stays open long enough for the host to answer", async () => {
  const host = await connected({local_servers: true}, {}, 1);
  try {
    await host.next(() => reports(host.received).find(server => server.state === "ready"));
    const ready = Date.now();
    await host.next(() => host.closes[0]);
    // The idle time is 300 ms; the clock of the last check before "ready" may not count.
    assert.ok(Date.now() - ready >= 290, `closed after ${Date.now() - ready} ms`);
  } finally {await host.close();}
});

test("a sleeping connection wakes for events, sends those of one second together, and sleeps again only after the confirmation", async () => {
  const host = await connected(taking);
  try {
    await subscribed(host);
    assert.equal(await host.next(() => host.closes[0]), 4001);
    const before = host.received.length, asleep = Date.now();
    host.happen("a");
    await new Promise(resolve => setTimeout(resolve, 300));
    host.happen("b");
    const message = await host.next(() => eventMessages(host.received)[0]);
    assert.ok(Date.now() - asleep >= 900, "it waited to batch");
    assert.deepEqual(eventIds(message), ["a", "b"]);
    assert.deepEqual(host.received.slice(before, before + 2).map(item => item.type), ["host.hello", "host.local_servers.updated"]);
    // Three times the idle time: nothing is confirmed yet.
    await new Promise(resolve => setTimeout(resolve, 1_000));
    assert.deepEqual(host.closes, [4001]);
    confirm(host, message);
    assert.equal(await host.next(() => host.closes[1]), 4001);
    assert.equal(host.connections(), 2);
    assert.equal(eventMessages(host.received).length, 1);
  } finally {await host.close();}
});

test("an event with half an emoji reaches the host as text that every language can read", async () => {
  const host = await connected(taking);
  try {
    await subscribed(host);
    host.happen("cut " + "😀".slice(0, 1));
    const [item] = (await host.next(() => eventMessages(host.received)[0])).payload.items;
    assert.ok(item?.kind === "event");
    assert.deepEqual([item.event_id, item.data], ["cut \ufffd", {text: "cut \ufffd"}]);
  } finally {await host.close();}
});

test("a confirmation that is held back holds back only the next events", async () => {
  const host = await connected(taking);
  try {
    const {ready} = await subscribed(host);
    host.happen("a");
    const first = await host.next(() => eventMessages(host.received)[0]);
    host.happen("b", "c");
    const heartbeats = () => host.received.filter(message => message.type === "host.heartbeat").length, before = heartbeats();
    const call = createHcpEnvelope("host.local_servers.call", {call_id: "call", server_id: "one", tool: "act", tool_revision: ready.tools.find(tool => tool.name === "act")!.revision,
      arguments: {}, not_after: new Date(Date.now() + 30_000).toISOString(), timeout_ms: 30_000});
    host.send(call);
    const result = await host.next(() => host.received.find(message => message.type === "host.local_servers.call_result"));
    assert.ok(result.type === "host.local_servers.call_result" && result.payload.outcome.outcome === "completed");
    const snapshot = createHcpEnvelope("harness.session.snapshot.request", {session_id: "no-such-session"});
    host.send(snapshot);
    await host.next(() => host.received.find(message => message.type === "hcp.command.nack" && message.payload.command_id === snapshot.id));
    await host.next(() => heartbeats() >= before + 2 || undefined);
    assert.equal(eventMessages(host.received).length, 1);
    // A number that was never sent confirms only what was.
    host.send(createHcpEnvelope("host.local_servers.events_committed", {through_sequence: 1_000_000}));
    const second = await host.next(() => eventMessages(host.received)[1]);
    assert.deepEqual([eventIds(first), eventIds(second)], [["a"], ["b", "c"]]);
  } finally {await host.close();}
});

test("a connection lost before the confirmation sends the same events again, in order and with the same numbers", async () => {
  const host = await connected(taking);
  try {
    await subscribed(host);
    host.happen("a", "b");
    const first = await host.next(() => eventMessages(host.received)[0]);
    host.drop();
    const again = await host.next(() => eventMessages(host.received)[1]);
    assert.deepEqual(again.payload.items.slice(0, first.payload.items.length), first.payload.items);
    confirm(host, again);
    host.drop();
    await host.next(() => host.connections() === 3 || undefined);
    await host.next(() => reports(host.received.slice(host.received.map(message => message.type).lastIndexOf("host.hello")))[0]);
    host.happen("c");
    await host.next(() => eventMessages(host.received).find(message => eventIds(message).includes("c")));
  } finally {await host.close();}
});

test("a subscription removed while the runner sleeps gets no more events, and the late one does no harm", async () => {
  const host = await connected(taking);
  try {
    await subscribed(host);
    await host.next(() => host.closes[0]);
    // The app has dropped its subscription. The runner cannot know, wakes for an event, and learns it then.
    host.happen("late");
    const late = await host.next(() => eventMessages(host.received)[0]);
    const none = createHcpEnvelope("host.local_servers.subscribe", {items: []});
    host.send(none);
    await host.next(() => host.received.find(message => message.type === "hcp.command.ack" && message.payload.command_id === none.id));
    confirm(host, late);
    await host.next(() => host.closes[1]);
    host.happen("never");
    await new Promise(resolve => setTimeout(resolve, 1_500));
    assert.deepEqual([host.connections(), eventMessages(host.received).length], [2, 1]);
  } finally {await host.close();}
});

test("a known subscription_id with other content is refused, and the saved set stays", async () => {
  const host = await connected(taking);
  try {
    const {subscribe} = await subscribed(host);
    const changed = createHcpEnvelope("host.local_servers.subscribe", {items: [{...subscribe.payload.items[0]!, arguments: {text: "other"}}]});
    host.send(changed);
    const nack = await host.next(() => host.received.find(message => message.type === "hcp.command.nack"));
    assert.ok(nack.type === "hcp.command.nack" && nack.payload.command_id === changed.id && nack.payload.error.code === "duplicate_subscription_payload_mismatch");
    host.happen("a");
    assert.deepEqual(eventIds(await host.next(() => eventMessages(host.received)[0])), ["a"]);
  } finally {await host.close();}
});
