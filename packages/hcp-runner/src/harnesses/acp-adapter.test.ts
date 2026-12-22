import assert from "node:assert/strict";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import {harnessProviderSnapshotSchema, hcpHarnessEventPayloadSchema, type HcpHarnessEventPayload, type HcpSessionStartPayload} from "@harness-control/protocol";
import {RunnerConfigSchema, ProviderInstanceConfigSchema, type ProviderInstanceConfig} from "../config/index.js";
import {AcpHarnessAdapter, type AcpHarnessAdapterOptions} from "./adapters/providers/acp.js";
import {HarnessAdapterRegistry, HarnessSessionManager} from "./index.js";

const agent = fileURLToPath(new URL("../../test-fixtures/fake-acp-agent.mjs", import.meta.url));
/** Event data read as plain records; the schema parse in `turn` already validated each event. */
type Event = Omit<HcpHarnessEventPayload, "data"> & {data: Record<string, unknown>};
const fastDeadlines = {initializeMs: 5_000, sessionMs: 5_000, cancelMs: 300};

function provider(env: Record<string, string> = {}, overrides: Partial<ProviderInstanceConfig> = {}): ProviderInstanceConfig {
  return ProviderInstanceConfigSchema.parse({id: "acp-fake", driver_kind: "acp", executable_path: process.execPath,
    launch_args: [agent], env, ...overrides});
}

type Frame = {method?: string; params?: Record<string, unknown>; result?: unknown};
type Fixture = {manager: HarnessSessionManager; cwd: string; record: string; start: HcpSessionStartPayload;
  frames(): Promise<Frame[]>; received(matches: (frame: Frame) => boolean): Promise<void>; close(): Promise<void>};

async function fixture(env: Record<string, string> = {}, options: AcpHarnessAdapterOptions = {}): Promise<Fixture> {
  const cwd = await mkdtemp(join(tmpdir(), "hcp-acp-"));
  const record = join(cwd, "frames.jsonl");
  const adapter = new AcpHarnessAdapter({deadlines: fastDeadlines, ...options});
  const manager = new HarnessSessionManager(RunnerConfigSchema.parse({runner_id: "runner", control_plane_url: "ws://localhost:1",
    workspaces: [{id: "workspace", path: cwd}], provider_instances: [provider({...env, FAKE_ACP_RECORD: record})]}),
  {adapterRegistry: new HarnessAdapterRegistry([adapter])});
  const start: HcpSessionStartPayload = {session_id: "session", workspace_id: "workspace", provider_instance_id: "acp-fake", driver_kind: "acp",
    cwd, model_selection: {model: "default"}, sandbox_mode: "danger_full_access", approval_policy: "ask", continue_session: false, mcp_servers: []};
  const frames = async (): Promise<Frame[]> => {
    const lines = (await readFile(record, "utf8").catch((error: NodeJS.ErrnoException) => {if (error.code === "ENOENT") return ""; throw error;})).trim();
    return lines ? lines.split("\n").map(line => JSON.parse(line)) : [];
  };
  return {manager, cwd, record, start, frames,
    /** The agent records frames in its own process, so a frame the runner has sent can appear later. */
    async received(matches) {
      for (const deadline = Date.now() + 5_000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 10)))
        if ((await frames()).some(matches)) return;
      throw new Error("The agent did not receive the expected frame.");
    },
    async close() {
      if (manager.activeSessionCount()) await manager.stopSession("session", "cleanup");
      await adapter.close();
      await rm(cwd, {recursive: true, force: true});
    }};
}

/** Runs a turn through the session manager, answering approvals with `decide`, and returns its validated events. */
async function turn(f: Fixture, turnId: string, input: string,
  during: (event: Event) => void = () => {}): Promise<Event[]> {
  const events: Event[] = [];
  const returned = await f.manager.sendTurn({session_id: "session", turn_id: turnId, input}, event => {events.push(event); during(event);});
  events.push(...returned);
  for (const event of events) hcpHarnessEventPayloadSchema.parse(event);
  return events.filter(event => event.turn_id === turnId);
}
const terminal = (events: Event[]) => {
  const terminals = events.filter(event => ["turn.completed", "turn.failed", "turn.cancelled"].includes(event.event_type));
  assert.equal(terminals.length, 1, `exactly one terminal event: ${JSON.stringify(events.map(event => event.event_type))}`);
  return terminals[0]!;
};
const errorCode = (event: Event) => (event.data.error as {code: string}).code;

test("probe initializes the agent and publishes only what ACP and the agent support", async () => {
  const adapter = new AcpHarnessAdapter();
  const status = await adapter.probe(provider());
  assert.equal(status.status, "ready");
  assert.equal(status.version, "fake-acp 1.0.0");
  assert.deepEqual(status.models.map(model => model.id), ["default"]);
  const capabilities = harnessProviderSnapshotSchema.shape.execution_capabilities.unwrap().parse(status.execution_capabilities);
  assert.equal(capabilities.session_continuation, false, "the fake agent does not advertise loadSession");
  assert.equal(capabilities.execution_profiles?.[0]?.mcp_attachments, false, "the fake agent does not accept HTTP MCP");
  assert.deepEqual([capabilities.sandbox_modes, capabilities.approval_policies], [["danger_full_access"], ["ask"]]);
  assert.equal(capabilities.native_history, false);
  assert.equal((await adapter.probe(provider({FAKE_ACP_LOAD: "1"}))).execution_capabilities?.session_continuation, true);

  const otherVersion = await adapter.probe(provider({FAKE_ACP_PROTOCOL: "2"}));
  assert.equal(otherVersion.status, "unavailable");
  assert.match(otherVersion.message!, /protocol version 2/);
  const missing = await adapter.probe(provider({}, {executable_path: join(tmpdir(), "no-such-acp-agent")}));
  assert.deepEqual([missing.installed, missing.status], [false, "unavailable"]);
  const unconfigured = await adapter.probe(ProviderInstanceConfigSchema.parse({id: "bare", driver_kind: "acp"}));
  assert.match(unconfigured.message!, /executable_path/);
});

test("a text turn streams reasoning, text and plan snapshots, and the session keeps one ACP session across turns", async () => {
  const f = await fixture();
  try {
    const started: Event[] = await f.manager.startSession(f.start);
    const configured = started.find(event => event.event_type === "session.configured")!;
    assert.equal(configured.data.native_reference, "sess-1");
    const events = await turn(f, "turn-1", "first");
    assert.deepEqual(events.filter(event => event.event_type === "content.delta").map(event => event.data.delta), ["Hello ", "world:first"]);
    assert.deepEqual(events.filter(event => event.event_type === "reasoning.delta").map(event => event.data.delta), ["thinking"]);
    const reasoningLifecycle = events
      .filter(event => ["item.started", "reasoning.delta", "item.completed", "content.delta"].includes(event.event_type))
      .map(event => event.event_type === "item.started" || event.event_type === "item.completed"
        ? `${event.event_type}:${String(event.data.item_type)}`
        : event.event_type);
    assert.deepEqual(reasoningLifecycle, [
      "item.started:reasoning",
      "reasoning.delta",
      "item.completed:reasoning",
      "content.delta",
      "content.delta",
    ]);
    const plan = events.find(event => event.event_type === "turn.plan.updated")!;
    assert.deepEqual((plan.data.native_plan as {steps: Array<{text: string; status: string}>}).steps.map(step => [step.text, step.status]),
      [["Say hello", "running"], ["Stop", "pending"]]);
    const done = terminal(events);
    assert.equal(done.event_type, "turn.completed");
    assert.equal((done.data.final_output as {final_text: string}).final_text, "Hello world:first");
    assert.equal(terminal(await turn(f, "turn-2", "second")).event_type, "turn.completed");
    const frames = await f.frames();
    assert.equal(frames.filter(frame => frame.method === "session/new").length, 1);
    assert.deepEqual(frames.filter(frame => frame.method === "session/prompt").map(frame => frame.params!.sessionId), ["sess-1", "sess-1"]);
    assert.deepEqual((frames.find(frame => frame.method === "initialize")!.params!.clientCapabilities), {fs: {readTextFile: false, writeTextFile: false}, terminal: false},
      "HCP never offers to run the agent's file or terminal operations");
  } finally {await f.close();}
});

for (const [decision, option, status, reply] of [["accept", "allow", "completed", "approved"], ["decline", "deny", "failed", "rejected"]] as const) {
  test(`a permission request becomes an HCP approval; ${decision} selects the agent's one-time option`, async () => {
    const f = await fixture();
    try {
      await f.manager.startSession(f.start);
      const events = await turn(f, "turn-1", "SCENARIO:tool", event => {
        if (event.event_type !== "approval.requested") return;
        assert.deepEqual(event.data.allowed_decisions, ["accept", "decline"], "ACP's single isolated profile never remembers a decision");
        assert.deepEqual(Object.keys(event.data.decision_labels as object), ["accept", "decline"], "the agent's own option names describe each decision");
        assert.equal(event.data.request_type, "command");
        void f.manager.respondToMcpReview({request_id: event.data.request_id as string, session_id: "session", turn_id: "turn-1",
          action_hash: event.data.action_hash as string, decision, actor_id: "user"}, () => {});
      });
      assert.deepEqual(events.map(event => event.event_type).filter(type => type.startsWith("item.") || type.startsWith("approval.")),
        ["item.started", "approval.requested", "approval.resolved", "item.completed"]);
      assert.equal(events.find(event => event.event_type === "item.completed")!.data.status, status);
      assert.equal((terminal(events).data.final_output as {final_text: string}).final_text, reply);
      const answer = (await f.frames()).find(frame => frame.method === undefined && (frame.result as {outcome?: unknown})?.outcome);
      assert.deepEqual(answer!.result, {outcome: {outcome: "selected", optionId: option}});
    } finally {await f.close();}
  });
}

test("cancel mid-turn sends session/cancel, ends the turn once, and the session stays usable", async () => {
  const f = await fixture();
  try {
    await f.manager.startSession(f.start);
    const events = await turn(f, "turn-1", "SCENARIO:hang", event => {
      if (event.event_type === "content.delta") void f.manager.cancelTurn("session", "turn-1");
    });
    assert.equal(terminal(events).event_type, "turn.cancelled");
    assert.ok((await f.frames()).some(frame => frame.method === "session/cancel"));
    assert.equal(terminal(await turn(f, "turn-2", "after")).event_type, "turn.completed");
  } finally {await f.close();}
});

test("cancel during model selection stops setup without sending a prompt", async () => {
  const f = await fixture({FAKE_ACP_MODELS: "1", FAKE_ACP_HOLD_MODEL: "1"});
  try {
    await f.manager.startSession(f.start);
    const events: Event[] = [];
    const completed = f.manager.sendTurn({session_id: "session", turn_id: "turn-1", input: "must not start",
      model_selection: {model: "m2"}}, event => events.push(event));
    await f.received(frame => frame.method === "session/set_model");
    await f.manager.cancelTurn("session", "turn-1");
    events.push(...await completed);
    assert.equal(terminal(events).event_type, "turn.cancelled");
    assert.equal((await f.frames()).filter(frame => frame.method === "session/prompt").length, 0);
    assert.equal(errorCode(terminal(await turn(f, "turn-2", "after"))), "acp_setup_cancelled");
  } finally {await f.close();}
});

test("cancelling while a permission request is open answers it with ACP's cancelled outcome", async () => {
  const f = await fixture();
  try {
    await f.manager.startSession(f.start);
    const events = await turn(f, "turn-1", "SCENARIO:tool", event => {
      if (event.event_type === "approval.requested") void f.manager.cancelTurn("session", "turn-1");
    });
    assert.equal(terminal(events).event_type, "turn.cancelled");
    // The agent can acknowledge session/cancel before reading the permission
    // response. A later prompt on the same stream proves it consumed both.
    assert.equal(terminal(await turn(f, "turn-2", "after")).event_type, "turn.completed");
    await f.received(frame => frame.method === "session/cancel");
    await f.received(frame => JSON.stringify(frame.result) === JSON.stringify({outcome: {outcome: "cancelled"}}));
  } finally {await f.close();}
});

test("an agent crash fails the turn with a typed error and later turns fail the same way", async () => {
  const f = await fixture();
  try {
    await f.manager.startSession(f.start);
    const failed = terminal(await turn(f, "turn-1", "SCENARIO:crash"));
    assert.deepEqual([failed.event_type, errorCode(failed)], ["turn.failed", "acp_agent_exited"]);
    assert.match((failed.data.error as {message: string}).message, /exit code 3/);
    assert.equal(errorCode(terminal(await turn(f, "turn-2", "again"))), "acp_agent_exited");
  } finally {await f.close();}
});

test("the shared turn watchdog stops a silent agent with native_turn_unresponsive", async () => {
  const f = await fixture({}, {turnLimits: {silenceMs: 200, retryBudgetMs: 10_000}});
  try {
    await f.manager.startSession(f.start);
    const stalled = terminal(await turn(f, "turn-1", "SCENARIO:silent"));
    assert.deepEqual([stalled.event_type, errorCode(stalled)], ["turn.failed", "native_turn_unresponsive"]);
    assert.ok((await f.frames()).some(frame => frame.method === "session/cancel"), "a stalled turn is cancelled natively");
  } finally {await f.close();}
});

test("an agent that ignores session/cancel is retired after the cancel deadline", async () => {
  const f = await fixture({FAKE_ACP_IGNORE_CANCEL: "1"});
  try {
    await f.manager.startSession(f.start);
    const events = await turn(f, "turn-1", "SCENARIO:hang", event => {
      if (event.event_type === "content.delta") void f.manager.cancelTurn("session", "turn-1");
    });
    assert.equal(terminal(events).event_type, "turn.cancelled");
    assert.equal(errorCode(terminal(await turn(f, "turn-2", "after"))), "native_runtime_unresponsive");
  } finally {await f.close();}
});

test("agent stop reasons and malformed output fail the turn explicitly", async () => {
  const f = await fixture();
  try {
    await f.manager.startSession(f.start);
    assert.equal(errorCode(terminal(await turn(f, "turn-1", "SCENARIO:refuse"))), "acp_stop_refusal");
    assert.equal(errorCode(terminal(await turn(f, "turn-2", "SCENARIO:garbage"))), "acp_protocol_error");
  } finally {await f.close();}
});

test("unsupported requests are refused before or without native dispatch", async () => {
  const f = await fixture();
  try {
    // A refused start retires its session id, so each attempt uses its own.
    await assert.rejects(f.manager.startSession({...f.start, session_id: "s1", sandbox_mode: "workspace_write"}), /only danger_full_access/);
    await assert.rejects(f.manager.startSession({...f.start, session_id: "s2", approval_policy: "full_access"}), /only the 'ask' policy/);
    await assert.rejects(f.manager.startSession({...f.start, session_id: "s3", instructions: {text: "be brief", placement: "append"}}), {code: "instruction_placement_unsupported"});
    await assert.rejects(f.manager.startSession({...f.start, session_id: "s4", model_selection: {model: "unknown-model"}}), /reports no selectable models/);
    assert.equal((await f.frames()).filter(frame => frame.method === "session/prompt").length, 0);
    // A continuation key makes the manager retain the ACP session as a native conversation binding.
    await f.manager.startSession({...f.start, continuation_group_key: "group"});
    const events: Event[] = [];
    events.push(...await f.manager.sendTurn({session_id: "session", turn_id: "turn-1", input: "x", mode: "plan"}, event => events.push(event)));
    assert.equal(errorCode(terminal(events.filter(event => event.turn_id === "turn-1"))), "plan_mode_unsupported");
    await assert.rejects(f.manager.sendTurn({session_id: "session", turn_id: "turn-2", input: "", action: "compact"}), /compaction/);
    await assert.rejects(f.manager.conversationOperation("read-1", {session_id: "session", operation: {kind: "read"}}), /requires explicit read support/);
  } finally {await f.close();}
});

test("a missing session/load capability refuses continuation; with it, the replay is not re-emitted", async () => {
  const adapter = new AcpHarnessAdapter({deadlines: fastDeadlines});
  const cwd = await mkdtemp(join(tmpdir(), "hcp-acp-load-"));
  const start: HcpSessionStartPayload = {session_id: "session", workspace_id: "workspace", provider_instance_id: "acp-fake", driver_kind: "acp", cwd,
    model_selection: {model: "default"}, sandbox_mode: "danger_full_access", approval_policy: "ask", continue_session: true, continuation_group_key: "group", mcp_servers: []};
  const nativeConversation = {native_thread_id: "old-session", binding_hash: "hash", updated_at: new Date().toISOString(), approval_policy: "ask" as const,
    last_session_id: "previous", provider_instance_id: "acp-fake", workspace_id: "workspace", cwd, provider_binding_hash: "hash"};
  try {
    await assert.rejects(adapter.startSession({payload: start, provider: provider(), nativeConversation}), /does not support session\/load/);
    const session = await adapter.startSession({payload: start, provider: provider({FAKE_ACP_LOAD: "1"}), nativeConversation});
    assert.equal(session.native_thread_id, "old-session");
    const events: Array<{event_type: string; data: Record<string, unknown>}> = [];
    await adapter.sendTurn({payload: {session_id: "session", turn_id: "turn-1", input: "next"}, session, startPayload: start,
      provider: provider({FAKE_ACP_LOAD: "1"}), emitEvent: event => events.push(event)});
    assert.deepEqual(events.filter(event => event.event_type === "content.delta").map(event => event.data.delta), ["Hello ", "world:next"],
      "load replay frames belong to no turn");
  } finally {await adapter.close(); await rm(cwd, {recursive: true, force: true});}
});

test("agent-reported models are selected with session/set_model; MCP and auth failures are typed", async () => {
  const adapter = new AcpHarnessAdapter({deadlines: fastDeadlines});
  const cwd = await mkdtemp(join(tmpdir(), "hcp-acp-models-"));
  const record = join(cwd, "frames.jsonl");
  const start: HcpSessionStartPayload = {session_id: "session", workspace_id: "workspace", provider_instance_id: "acp-fake", driver_kind: "acp", cwd,
    model_selection: {model: "m2"}, sandbox_mode: "danger_full_access", approval_policy: "ask", continue_session: false, mcp_servers: []};
  try {
    await adapter.startSession({payload: start, provider: provider({FAKE_ACP_MODELS: "1", FAKE_ACP_RECORD: record})});
    const frames = (await readFile(record, "utf8")).trim().split("\n").map(line => JSON.parse(line));
    assert.deepEqual(frames.find(frame => frame.method === "session/set_model").params, {sessionId: "sess-1", modelId: "m2"});
    await adapter.stopSession({sessionId: "session"});
    await assert.rejects(adapter.startSession({payload: {...start, model_selection: {model: "m9"}}, provider: provider({FAKE_ACP_MODELS: "1"})}),
      (error: {code?: string}) => error.code === "acp_model_unsupported");
    await assert.rejects(adapter.startSession({payload: {...start, model_selection: {model: "default"}}, provider: provider({FAKE_ACP_AUTH: "1"})}),
      (error: {code?: string}) => error.code === "acp_auth_required");
    await assert.rejects(adapter.startSession({payload: {...start, model_selection: {model: "default"}}, provider: provider(),
      mcpServers: [{name: "tools", transport: "streamable_http", url: "http://127.0.0.1:9/mcp", headers: {}}]}),
    (error: {code?: string}) => error.code === "acp_mcp_http_unsupported");
  } finally {await adapter.close(); await rm(cwd, {recursive: true, force: true});}
});

test("stopping the session stops the agent's process group", async () => {
  const adapter = new AcpHarnessAdapter({deadlines: fastDeadlines});
  const cwd = await mkdtemp(join(tmpdir(), "hcp-acp-stop-"));
  try {
    await adapter.startSession({payload: {session_id: "session", workspace_id: "workspace", provider_instance_id: "acp-fake", driver_kind: "acp", cwd,
      model_selection: {model: "default"}, sandbox_mode: "danger_full_access", approval_policy: "ask", continue_session: false, mcp_servers: []}, provider: provider()});
    const pids = (await import("node:child_process")).execFileSync("pgrep", ["-f", agent]).toString().trim().split("\n").map(Number);
    assert.ok(pids.length >= 1);
    await adapter.stopSession({sessionId: "session"});
    for (const pid of pids) assert.throws(() => process.kill(pid, 0), /ESRCH/);
  } finally {await adapter.close(); await rm(cwd, {recursive: true, force: true});}
});

test("agent usage reports become context occupancy, cumulative session cost and partial per-turn usage", async () => {
  const f = await fixture();
  try {
    await f.manager.startSession(f.start);
    const events = await turn(f, "turn-1", "SCENARIO:usage");
    const context = events.filter(event => event.event_type === "context.updated").map(event => event.data);
    assert.equal(context.length, 1);
    assert.deepEqual({...context[0], observed_at: undefined}, {status: "measured", source: "acp.session.usage_update", observed_at: undefined,
      selection: {model: "default"}, measurement_scope: "retained_conversation", used_tokens: 1200, capacity_tokens: 200000});
    assert.deepEqual(events.filter(event => event.event_type === "usage.updated").map(event => event.data), [
      {scope: "conversation", status: "complete", source: "acp.session.usage_update.cost", cost_usd: 0.012},
      // Cache and thought counters are not asserted as HCP subsets: ACP does not define their inclusion.
      {scope: "turn", status: "partial", source: "acp.prompt_response.usage", input_tokens: 1000, output_tokens: 500, total_tokens: 1500}]);
    const output = terminal(events).data.final_output as Record<string, unknown>;
    assert.deepEqual(output.usage, {scope: "turn", status: "partial", source: "acp.prompt_response.usage", input_tokens: 1000, output_tokens: 500, total_tokens: 1500});
    assert.equal((output.context as {capacity_tokens: number}).capacity_tokens, 200000);

    // A non-USD cost and an unknown window are left out rather than converted or invented.
    const other = await turn(f, "turn-2", "SCENARIO:usage-eur unknown-window");
    assert.equal(other.filter(event => event.event_type === "usage.updated" && event.data.cost_usd !== undefined).length, 0);
    assert.equal((other.find(event => event.event_type === "context.updated")!.data as {capacity_tokens?: number}).capacity_tokens, undefined);

    // An agent that reports nothing produces no usage or context claim at all.
    const silent = await turn(f, "turn-3", "plain");
    assert.deepEqual(silent.filter(event => ["usage.updated", "context.updated"].includes(event.event_type)), []);
    const plain = terminal(silent).data.final_output as Record<string, unknown>;
    assert.equal(plain.usage, undefined);
    assert.equal(plain.context, undefined);
  } finally {await f.close();}
});

test("a loaded ACP session's cumulative cost is partial, because earlier spend may not be restored", async () => {
  const adapter = new AcpHarnessAdapter({deadlines: fastDeadlines});
  const cwd = await mkdtemp(join(tmpdir(), "hcp-acp-cost-"));
  const start: HcpSessionStartPayload = {session_id: "session", workspace_id: "workspace", provider_instance_id: "acp-fake", driver_kind: "acp", cwd,
    model_selection: {model: "default"}, sandbox_mode: "danger_full_access", approval_policy: "ask", continue_session: true, continuation_group_key: "group", mcp_servers: []};
  const nativeConversation = {native_thread_id: "old-session", binding_hash: "hash", updated_at: new Date().toISOString(), approval_policy: "ask" as const,
    last_session_id: "previous", provider_instance_id: "acp-fake", workspace_id: "workspace", cwd, provider_binding_hash: "hash"};
  try {
    const session = await adapter.startSession({payload: start, provider: provider({FAKE_ACP_LOAD: "1"}), nativeConversation});
    const events: Array<{event_type: string; data: Record<string, unknown>}> = [];
    await adapter.sendTurn({payload: {session_id: "session", turn_id: "turn-1", input: "SCENARIO:usage"}, session, startPayload: start,
      provider: provider({FAKE_ACP_LOAD: "1"}), emitEvent: event => events.push(event)});
    assert.deepEqual(events.filter(event => event.event_type === "usage.updated" && event.data.scope === "conversation").map(event => event.data),
      [{scope: "conversation", status: "partial", source: "acp.session.usage_update.cost", cost_usd: 0.012}]);
  } finally {await adapter.close(); await rm(cwd, {recursive: true, force: true});}
});
