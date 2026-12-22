import assert from "node:assert/strict";
import {test} from "node:test";
import {tmpdir} from "node:os";
import {WebSocketServer, type WebSocket} from "ws";
import {HCP_PROVIDER_AUTHENTICATION_CAPABILITY, HCP_VERSION, createHcpEnvelope, parseJsonHcpMessage, type HcpMessage, type HcpSessionStartPayload,
  type ProviderAuthentication} from "@harness-control/protocol";
import {RunnerConfigSchema} from "../config/index.js";
import {HarnessAdapterRegistry, MockHarnessAdapter, type HarnessAdapter} from "../harnesses/adapters.js";
import type {ProviderSubjectObservation} from "../harnesses/adapters/types.js";
import {HarnessSessionManager} from "../harnesses/index.js";
import {RunnerConnection} from "./index.js";
import {createLocalHcpConnection} from "./local-transport.js";

const login = (name: string): ProviderSubjectObservation => ({status: "observed", subject: {method: "subscription",
  verified_subject_ref: name.repeat(64), identity_scope: name.repeat(64)}});

function runner(control_plane_url = "ws://127.0.0.1:1") {
  const state = {login: login("a"), probes: 0};
  const adapter: HarnessAdapter = Object.assign(new MockHarnessAdapter(), {observeAuthentication: async () => {state.probes++; return state.login;}});
  const config = RunnerConfigSchema.parse({runner_id: "runner", control_plane_url, workspaces: [{id: "workspace", path: tmpdir()}],
    provider_instances: [{id: "one", driver_kind: "mock"}]});
  return {state, config, manager: new HarnessSessionManager(config, {adapterRegistry: new HarnessAdapterRegistry([adapter])})};
}

async function connected(accepted: {provider_authentication?: true}) {
  const server = new WebSocketServer({port: 0, host: "127.0.0.1"});
  await new Promise(resolve => server.once("listening", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const received: HcpMessage[] = [];
  let socket: WebSocket | undefined;
  server.on("connection", opened => {
    socket = opened;
    opened.on("message", raw => {
      const message = parseJsonHcpMessage(raw.toString());
      received.push(message);
      if (message.type === "host.hello") opened.send(JSON.stringify(createHcpEnvelope("host.accepted",
        {protocol_version: HCP_VERSION, heartbeat_interval_seconds: 30, ...accepted})));
    });
  });
  const {state, config, manager} = runner(`ws://127.0.0.1:${address.port}`);
  const connection = new RunnerConnection({config, runnerVersion: "test", harnessSessions: manager});
  await connection.connect();
  const next = async <T>(read: (messages: HcpMessage[]) => T | undefined): Promise<T> => {
    for (const deadline = Date.now() + 10_000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 10))) {
      const value = read(received);
      if (value !== undefined) return value;
    }
    throw new Error(`The expected message did not arrive after ${received.map(message => message.type).join(", ")}.`);
  };
  return {state, received, next, send: (message: HcpMessage) => {socket!.send(JSON.stringify(message));},
    close: async () => {await connection.close(); await new Promise(resolve => server.close(resolve));}};
}

const authentications = (messages: HcpMessage[]): (ProviderAuthentication | undefined)[] => messages.flatMap(message =>
  message.type === "host.capabilities.updated" ? [message.payload.providers[0]!.authentication] : []);
const observed = (value: ProviderAuthentication | undefined) => value?.status === "observed" ? value.binding : undefined;

test("a host that did not ask receives no login data and causes no identity probe", async () => {
  const host = await connected({});
  try {
    await host.next(messages => authentications(messages).length ? true : undefined);
    const hello = host.received[0];
    assert.ok(hello?.type === "host.hello" && hello.payload.capabilities.includes(HCP_PROVIDER_AUTHENTICATION_CAPABILITY));
    assert.deepEqual(authentications(host.received), [undefined]);
    assert.equal(host.state.probes, 0);
  } finally {await host.close();}
});

test("a host that asks receives the binding, a refused start is not applied, and the new login is published", async () => {
  const host = await connected({provider_authentication: true});
  try {
    const binding = await host.next(messages => observed(authentications(messages)[0]));
    const start: HcpSessionStartPayload = {session_id: "session", workspace_id: "workspace", provider_instance_id: "one", driver_kind: "mock", cwd: tmpdir(),
      sandbox_mode: "read_only", approval_policy: "ask", continue_session: false, model_selection: {model: "mock"}, mcp_servers: [], required_authentication: binding};
    const command = createHcpEnvelope("harness.session.start", start);
    host.send(command);
    await host.next(messages => messages.find(message => message.type === "hcp.command.ack" && message.payload.command_id === command.id));

    host.state.login = login("b");
    const refused = createHcpEnvelope("harness.session.start", {...start, session_id: "second"});
    host.send(refused);
    const nack = await host.next(messages => messages.find(message => message.type === "hcp.command.nack"));
    assert.ok(nack.type === "hcp.command.nack");
    assert.equal(nack.payload.command_id, refused.id);
    assert.equal(nack.payload.error.code, "provider_authentication_binding_changed");
    assert.equal(nack.payload.not_applied, true);

    const replaced = await host.next(messages => {
      const latest = observed(authentications(messages).at(-1));
      return latest && latest.binding_generation !== binding.binding_generation ? latest : undefined;
    });
    assert.notEqual(replaced.verified_subject_ref, binding.verified_subject_ref);
    await host.next(messages => messages.find(message => message.type === "harness.event" && message.payload.session_id === "session" && message.payload.event_type === "session.exited"));
  } finally {await host.close();}
});

test("the in-process transport negotiates the same contract", async () => {
  for (const provider_authentication of [undefined, true] as const) {
    const {config, manager} = runner(), received: HcpMessage[] = [];
    const transport = createLocalHcpConnection({config, harnessSessions: manager, sendToHost: raw => received.push(parseJsonHcpMessage(raw))});
    try {
      transport.start();
      assert.ok(received[0]?.type === "host.hello" && received[0].payload.capabilities.includes(HCP_PROVIDER_AUTHENTICATION_CAPABILITY));
      await transport.receiveFromHost(JSON.stringify(createHcpEnvelope("host.accepted", {protocol_version: HCP_VERSION, heartbeat_interval_seconds: 30,
        ...(provider_authentication ? {provider_authentication} : {})})));
      assert.equal(authentications(received)[0]?.status, provider_authentication ? "observed" : undefined);
    } finally {await transport.close();}
  }
});
