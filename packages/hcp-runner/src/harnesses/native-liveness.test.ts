import assert from "node:assert/strict";
import {chmod, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it} from "node:test";
import {hcpHarnessEventPayloadSchema, type HcpSessionStartPayload} from "@harness-control/protocol";
import type {ProviderInstanceConfig} from "../config/index.js";
import type {Query, SDKMessage} from "@anthropic-ai/claude-agent-sdk";
import {ClaudeHarnessAdapter, CodexHarnessAdapter, type HarnessAdapterEvent, type HarnessAdapterTurnInput} from "./adapters.js";
import type {ClaudeQueryFactory} from "./adapters/providers/claude-runtime.js";
import {NativeTurns} from "./adapters/providers/native-turn.js";
import {NativeTurnMonitor, NativeTurnStalledError} from "./adapters/providers/native-turn-monitor.js";

const wait = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));
const limits = {silenceMs: 200, retryBudgetMs: 300};

it("the monitor fails a silent turn and never while a tool or user decision is pending", async () => {
  const failures: NativeTurnStalledError[] = [];
  const monitor = new NativeTurnMonitor(limits, failure => failures.push(failure));
  monitor.hold("item:command");
  monitor.observe({event_type: "approval.requested", turn_id: "turn", data: {request_id: "approval"}});
  await wait(350);
  assert.equal(failures.length, 0);
  monitor.release("item:command");
  monitor.observe({event_type: "approval.resolved", turn_id: "turn", data: {request_id: "approval"}});
  await wait(120);
  monitor.activity();
  await wait(120);
  assert.equal(failures.length, 0, "activity re-arms the silence clock");
  await wait(150);
  assert.deepEqual(failures.map(failure => [failure.code, failure.reason]), [["native_turn_unresponsive", "silence"]]);
});

it("the retry budget is fixed from the first notice and only model output clears it", async () => {
  const failures: NativeTurnStalledError[] = [];
  const monitor = new NativeTurnMonitor({silenceMs: 10_000, retryBudgetMs: 250}, failure => failures.push(failure));
  monitor.retrying();
  await wait(150);
  monitor.progress();
  monitor.retrying();
  for (let index = 0; index < 5; index++) {await wait(60); monitor.retrying();}
  assert.deepEqual(failures.map(failure => failure.code), ["native_retry_exhausted"]);
  monitor.close();
});

it("prompt delivery is reported only by adapters that track it", () => {
  const monitor = new NativeTurnMonitor(limits, () => assert.fail("closed monitors never expire"));
  assert.equal(monitor.promptDropped, false);
  monitor.trackPrompt();
  assert.equal(monitor.promptDropped, true);
  monitor.promptRecorded();
  monitor.trackPrompt();
  assert.equal(monitor.promptDropped, false);
  monitor.close();
});

function turnInput(events: HarnessAdapterEvent[]): HarnessAdapterTurnInput {
  const startPayload: HcpSessionStartPayload = {session_id: "session", workspace_id: "workspace", provider_instance_id: "fixture",
    driver_kind: "codex", cwd: tmpdir(), sandbox_mode: "workspace_write", approval_policy: "full_access", continue_session: false,
    model_selection: {model: "test-model"}, mcp_servers: []};
  return {payload: {session_id: "session", turn_id: "turn", input: "hello"}, startPayload, provider: provider(),
    session: {adapter_session_id: "session"}, emitEvent: event => events.push(event)};
}
function provider(executable?: string): ProviderInstanceConfig {
  return {id: "fixture", driver_kind: "codex", enabled: true, launch_args: [], env: {}, models: [], hidden_models: [],
    model_order: [], favorite_models: [], local_capabilities: [], ...(executable ? {executable_path: executable} : {})};
}
function terminal(events: HarnessAdapterEvent[]): HarnessAdapterEvent {
  for (const [index, event] of events.entries())
    hcpHarnessEventPayloadSchema.parse({...event, session_id: "session", sequence: index + 1, created_at: new Date().toISOString()});
  const terminals = events.filter(event => ["turn.completed", "turn.failed", "turn.cancelled"].includes(event.event_type));
  assert.equal(terminals.length, 1);
  return terminals[0]!;
}

it("a stalled turn ends once with a typed failure through the cancel cleanup path", async () => {
  const events: HarnessAdapterEvent[] = [];
  let cleaned = false;
  await new NativeTurns("fixture", limits).run(turnInput(events), (_input, signal) => new Promise((_resolve, reject) => {
    signal.addEventListener("abort", () => {cleaned = true; reject(new Error("aborted"));}, {once: true});
  }));
  const end = terminal(events);
  assert.equal(cleaned, true);
  assert.equal(end.event_type, "turn.failed");
  assert.deepEqual((end.data.error as {code: string}).code, "native_turn_unresponsive");
  assert.deepEqual(end.data.final_output, {exit_reason: "timeout"});
});

it("a stop before the native agent records the prompt reports the dropped prompt", async () => {
  for (const recorded of [false, true]) {
    const events: HarnessAdapterEvent[] = [];
    const turns = new NativeTurns("fixture", {silenceMs: 10_000, retryBudgetMs: 10_000});
    const running = turns.run(turnInput(events), (_input, signal, _emit, monitor) => {
      monitor.trackPrompt();
      if (recorded) monitor.promptRecorded();
      return new Promise((_resolve, reject) => signal.addEventListener("abort", () => reject(new Error("aborted")), {once: true}));
    });
    await wait(20);
    await turns.cancel("session", "turn");
    await running;
    const end = terminal(events);
    assert.equal(end.event_type, "turn.cancelled");
    assert.deepEqual(end.data.final_output, {exit_reason: "cancel_requested", ...(recorded ? {} : {prompt_dropped: true})});
  }
});

it("a completed turn can never claim a dropped prompt", () => {
  const event = {session_id: "session", sequence: 1, created_at: new Date().toISOString(), event_type: "turn.completed",
    turn_id: "turn", data: {status: "completed", final_output: {final_text: "done", prompt_dropped: true}}};
  assert.equal(hcpHarnessEventPayloadSchema.safeParse(event).success, false);
});

// A real stdio app-server fixture. MODE selects the turn's native behavior after turn/start.
const fixture = String.raw`#!/usr/bin/env node
const readline = require('node:readline');
const send = (x) => process.stdout.write(JSON.stringify(x)+'\n');
const notify = (method, params) => send({method, params});
const mode = process.env.MODE;
const params = {threadId:'native-thread', turnId:'native-turn'};
const finish = () => {
  notify('item/completed',{...params,item:{id:'answer',type:'agentMessage',phase:'final_answer',text:'done'}});
  notify('turn/completed',{threadId:'native-thread',turn:{id:'native-turn',status:'completed',error:null}});
};
readline.createInterface({input:process.stdin}).on('line', line => {
  const m = JSON.parse(line); if (m.id === undefined || !m.method) return;
  if (m.method==='initialize') send({id:m.id,result:{}});
  if (m.method==='config/read') send({id:m.id,result:{config:{}}});
  if (m.method==='mcpServerStatus/list') send({id:m.id,result:{data:[],nextCursor:null}});
  if (m.method==='thread/start' && process.env.RECORD) require('node:fs').writeFileSync(process.env.RECORD, JSON.stringify(m.params.config));
  if (m.method==='thread/start') send({id:m.id,result:{thread:{id:'native-thread'},sandbox:{type:'workspaceWrite',writableRoots:[],excludeTmpdirEnvVar:true,excludeSlashTmp:true},approvalPolicy:'never'}});
  if (m.method==='turn/start') {
    notify('turn/started',{threadId:'native-thread',turn:{id:'native-turn'}});
    send({id:m.id,result:{turn:{id:'native-turn'}}});
    if (mode !== 'unrecorded') notify('item/started',{...params,item:{id:'prompt',type:'userMessage',content:[]}});
    if (mode === 'long-command') {
      notify('item/started',{...params,item:{id:'build',type:'commandExecution',command:'make',cwd:process.cwd(),status:'inProgress'}});
      setTimeout(() => {notify('item/completed',{...params,item:{id:'build',type:'commandExecution',command:'make',cwd:process.cwd(),status:'completed',exitCode:0}}); finish();}, 2500);
    }
    if (mode === 'rejected-history') notify('turn/completed',{threadId:'native-thread',turn:{id:'native-turn',status:'failed',
      error:{message:JSON.stringify({error:{code:'invalid_encrypted_content',message:'The encrypted content could not be verified.'}}),codexErrorInfo:'badRequest',additionalDetails:null}}});
    if (mode === 'retry') setInterval(() => notify('error',{...params,willRetry:true,error:{message:'stream disconnected',codexErrorInfo:null,additionalDetails:null}}), 50);
  }
});
`;

/** Cancels once `cancelWhen` matches an emitted event, so the stop lands in a known native state. */
async function codexTurn(mode: string, cancelWhen?: (event: HarnessAdapterEvent) => boolean, record?: string): Promise<HarnessAdapterEvent> {
  const root = await mkdtemp(join(tmpdir(), "hcp-liveness-"));
  try {
    const executable = join(root, "codex.cjs");
    await writeFile(executable, fixture); await chmod(executable, 0o755);
    const selected = provider(executable); selected.env = {MODE: mode, ...(record ? {RECORD: record} : {})};
    const adapter = new CodexHarnessAdapter({turnLimits: {silenceMs: 1500, retryBudgetMs: 2000}});
    const events: HarnessAdapterEvent[] = [];
    const input = {...turnInput(events), provider: selected, startPayload: {...turnInput(events).startPayload, cwd: root}};
    let settled = false;
    const running = adapter.sendTurn(input).finally(() => {settled = true;});
    if (cancelWhen) {
      // A turn that ends first (e.g. on a loaded machine) must fail the assertion, not hang the test.
      while (!settled && !events.some(cancelWhen)) await wait(10);
      await adapter.cancelTurn({sessionId: "session", turnId: "turn"});
    }
    await running;
    await adapter.close();
    return terminal(events);
  } finally {await rm(root, {recursive: true, force: true});}
}

it("Codex: a running command longer than the silence limit is not a stall", async () => {
  const end = await codexTurn("long-command");
  assert.equal(end.event_type, "turn.completed", JSON.stringify(end.data));
});

it("Codex: a recorded prompt followed by silence fails as unresponsive without a dropped prompt", async () => {
  const end = await codexTurn("silent");
  assert.equal(end.event_type, "turn.failed");
  assert.equal((end.data.error as {code: string}).code, "native_turn_unresponsive");
  assert.deepEqual(end.data.final_output, {exit_reason: "timeout"});
});

it("Codex: endless provider retries exhaust the retry budget even though notices keep arriving", async () => {
  const end = await codexTurn("retry");
  assert.equal(end.event_type, "turn.failed");
  assert.equal((end.data.error as {code: string}).code, "native_retry_exhausted");
});

it("Codex: a stop before the userMessage item reports the dropped prompt; after it, it does not", async () => {
  const dropped = await codexTurn("unrecorded", event => event.event_type === "context.updated");
  assert.equal(dropped.event_type, "turn.cancelled");
  assert.equal((dropped.data.final_output as {prompt_dropped?: boolean}).prompt_dropped, true);
  const recorded = await codexTurn("silent", event => event.event_type === "item.started" && event.data.item_type === "userMessage");
  assert.equal(recorded.event_type, "turn.cancelled");
  assert.equal((recorded.data.final_output as {prompt_dropped?: boolean}).prompt_dropped, undefined);
});

// Claude's isolated turn with a fake SDK stream backed by a real child process, so a
// watchdog stop ends the stream the way stopping the CLI does.
function claudeQuery(script: "tool" | "silent" | "retry"): ClaudeQueryFactory {
  return ({options}) => {
    const child = options!.spawnClaudeCodeProcess!({command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"],
      cwd: options!.cwd!, env: process.env, signal: new AbortController().signal});
    const exited = new Promise<void>(resolve => child.once("exit", () => resolve()));
    const session_id = options!.resume ?? options!.sessionId;
    const stream = (async function* () {
      yield {type: "system", subtype: "init", session_id, cwd: options!.cwd, permissionMode: options!.permissionMode, mcp_servers: [], plugins: [],
        apiKeySource: "none", claude_code_version: "fixture", tools: [], model: options!.model!, slash_commands: [], output_style: "default", skills: [],
        uuid: "00000000-0000-0000-0000-000000000000"} as unknown as SDKMessage;
      if (script === "tool") {
        yield {type: "assistant", parent_tool_use_id: null, session_id, message: {model: "fixture", content: [{type: "tool_use", id: "bash", name: "Bash", input: {command: "make"}}],
          usage: {input_tokens: 1, output_tokens: 1}}} as unknown as SDKMessage;
        if (await Promise.race([wait(2500).then(() => false), exited.then(() => true)])) return;
        yield {type: "user", parent_tool_use_id: null, session_id, message: {role: "user", content: [{type: "tool_result", tool_use_id: "bash", content: "built"}]}} as unknown as SDKMessage;
        yield {type: "result", subtype: "success", is_error: false, result: "done", terminal_reason: "completed", stop_reason: "end_turn", session_id} as unknown as SDKMessage;
        return;
      }
      for (let attempt = 1; script === "retry"; attempt++) {
        yield {type: "system", subtype: "api_retry", attempt, max_retries: 100, retry_delay_ms: 100, error_status: 529, error: "overloaded",
          uuid: `00000000-0000-0000-0000-${String(attempt).padStart(12, "0")}`, session_id} as unknown as SDKMessage;
        if (await Promise.race([wait(100).then(() => false), exited.then(() => true)])) return;
      }
      await exited;
    })();
    // The runtime stops the CLI process it spawned; closing the stream alone never kills it.
    return Object.assign(stream, {close() {}}) as unknown as Query;
  };
}
async function claudeTurn(script: "tool" | "silent" | "retry"): Promise<HarnessAdapterEvent> {
  const adapter = new ClaudeHarnessAdapter({queryFactory: claudeQuery(script), turnLimits: {silenceMs: 1500, retryBudgetMs: 1000}});
  const events: HarnessAdapterEvent[] = [];
  const input = turnInput(events);
  await adapter.sendTurn({...input, provider: {...input.provider, driver_kind: "claude"},
    startPayload: {...input.startPayload, driver_kind: "claude", sandbox_mode: "danger_full_access"}});
  await adapter.close();
  return terminal(events);
}

it("Claude: a running tool longer than the silence limit is not a stall", async () => {
  const end = await claudeTurn("tool");
  assert.equal(end.event_type, "turn.completed", JSON.stringify(end.data));
});

it("Claude: an unanswered request fails as unresponsive and reports the unrecorded prompt", async () => {
  const end = await claudeTurn("silent");
  assert.equal(end.event_type, "turn.failed");
  assert.equal((end.data.error as {code: string}).code, "native_turn_unresponsive");
  assert.deepEqual(end.data.final_output, {exit_reason: "timeout", prompt_dropped: true});
});

it("Claude: retry notices cannot keep a turn alive past the retry budget", async () => {
  const end = await claudeTurn("retry");
  assert.equal((end.data.error as {code: string}).code, "native_retry_exhausted");
});

it("Codex: a rejected encrypted history fails as unusable history with its recovery contract", async () => {
  const end = await codexTurn("rejected-history");
  assert.equal(end.event_type, "turn.failed");
  assert.deepEqual(end.data.error, {code: "native_history_unusable", retryable: false,
    message: (end.data.error as {message: string}).message,
    details: {reason: "encrypted_content_rejected", native_reference: "native-thread", recovery: "fresh_native_conversation"}});
});

it("Claude: resuming a session Claude Code no longer stores fails as unusable history", async () => {
  const factory: ClaudeQueryFactory = ({options}) => Object.assign((async function* () {
    yield {type: "result", subtype: "error_during_execution", is_error: true, session_id: "replacement-id",
      errors: [`No conversation found with session ID: ${options!.resume}`]} as unknown as SDKMessage;
  })(), {close() {}}) as unknown as Query;
  const adapter = new ClaudeHarnessAdapter({queryFactory: factory});
  const events: HarnessAdapterEvent[] = [];
  const input = turnInput(events);
  await adapter.sendTurn({...input, provider: {...input.provider, driver_kind: "claude"},
    session: {adapter_session_id: "session", native_thread_id: "gone-session"},
    startPayload: {...input.startPayload, driver_kind: "claude", sandbox_mode: "danger_full_access"}});
  await adapter.close();
  const end = terminal(events);
  assert.equal((end.data.error as {code: string}).code, "native_history_unusable");
  assert.deepEqual((end.data.error as {details: unknown}).details,
    {reason: "session_missing", native_reference: "gone-session", recovery: "fresh_native_conversation"});
});

it("Codex threads let tool calls proceed while the reasoning summary is still streaming", async () => {
  const directory = await mkdtemp(join(tmpdir(), "hcp-thread-config-"));
  try {
    const record = join(directory, "config.json");
    assert.equal((await codexTurn("long-command", undefined, record)).event_type, "turn.completed");
    assert.equal(JSON.parse(await readFile(record, "utf8"))["features.concurrent_reasoning_summaries"], true);
  } finally {await rm(directory, {recursive: true, force: true});}
});

it("retry notices while a tool runs do not start the root's retry budget", async () => {
  const failures: NativeTurnStalledError[] = [];
  const monitor = new NativeTurnMonitor({silenceMs: 10_000, retryBudgetMs: 150}, failure => failures.push(failure));
  monitor.hold("item:build");
  monitor.retrying();
  await wait(250);
  assert.equal(failures.length, 0);
  monitor.close();
});
