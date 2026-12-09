import assert from "node:assert/strict";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {
  harnessProviderSnapshotSchema,
  hcpHarnessEventPayloadSchema,
  type HcpHarnessEventPayload,
  type HcpSessionStartPayload,
} from "@harness-control/protocol";
import {ProviderInstanceConfigSchema, RunnerConfigSchema, type ProviderInstanceConfig} from "../config/index.js";
import {
  ANTIGRAVITY_LOGIN_COMMAND,
  AntigravityHarnessAdapter,
  parseAntigravityModels,
  resolveAntigravityModelId,
  type AntigravityCommandResolver,
} from "./adapters/providers/antigravity.js";
import {HarnessAdapterRegistry, HarnessSessionManager} from "./index.js";

const fakeAgy = fileURLToPath(new URL("../../test-fixtures/fake-agy-cli.mjs", import.meta.url));
const fastDeadlines = {initializeMs: 5_000, sessionMs: 5_000, cancelMs: 300};
const fakeResolver: AntigravityCommandResolver = (_provider, subcommandArgs) => ({
  executable: process.execPath,
  args: [fakeAgy, ...subcommandArgs],
});

type Event = Omit<HcpHarnessEventPayload, "data"> & {data: Record<string, unknown>};

function provider(env: Record<string, string> = {}, overrides: Partial<ProviderInstanceConfig> = {}): ProviderInstanceConfig {
  return ProviderInstanceConfigSchema.parse({
    id: "antigravity-local",
    driver_kind: "antigravity",
    display_name: "Antigravity",
    env,
    ...overrides,
  });
}

test("parseAntigravityModels groups effort variants in canonical order and preserves standalone models", () => {
  const models = parseAntigravityModels([
    "Fetching available models...",
    "gemini-4-neon-high\tGemini 4 Neon (High)",
    "gemini-4-neon-xhigh\tGemini 4 Neon (XHigh)",
    "gemini-4-neon-medium\tGemini 4 Neon (Medium)",
    "gemini-4-neon-low\tGemini 4 Neon (Low)",
    "gemini-pro-orchestrator-neon\tOrchestrator (Neon)",
    "claude-opus-5-5-high\tClaude Opus 5.5 (High)",
    "claude-opus-5-5-low\tClaude Opus 5.5 (Low)",
  ].join("\n"));

  assert.equal(models.length, 3);
  assert.equal(models[0]!.id, "gemini-4-neon");
  assert.equal(models[0]!.label, "Gemini 4 Neon");
  assert.equal(models[0]!.is_default, true);
  assert.deepEqual(models[0]!.capabilities.option_descriptors, [{
    id: "effort",
    label: "Effort",
    role: "reasoning_effort",
    type: "select",
    values: [
      {value: "low", label: "Low"},
      {value: "medium", label: "Medium"},
      {value: "high", label: "High"},
      {value: "xhigh", label: "XHigh"},
    ],
    default_value: "medium",
  }]);
  assert.deepEqual(models[1], {
    id: "gemini-pro-orchestrator-neon",
    label: "Orchestrator (Neon)",
    capabilities: {option_descriptors: []},
  });
  assert.equal(models[2]!.capabilities.option_descriptors[0]!.default_value, "high");
});

test("resolveAntigravityModelId resolves base+effort, base default, exact ids, and rejects unknown models", () => {
  const catalog = {
    initial: "gemini-4-neon-high",
    available: new Set(["gemini-4-neon-low", "gemini-4-neon-medium", "gemini-4-neon-high", "gemini-pro-orchestrator-neon"]),
  };
  assert.equal(resolveAntigravityModelId("gemini-4-neon", "low", catalog), "gemini-4-neon-low");
  assert.equal(resolveAntigravityModelId("gemini-4-neon", undefined, catalog), "gemini-4-neon-medium");
  assert.equal(resolveAntigravityModelId("gemini-pro-orchestrator-neon", undefined, catalog), "gemini-pro-orchestrator-neon");
  assert.equal(resolveAntigravityModelId("default", undefined, catalog), "gemini-4-neon-high");
  assert.throws(() => resolveAntigravityModelId("gemini-4-neon", "xhigh", catalog), /does not offer model/);
  assert.throws(() => resolveAntigravityModelId("no-such-model", undefined, catalog), /does not offer model/);
});

test("probe discovers Antigravity models, capabilities, auth state, and configuration errors", async () => {
  const adapter = new AntigravityHarnessAdapter({deadlines: fastDeadlines, resolveCommand: fakeResolver});
  const ready = await adapter.probe(provider());
  assert.equal(ready.status, "ready");
  assert.equal(ready.version, "Antigravity ACP Server 1.5.27");
  assert.deepEqual(ready.models.map(model => model.id), ["gemini-4-neon", "gemini-pro-orchestrator-neon"]);
  const capabilities = harnessProviderSnapshotSchema.shape.execution_capabilities.unwrap().parse(ready.execution_capabilities);
  assert.equal(capabilities.session_continuation, true);
  assert.equal(capabilities.plan_mode, true);
  assert.equal(capabilities.execution_profiles?.[0]?.mcp_attachments, true);
  assert.deepEqual(capabilities.approval_policies, ["ask", "auto_edits", "full_access"]);
  assert.deepEqual(capabilities.sandbox_modes, ["danger_full_access"]);

  const unauth = await adapter.probe(provider({FAKE_AGY_MODELS_AUTH: "1"}));
  assert.equal(unauth.status, "unauthenticated");
  assert.equal(unauth.loginCommand, ANTIGRAVITY_LOGIN_COMMAND);

  const initUnauth = await adapter.probe(provider({FAKE_AGY_INIT_AUTH: "1"}));
  assert.equal(initUnauth.status, "unauthenticated");
  assert.equal(initUnauth.loginCommand, ANTIGRAVITY_LOGIN_COMMAND);

  const badLaunchArgs = await adapter.probe(provider({}, {launch_args: ["--extra"]}));
  assert.equal(badLaunchArgs.status, "unavailable");
  assert.match(badLaunchArgs.message!, /launch_args/);
});

test("session sets model/effort, approval mode, plan mode transitions, and --dangerously-skip-permissions for full_access", async () => {
  const cwd = await mkdtemp(join(tmpdir(), "hcp-agy-"));
  const record = join(cwd, "frames.jsonl");
  const adapter = new AntigravityHarnessAdapter({deadlines: fastDeadlines, resolveCommand: fakeResolver});
  const manager = new HarnessSessionManager(RunnerConfigSchema.parse({
    runner_id: "runner",
    control_plane_url: "ws://localhost:1",
    workspaces: [{id: "workspace", path: cwd}],
    provider_instances: [provider({FAKE_AGY_RECORD: record})],
  }), {adapterRegistry: new HarnessAdapterRegistry([adapter])});

  const start: HcpSessionStartPayload = {
    session_id: "session-auto-edits",
    workspace_id: "workspace",
    provider_instance_id: "antigravity-local",
    driver_kind: "antigravity",
    cwd,
    model_selection: {model: "gemini-4-neon", options: [{id: "effort", value: "medium"}]},
    sandbox_mode: "danger_full_access",
    approval_policy: "auto_edits",
    continue_session: false,
    mcp_servers: [],
  };

  try {
    await manager.startSession(start);
    const planEvents: Event[] = [];
    const planReturned = await manager.sendTurn(
      {session_id: start.session_id, turn_id: "turn-plan", input: "draft plan", mode: "plan"},
      event => {planEvents.push(event);},
    );
    planEvents.push(...planReturned);
    for (const event of planEvents) hcpHarnessEventPayloadSchema.parse(event);
    assert.equal(planEvents.find(e => e.event_type === "turn.completed")?.data.final_output &&
      (planEvents.find(e => e.event_type === "turn.completed")!.data.final_output as {final_text: string}).final_text, "agy:draft plan");

    const normalEvents: Event[] = [];
    const normalReturned = await manager.sendTurn(
      {session_id: start.session_id, turn_id: "turn-normal", input: "execute"},
      event => {normalEvents.push(event);},
    );
    normalEvents.push(...normalReturned);
    assert.equal(normalEvents.find(e => e.event_type === "turn.completed")!.event_type, "turn.completed");

    await manager.stopSession(start.session_id, "done");

    await manager.startSession({...start, session_id: "session-full", approval_policy: "full_access"});
    await manager.stopSession("session-full", "done");

    const frames = (await readFile(record, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    const launches = frames.filter(frame => frame.type === "launch");
    assert.deepEqual(launches[0].args, ["acp"]);
    assert.deepEqual(launches[1].args, ["acp", "--dangerously-skip-permissions"]);

    const setModels = frames.filter(frame => frame.method === "session/set_model").map(frame => frame.params.modelId);
    assert.deepEqual(setModels, ["gemini-4-neon-medium", "gemini-4-neon-medium"]);

    const setModes = frames.filter(frame => frame.method === "session/set_mode").map(frame => frame.params.modeId);
    assert.deepEqual(setModes, ["accept-edits", "plan", "accept-edits"]);
  } finally {
    await adapter.close();
    await rm(cwd, {recursive: true, force: true});
  }
});
