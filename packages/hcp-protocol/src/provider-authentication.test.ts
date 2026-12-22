import assert from "node:assert/strict";
import test from "node:test";
import {createHcpEnvelope, parseHcpMessage, PROVIDER_AUTHENTICATION_ERROR_CODES, providerAuthenticationRejection, sameProviderAuthentication, type ProviderAuthenticationBinding} from "./index.js";

const binding: ProviderAuthenticationBinding = {provider_instance_id: "one", method: "subscription", verified_subject_ref: "a".repeat(64),
  identity_scope: "b".repeat(64), binding_generation: "2f1b9d5e-7c1a-4e0f-9b7d-0b8f3f6d2a11"};

test("bindings authorize the same login only when every field is equal", () => {
  assert.equal(sameProviderAuthentication(binding, {...binding}), true);
  const changes: Partial<ProviderAuthenticationBinding>[] = [{provider_instance_id: "two"}, {method: "api_key"}, {verified_subject_ref: "c".repeat(64)},
    {identity_scope: "c".repeat(64)}, {binding_generation: "7d3f2a14-9a57-4f0e-8a53-6b1f0c9d4e22"}];
  assert.equal(changes.length, Object.keys(binding).length);
  for (const change of changes) assert.equal(sameProviderAuthentication(binding, {...binding, ...change}), false);
});

test("each rejection has one error code, and other codes are not rejections", () => {
  for (const [reason, code] of Object.entries(PROVIDER_AUTHENTICATION_ERROR_CODES)) assert.equal(providerAuthenticationRejection(code), reason);
  assert.equal(providerAuthenticationRejection("native_turn_failed"), undefined);
});

// JSON Schema cannot compare two fields, so this rule has no conformance fixture.
test("a binding travels only with its own provider instance", () => {
  const start = (provider_instance_id: string) => createHcpEnvelope("harness.session.start", {session_id: "session", workspace_id: "workspace", provider_instance_id,
    driver_kind: "codex", cwd: "/workspace", sandbox_mode: "read_only", approval_policy: "ask", continue_session: false, model_selection: {model: "model"},
    mcp_servers: [], required_authentication: binding});
  const snapshot = (provider_instance_id: string) => createHcpEnvelope("host.capabilities.updated", {local_capabilities: [], workspaces: [], providers: [{
    provider_instance_id, driver_kind: "codex", enabled: true, installed: true, status: "ready", availability: "available", models: [],
    authentication: {status: "observed", binding, evidence_kind: "provider_runtime", observed_at: "2026-01-01T00:00:00Z"}}]});
  for (const message of [start, snapshot]) {
    assert.equal(parseHcpMessage(message("one")).type, message("one").type);
    assert.throws(() => parseHcpMessage(message("two")), /another provider instance|its own provider instance/);
  }
});
