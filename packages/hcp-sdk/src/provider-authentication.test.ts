import assert from "node:assert/strict";
import test from "node:test";
import {createHcpEnvelope, HCP_PROVIDER_AUTHENTICATION_CAPABILITY, type HcpMessage, type HcpSessionStartPayload} from "@harness-control/protocol";
import {HcpHostConnection} from "./index.js";

const start: HcpSessionStartPayload = {session_id: "session", workspace_id: "workspace", provider_instance_id: "one", driver_kind: "codex", cwd: "/workspace",
  sandbox_mode: "read_only", approval_policy: "ask", continue_session: false, model_selection: {model: "model"}, mcp_servers: [],
  required_authentication: {provider_instance_id: "one", method: "subscription", verified_subject_ref: "a".repeat(64), identity_scope: "b".repeat(64),
    binding_generation: "2f1b9d5e-7c1a-4e0f-9b7d-0b8f3f6d2a11"}};

function connected(capabilities: string[]) {
  const sent: HcpMessage[] = [];
  const peer = new HcpHostConnection({send: message => sent.push(message)});
  peer.receive(createHcpEnvelope("host.hello", {runner_id: "runner", host_id: "host", runner_version: "test", supported_protocol_versions: ["hcp.v0"], capabilities}));
  peer.accept({protocol_version: "hcp.v0", heartbeat_interval_seconds: 10});
  return {peer, starts: () => sent.filter(message => message.type === "harness.session.start")};
}

test("a protected session is sent only to a runner that can enforce it", async () => {
  const old = connected([]);
  assert.throws(() => old.peer.startSession(start), /cannot enforce the required provider login/);
  assert.equal(old.starts().length, 0);
  const {required_authentication: _required, ...unprotected} = start;
  old.peer.startSession(unprotected).catch(() => {});
  assert.equal(old.starts().length, 1);
  old.peer.disconnect();

  const current = connected([HCP_PROVIDER_AUTHENTICATION_CAPABILITY]);
  current.peer.startSession(start).catch(() => {});
  assert.equal(current.starts().length, 1);
  current.peer.disconnect();
});
