import assert from "node:assert/strict";
import {chmod, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {it} from "node:test";
import type {Query, SDKMessage} from "@anthropic-ai/claude-agent-sdk";
import {harnessNativeConversationReplacementSchema, type HcpHarnessEventPayload, type HcpSessionStartPayload} from "@harness-control/protocol";
import {RunnerConfigSchema} from "../config/index.js";
import {JsonRunnerStateStore} from "../state/index.js";
import {ClaudeHarnessAdapter, CodexHarnessAdapter, type HarnessAdapterEvent} from "./adapters.js";
import {HarnessAdapterRegistry, HarnessSessionManager, type HarnessAdapter} from "./index.js";
import {NativeTurns, type OpenNativeReplacement} from "./adapters/providers/native-turn.js";
import {NativeHistoryUnusableError, historySeed, type OpenedNativeConversation, type ReplaceNativeHistory} from "./adapters/providers/native-history.js";
import type {ClaudeSessionHelper} from "./adapters/providers/claude-conversation.js";
import type {ClaudeQueryFactory} from "./adapters/providers/claude-runtime.js";

const replaced = (events: HcpHarnessEventPayload[]) => events.filter(event => event.event_type === "native.conversation.replaced")
  .map(event => ({...event, data: harnessNativeConversationReplacementSchema.parse(event.data)}));
const terminal = (events: HcpHarnessEventPayload[]) => {
  const event = events.find(candidate => ["turn.completed", "turn.failed"].includes(candidate.event_type))!;
  return {...event, data: event.data as {final_output: {final_text?: string}; error?: {code: string; details?: unknown}}};
};

// ---------------------------------------------------------------------------
// Codex, end to end through the runner: a real stdio app-server fixture whose
// first thread starts rejecting its encrypted history.
const codexFixture = String.raw`#!/usr/bin/env node
const fs = require('node:fs');
const readline = require('node:readline');
const send = (x) => process.stdout.write(JSON.stringify(x)+'\n');
const notify = (method, params) => send({method, params});
const dir = process.env.FIXTURE_DIR;
const started = {sandbox:{type:'workspaceWrite',writableRoots:[],excludeTmpdirEnvVar:true,excludeSlashTmp:true},approvalPolicy:'never'};
const retained = {id:'native-thread', turns:[
  {id:'t1',status:'completed',items:[{id:'q1',type:'userMessage',content:[{type:'text',text:'What is the plan?'}]},
    {id:'r1',type:'reasoning',summary:['encrypted']},{id:'a1',type:'agentMessage',text:'Ship on Friday.'}]},
  {id:'t2',status:'failed',items:[{id:'q2',type:'userMessage',content:[{type:'text',text:'Continue'}]}]}]};
readline.createInterface({input:process.stdin}).on('line', line => {
  const m = JSON.parse(line); if (m.id === undefined || !m.method) return;
  const reply = (result) => send({id:m.id,result});
  switch (m.method) {
    case 'initialize': return reply({});
    case 'config/read': return reply({config:{}});
    case 'mcpServerStatus/list': return reply({data:[],nextCursor:null});
    case 'thread/goal/get': return reply({goal:null});
    case 'thread/start': {
      const count = fs.existsSync(dir+'/starts') ? Number(fs.readFileSync(dir+'/starts','utf8')) : 0;
      fs.writeFileSync(dir+'/starts', String(count+1));
      return reply({thread:{id: count === 0 ? 'native-thread' : 'replacement-'+count}, ...started});
    }
    case 'thread/resume': return reply({thread:{id:m.params.threadId}, ...started});
    case 'thread/read':
      if (m.params.threadId === 'native-thread') return reply({thread:retained});
      return reply({thread:{id:m.params.threadId, cwd:process.cwd(), path:dir+'/rollout', turns:[]}});
    case 'thread/section/move': return reply({});
    case 'thread/inject_items':
      fs.writeFileSync(dir+'/injected', JSON.stringify(m.params));
      return reply({});
    case 'turn/start': {
      const threadId = m.params.threadId;
      const params = {threadId, turnId:'native-turn'};
      notify('turn/started',{threadId,turn:{id:'native-turn'}});
      reply({turn:{id:'native-turn'}});
      notify('item/started',{...params,item:{id:'prompt',type:'userMessage',content:[]}});
      const rejected = fs.existsSync(dir+'/reject-all') || fs.existsSync(dir+'/reject') && threadId === 'native-thread';
      if (rejected) return notify('turn/completed',{threadId,turn:{id:'native-turn',status:'failed',
        error:{message:JSON.stringify({error:{code:'invalid_encrypted_content',message:'The encrypted content could not be verified.'}}),codexErrorInfo:'badRequest',additionalDetails:null}}});
      notify('item/completed',{...params,item:{id:'answer',type:'agentMessage',phase:'final_answer',text:'done on '+threadId}});
      return notify('turn/completed',{threadId,turn:{id:'native-turn',status:'completed',error:null}});
    }
    default: send({id:m.id,error:{code:-32601,message:'unsupported '+m.method}});
  }
});
`;

async function codexRunner() {
  const root = await mkdtemp(join(tmpdir(), "hcp-history-recovery-"));
  const executable = join(root, "codex.cjs");
  await writeFile(executable, codexFixture); await chmod(executable, 0o755);
  const statePath = join(root, "state.json");
  const config = RunnerConfigSchema.parse({runner_id: "runner", control_plane_url: "ws://localhost:8787",
    workspaces: [{id: "workspace", path: root}],
    provider_instances: [{id: "codex", driver_kind: "codex", executable_path: executable, env: {FIXTURE_DIR: root}}]});
  const manager = () => new HarnessSessionManager(config, {stateStore: new JsonRunnerStateStore(statePath),
    adapterRegistry: new HarnessAdapterRegistry([new CodexHarnessAdapter({turnLimits: {silenceMs: 5_000, retryBudgetMs: 5_000}})])});
  const start: HcpSessionStartPayload = {session_id: "session", workspace_id: "workspace", provider_instance_id: "codex",
    driver_kind: "codex", cwd: root, sandbox_mode: "workspace_write", approval_policy: "full_access", continue_session: false,
    continuation_group_key: "conversation", model_selection: {model: "test-model"}, mcp_servers: []};
  return {root, manager, start, state: () => new JsonRunnerStateStore(statePath),
    cleanup: () => rm(root, {recursive: true, force: true})};
}

it("Codex: rejected encrypted history is replaced once, seeded from readable turns, and the turn completes", async () => {
  const f = await codexRunner();
  try {
    const runner = f.manager();
    await runner.startSession(f.start);
    assert.equal(terminal(await runner.sendTurn({session_id: "session", turn_id: "first", input: "What is the plan?"})).event_type, "turn.completed");
    assert.equal(f.state().getNativeConversation("conversation")?.native_thread_id, "native-thread");
    await writeFile(join(f.root, "reject"), "");
    const events = await runner.sendTurn({session_id: "session", turn_id: "second", input: "Continue"});
    await runner.stopSession("session", "done");
    const end = terminal(events);
    assert.equal(end.event_type, "turn.completed", JSON.stringify(end.data));
    assert.equal(end.data.final_output.final_text, "done on replacement-1");
    assert.deepEqual(replaced(events).map(event => event.data), [{reason: "encrypted_content_rejected",
      previous_native_reference: "native-thread", native_reference: "replacement-1",
      // The failed turn is not replayed; the encrypted reasoning cannot be carried over.
      seed: {fidelity: "partial", source: "native_history", message_count: 2, omitted_item_count: 1}}]);
    assert.ok(replaced(events)[0]!.sequence < end.sequence, "the replacement is journaled before the retried turn ends");
    const injected = JSON.parse(await readFile(join(f.root, "injected"), "utf8")) as {threadId: string; items: unknown[]};
    assert.deepEqual(injected, {threadId: "replacement-1", items: [
      {type: "message", role: "user", content: [{type: "input_text", text: "What is the plan?"}]},
      {type: "message", role: "assistant", content: [{type: "output_text", text: "Ship on Friday."}]}]});
    const binding = f.state().getNativeConversation("conversation")!;
    assert.equal(binding.native_thread_id, "replacement-1");
    assert.deepEqual(binding.history_replacement, {turn_id: "second", reason: "encrypted_content_rejected",
      source_native_thread_id: "native-thread", phase: "completed", replacement_native_thread_id: "replacement-1",
      seed: {fidelity: "partial", source: "native_history", message_count: 2, omitted_item_count: 1}});
    // The replacement is an ordinary retained binding for the next owner.
    const next = f.manager();
    await next.startSession({...f.start, session_id: "next", continue_session: true});
    assert.equal(terminal(await next.sendTurn({session_id: "next", turn_id: "third", input: "Thanks"})).event_type, "turn.completed");
    await next.stopSession("next", "done");
  } finally {await f.cleanup();}
});

it("Codex: a replacement that fails the same way is not replaced again in that turn, even after a restart", async () => {
  const f = await codexRunner();
  try {
    const runner = f.manager();
    await runner.startSession(f.start);
    await runner.sendTurn({session_id: "session", turn_id: "first", input: "What is the plan?"});
    await writeFile(join(f.root, "reject-all"), "");
    const events = await runner.sendTurn({session_id: "session", turn_id: "second", input: "Continue"});
    await runner.stopSession("session", "done");
    assert.equal(replaced(events).length, 1);
    const end = terminal(events);
    assert.equal(end.event_type, "turn.failed");
    assert.deepEqual(end.data.error?.details,
      {reason: "encrypted_content_rejected", native_reference: "replacement-1", recovery: "fresh_native_conversation"});
    assert.equal(await readFile(join(f.root, "starts"), "utf8"), "2", "exactly one replacement thread was created");
    // A redelivered turn after a restart keeps the durable one-per-cause bound.
    const restarted = f.manager();
    await restarted.startSession({...f.start, session_id: "again", continue_session: true});
    const retried = await restarted.sendTurn({session_id: "again", turn_id: "second", input: "Continue"});
    await restarted.stopSession("again", "done");
    assert.equal(replaced(retried).length, 0);
    assert.equal(terminal(retried).event_type, "turn.failed");
    assert.equal(f.state().getNativeConversation("conversation")?.native_thread_id, "replacement-1");
    // A new turn is a new cause budget: it replaces the unusable replacement.
    const later = f.manager();
    await later.startSession({...f.start, session_id: "later", continue_session: true});
    const fresh = await later.sendTurn({session_id: "later", turn_id: "third", input: "Continue"});
    await later.stopSession("later", "done");
    assert.deepEqual(replaced(fresh).map(event => [event.data.previous_native_reference, event.data.native_reference]), [["replacement-1", "replacement-2"]]);
  } finally {await f.cleanup();}
});

// ---------------------------------------------------------------------------
// Runner-owned receipts with a scripted adapter, so a crash can land between
// the durable intent and the rebind.

async function scriptedRunner() {
  const root = await mkdtemp(join(tmpdir(), "hcp-history-receipt-"));
  const statePath = join(root, "state.json");
  const config = RunnerConfigSchema.parse({runner_id: "runner", control_plane_url: "ws://localhost:8787",
    workspaces: [{id: "workspace", path: root}], provider_instances: [{id: "scripted", driver_kind: "example.native"}]});
  const broken = new Set<string>();
  const opened: string[] = [];
  let open: OpenNativeReplacement = async () => {
    const native_reference = `replacement-${opened.length + 1}`;
    opened.push(native_reference);
    return {native_reference, seed: {fidelity: "full", source: "native_history", message_count: 2, omitted_item_count: 0}};
  };
  const turns = new NativeTurns("codex");
  const adapter: HarnessAdapter = {
    driverKind: "example.native",
    async probe() {return {driver_kind: "example.native", installed: true, available: true, models: []};},
    async validateStart() {},
    async startSession(input) {return {adapter_session_id: input.payload.session_id,
      ...(input.nativeConversation ? {native_thread_id: input.nativeConversation.native_thread_id} : {})};},
    async sendTurn(input) {
      return turns.run(input, async request => {
        const thread = request.session.native_thread_id ?? "native-thread";
        request.persistNativeThread?.(thread);
        if (broken.has(thread)) throw new NativeHistoryUnusableError("encrypted_content_rejected", thread);
        return {final_text: `done on ${thread}`};
      }, (request, failure, signal) => open(request, failure, signal));
    },
    async cancelTurn() {return [];}, async stopSession() {return [];},
  };
  const manager = () => new HarnessSessionManager(config, {stateStore: new JsonRunnerStateStore(statePath), adapterRegistry: new HarnessAdapterRegistry([adapter])});
  const start: HcpSessionStartPayload = {session_id: "session", workspace_id: "workspace", provider_instance_id: "scripted",
    driver_kind: "example.native", cwd: root, sandbox_mode: "read_only", approval_policy: "full_access", continue_session: false,
    continuation_group_key: "conversation", model_selection: {model: "scripted"}, mcp_servers: []};
  return {broken, opened, start, manager, state: () => new JsonRunnerStateStore(statePath),
    setOpen: (next: OpenNativeReplacement) => {open = next;}, cleanup: () => rm(root, {recursive: true, force: true})};
}

it("a crash between the durable intent and the rebind recovers on the next turn without a silent rebind", async () => {
  const f = await scriptedRunner();
  try {
    const runner = f.manager();
    await runner.startSession(f.start);
    await runner.sendTurn({session_id: "session", turn_id: "first", input: "hello"});
    f.broken.add("native-thread");
    const real: OpenNativeReplacement = async () =>
      ({native_reference: "replacement-1", seed: {fidelity: "full", source: "native_history", message_count: 2, omitted_item_count: 0}});
    // The runner dies after the intent is durable and the native conversation may exist.
    f.setOpen(async () => {f.opened.push("orphan"); throw new Error("runner process died");});
    const crashed = await runner.sendTurn({session_id: "session", turn_id: "second", input: "continue"});
    assert.equal(terminal(crashed).event_type, "turn.failed");
    assert.equal(replaced(crashed).length, 0);
    const pending = f.state().getNativeConversation("conversation")!;
    assert.equal(pending.native_thread_id, "native-thread", "the binding never moves without a completed receipt");
    assert.deepEqual(pending.history_replacement, {turn_id: "second", reason: "encrypted_content_rejected",
      source_native_thread_id: "native-thread", phase: "pending"});
    // Generic saves cannot forge or erase the receipt.
    assert.throws(() => f.state().saveNativeConversation("conversation", {...pending, history_replacement: {...pending.history_replacement!,
      phase: "completed", replacement_native_thread_id: "forged", seed: {fidelity: "empty", source: "none", message_count: 0, omitted_item_count: 0}}}),
      /dedicated intent and completion path/);
    // A new runner process resumes; the same turn is redelivered and completes its replacement.
    f.setOpen(real);
    const restarted = f.manager();
    await restarted.startSession({...f.start, session_id: "resumed", continue_session: true});
    const events = await restarted.sendTurn({session_id: "resumed", turn_id: "second", input: "continue"});
    await restarted.stopSession("resumed", "done");
    assert.equal(terminal(events).event_type, "turn.completed");
    assert.deepEqual(replaced(events).map(event => [event.turn_id, event.data.previous_native_reference, event.data.native_reference]),
      [["second", "native-thread", "replacement-1"]]);
    const binding = f.state().getNativeConversation("conversation")!;
    assert.equal(binding.native_thread_id, "replacement-1");
    assert.equal(binding.history_replacement?.phase, "completed");
    assert.equal(binding.last_session_id, "resumed");
  } finally {await f.cleanup();}
});

it("a turn that already acted in the native conversation keeps its failure instead of repeating", async () => {
  const f = await scriptedRunner();
  try {
    const runner = f.manager();
    await runner.startSession(f.start);
    const turns = new NativeTurns("codex");
    const events: HarnessAdapterEvent[] = [];
    let opens = 0;
    const replace: ReplaceNativeHistory = async () => {opens++; throw new Error("must not replace");};
    await turns.run({payload: {session_id: "s", turn_id: "t", input: "x"}, startPayload: f.start, session: {adapter_session_id: "s", native_thread_id: "old"},
      provider: {id: "scripted", driver_kind: "example.native", enabled: true, launch_args: [], env: {}, models: [], hidden_models: [], model_order: [],
        favorite_models: [], local_capabilities: []}, replaceNativeHistory: replace, emitEvent: event => events.push(event)},
    async (_input, _signal, emit) => {
      emit({event_type: "command.started", turn_id: "t", data: {command_id: "c", command: "make"}});
      throw new NativeHistoryUnusableError("encrypted_content_rejected", "old");
    }, async () => {throw new Error("must not open");});
    assert.equal(opens, 0);
    assert.equal((events.at(-1)!.data.error as {code: string}).code, "native_history_unusable");
    await runner.stopSession("session", "done");
  } finally {await f.cleanup();}
});

// ---------------------------------------------------------------------------
// Claude (turn-lifetime profile): a missing session is replaced by a fresh session id.

function claudeFactory(record: {options: Record<string, unknown>; prompt?: string}[]): ClaudeQueryFactory {
  return ({prompt, options}) => {
    const call: {options: Record<string, unknown>; prompt?: string} = {options: {...options}};
    record.push(call);
    const resume = options!.resume;
    const stream = (async function* () {
      if (resume) {
        yield {type: "result", subtype: "error_during_execution", is_error: true, session_id: "other",
          errors: [`No conversation found with session ID: ${resume}`]} as unknown as SDKMessage;
        return;
      }
      for await (const message of prompt as AsyncIterable<{message: {content: unknown}}>) {
        call.prompt = typeof message.message.content === "string" ? message.message.content : JSON.stringify(message.message.content);
        break;
      }
      const session_id = options!.sessionId;
      yield {type: "system", subtype: "init", session_id, cwd: options!.cwd, permissionMode: options!.permissionMode, mcp_servers: [], plugins: [],
        apiKeySource: "none", claude_code_version: "fixture", tools: [], model: options!.model!, slash_commands: [], output_style: "default", skills: [],
        uuid: "00000000-0000-0000-0000-000000000000"} as unknown as SDKMessage;
      yield {type: "assistant", parent_tool_use_id: null, session_id, message: {model: "fixture", content: [{type: "text", text: "recovered"}],
        usage: {input_tokens: 1, output_tokens: 1}}} as unknown as SDKMessage;
      yield {type: "result", subtype: "success", is_error: false, result: "recovered", terminal_reason: "completed", stop_reason: "end_turn", session_id,
        usage: {input_tokens: 1, output_tokens: 1}} as unknown as SDKMessage;
    })();
    return Object.assign(stream, {close() {}}) as unknown as Query;
  };
}

async function claudeRecovery(helper: ClaudeSessionHelper) {
  const cwd = await mkdtemp(join(tmpdir(), "hcp-claude-recovery-"));
  const calls: {options: Record<string, unknown>; prompt?: string}[] = [];
  const adapter = new ClaudeHarnessAdapter({queryFactory: claudeFactory(calls), sessionHelper: helper});
  const events: HarnessAdapterEvent[] = [];
  const replacements: OpenedNativeConversation[] = [];
  const session = {adapter_session_id: "session", native_thread_id: "gone-session"};
  try {
    await adapter.sendTurn({payload: {session_id: "session", turn_id: "turn", input: "Where were we?"}, session,
      startPayload: {session_id: "session", workspace_id: "workspace", provider_instance_id: "claude", driver_kind: "claude", cwd,
        sandbox_mode: "danger_full_access", approval_policy: "full_access", continue_session: true, continuation_group_key: "conversation",
        model_selection: {model: "claude-test"}, mcp_servers: []},
      provider: {id: "claude", driver_kind: "claude", enabled: true, launch_args: [], env: {}, models: [], hidden_models: [], model_order: [],
        favorite_models: [], local_capabilities: []},
      persistNativeThread: () => {},
      replaceNativeHistory: async (failure, open) => {
        assert.deepEqual(failure.details, {reason: "session_missing", native_reference: "gone-session", recovery: "fresh_native_conversation"});
        const opened = await open(); replacements.push(opened); return {outcome: "replaced", opened};
      },
      emitEvent: event => events.push(event)});
    await adapter.close();
    return {calls, events, replacements, session};
  } finally {await rm(cwd, {recursive: true, force: true});}
}

it("Claude: a missing session with nothing retained recovers with an explicitly empty seed", async () => {
  const {calls, events, replacements, session} = await claudeRecovery(async (_provider, _cwd, request) => {
    assert.deepEqual(request, {kind: "read", sessionId: "gone-session", allowMissing: true});
    return {missing: true};
  });
  assert.equal(events.at(-1)!.event_type, "turn.completed", JSON.stringify(events.at(-1)!.data));
  assert.equal(replacements.length, 1);
  assert.deepEqual(replacements[0]!.seed, {fidelity: "empty", source: "none", message_count: 0, omitted_item_count: 0});
  assert.equal(replacements[0]!.native_fresh, true);
  assert.equal(calls.length, 2);
  assert.equal(calls[1]!.options.resume, undefined);
  assert.equal(calls[1]!.options.sessionId, replacements[0]!.native_reference);
  assert.equal(calls[1]!.prompt, "Where were we?");
  assert.equal(session.native_thread_id, replacements[0]!.native_reference);
});

it("Claude: a missing session whose transcript is still readable carries it with the retried prompt", async () => {
  const {calls, events, replacements} = await claudeRecovery(async (_provider, cwd) => ({info: {sessionId: "gone-session", cwd},
    revision: "a".repeat(64), messages: [
      {type: "user", uuid: "u1", session_id: "gone-session", message: {role: "user", content: "Name the release."}},
      {type: "assistant", uuid: "a1", session_id: "gone-session", message: {role: "assistant", content: [
        {type: "thinking", thinking: "private"}, {type: "text", text: "Aurora."}]}}]}));
  assert.equal(events.at(-1)!.event_type, "turn.completed");
  assert.deepEqual(replacements[0]!.seed, {fidelity: "partial", source: "native_history", message_count: 2, omitted_item_count: 1});
  assert.equal(calls[1]!.prompt, `Conversation context recovered by HCP from the previous native conversation:\n${JSON.stringify([
    {role: "user", content: "Name the release."}, {role: "assistant", content: "Aurora."}])}\n\nCurrent user request:\nWhere were we?`);
});

it("history seeds keep the most recent messages within their bound and count what they leave out", () => {
  const text = (index: number) => `${index}`.padEnd(30 * 1024, "x");
  const turns = Array.from({length: 10}, (_, index) => ({id: `t${index}`, status: "completed",
    items: [{id: `m${index}`, type: "agentMessage", text: text(index)}]}));
  // A message above the canonical 32 KiB inline limit is not replayable and is counted as omitted.
  turns.push({id: "huge", status: "completed", items: [{id: "huge", type: "agentMessage", text: "y".repeat(40 * 1024)}]});
  const {messages, seed} = historySeed(turns, "codex");
  assert.deepEqual(messages.map(message => message.content[0]), ["2", "3", "4", "5", "6", "7", "8", "9"]);
  assert.deepEqual(seed, {fidelity: "partial", source: "native_history", message_count: 8, omitted_item_count: 3});
  assert.deepEqual(historySeed([], "codex").seed, {fidelity: "empty", source: "native_history", message_count: 0, omitted_item_count: 0});
});
