import assert from "node:assert/strict";
import {test} from "node:test";
import {link, mkdir, mkdtemp, readFile, rm, symlink, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {hcpHarnessEventPayloadSchema, type HcpHarnessEventPayload, type HcpSessionStartPayload, type ProviderAuthentication,
  type ProviderAuthenticationBinding} from "@harness-control/protocol";
import {HarnessAdapterRegistry, MockHarnessAdapter, type HarnessAdapter} from "./adapters.js";
import type {ProviderSubjectObservation} from "./adapters/types.js";
import {ProviderAuthenticationAuthority} from "./provider-authentication.js";
import {HarnessSessionManager, isCommandNotApplied} from "./index.js";
import {RunnerConfigSchema, type RunnerConfig} from "../config/index.js";
import {JsonRunnerStateStore, MemoryRunnerStateStore, type RunnerStateStore} from "../state/index.js";

/** An app-server that, like Codex, reads its login once at startup. `login.json` stands in for the stored login. */
const codexFixture = String.raw`#!/usr/bin/env node
import {createInterface} from "node:readline";
import {appendFileSync, readFileSync} from "node:fs";
if (process.argv.includes("--version")) {process.stdout.write("codex-cli 0.179.0\n"); process.exit(0);}
const record = value => appendFileSync(process.env.RECORD, JSON.stringify(value) + "\n");
const send = value => process.stdout.write(JSON.stringify(value) + "\n");
let login = JSON.parse(readFileSync(process.env.CODEX_HOME + "/login.json", "utf8"));
let turnId, thread;
createInterface({input: process.stdin}).on("line", line => {
  const request = JSON.parse(line);
  record({home: process.env.CODEX_HOME, method: request.method, params: request.params});
  if (request.id === undefined) return;
  const reply = result => send({id: request.id, result});
  switch (request.method) {
    case "initialize": return reply({});
    case "getAuthStatus": return login.hang ? undefined : reply({authMethod: login.authMethod === undefined ? "chatgpt" : login.authMethod, authToken: null, requiresOpenaiAuth: true});
    case "account/read": return reply({account: {type: "chatgpt", email: "secret@example.com", planType: "plus", workspaceName: "Private name"}, requiresOpenaiAuth: true,
      ...(login.old ? {} : {userId: login.user, workspaceRouting: login.offline ? null : {chatgptAccountId: login.workspace, backendOrigin: "x", accountRoutingOverride: "NO_CONSTRAINT"}})});
    case "accountSession/list":
      if (login.noSessions) return send({id: request.id, error: {code: -32600, message: "Invalid request: unknown variant"}});
      return reply({supportsChatgptAccountSwitching: true, activeSessionId: "s", sessions: [{sessionId: "s", userId: login.user, selectedWorkspaceAccountId: login.workspace,
        workspaces: [{accountId: login.workspace, kind: request.params.refreshWorkspaceMetadata || !login.staleKind ? login.kind ?? "personal" : null}]}]});
    case "thread/goal/get": return reply({goal: null});
    case "thread/loaded/list": return reply({data: []});
    case "thread/unsubscribe": reply({status: "unsubscribed"}); return send({method: "thread/closed", params: {threadId: "thread"}});
    case "thread/read": return reply({thread: {id: "thread", cwd: process.cwd(), path: process.cwd() + "/session", turns: []}});
    case "config/read": return reply({config: {}});
    case "mcpServerStatus/list": return reply({data: [], nextCursor: null});
    case "thread/start": case "thread/resume": thread = request.params; return reply({thread: {id: "thread"}, modelProvider: login.modelProvider ?? "openai", approvalPolicy: request.params.approvalPolicy, approvalsReviewer: request.params.approvalsReviewer,
      sandbox: {type: "workspaceWrite", writableRoots: [], excludeTmpdirEnvVar: true, excludeSlashTmp: true}});
    case "thread/settings/update": {
      const {threadId, model, summary, collaborationMode} = request.params;
      send({method: "thread/settings/updated", params: {threadId, threadSettings: {model, summary, effort: collaborationMode.settings.reasoning_effort, collaborationMode,
        cwd: thread.cwd, approvalPolicy: thread.approvalPolicy, approvalsReviewer: thread.approvalsReviewer, sandboxPolicy: {type: "workspaceWrite", writableRoots: [], excludeTmpdirEnvVar: true, excludeSlashTmp: true}}}});
      return reply({});
    }
    case "turn/start": {
      const text = request.params.input[0].text;
      turnId = "native-" + text;
      send({method: "turn/started", params: {threadId: "thread", turn: {id: turnId}}});
      reply({turn: {id: turnId}});
      if (text === "wait") return;
      if (text === "reloaded") {login = {...login, user: "someone-else"}; send({method: "account/updated", params: {authMode: "chatgpt", planType: null, reason: null}}); return;}
      send({method: "item/completed", params: {threadId: "thread", turnId, item: {id: "answer", type: "agentMessage", phase: "final_answer", text: "done"}}});
      send({method: "turn/completed", params: {threadId: "thread", turn: {id: turnId, status: "completed", error: null}}});
      return;
    }
    case "turn/interrupt": reply({}); return send({method: "turn/completed", params: {threadId: "thread", turn: {id: turnId, status: "interrupted", error: null}}});
    default: return reply({});
  }
});
`;

const person = {user: "user-a", workspace: "workspace-a"};
const other = {user: "user-b", workspace: "workspace-b"};

async function codex(env: Record<string, string> = {}) {
  const cwd = await mkdtemp(join(tmpdir(), "hcp-provider-authentication-"));
  const executable = join(cwd, "codex.mjs"), record = join(cwd, "record.jsonl"), state = join(cwd, "state.json");
  await writeFile(executable, codexFixture, {mode: 0o700});
  await writeFile(record, "");
  const signIn = (login: Record<string, unknown>, home = "one") => writeFile(join(cwd, home, "login.json"), JSON.stringify(login));
  for (const home of ["one", "two"]) {await mkdir(join(cwd, home)); await signIn(home === "one" ? person : other, home);}
  const provider = (id: string, home: string) => ({id, driver_kind: "codex", executable_path: executable, home: join(cwd, home), env: {RECORD: record, ...env}});
  const config = RunnerConfigSchema.parse({runner_id: "runner", control_plane_url: "ws://localhost:8787", workspaces: [{id: "workspace", path: cwd}],
    provider_instances: [provider("one", "one"), provider("two", "two")]});
  const managers: HarnessSessionManager[] = [];
  const manager = (using: RunnerConfig = config) => {
    const created = new HarnessSessionManager(using, {stateStore: new JsonRunnerStateStore(state)});
    managers.push(created);
    return created;
  };
  const observe = async (owner: HarnessSessionManager, id = "one") => {
    await owner.observeProviderAuthentications();
    return owner.latestProviderAuthentication(id)!;
  };
  const bind = async (owner: HarnessSessionManager, id = "one") => {
    const observed = await observe(owner, id);
    assert.equal(observed.status, "observed", JSON.stringify(observed));
    return (observed as Extract<ProviderAuthentication, {status: "observed"}>).binding;
  };
  const start = (session_id: string, required_authentication?: ProviderAuthenticationBinding, extra: Partial<HcpSessionStartPayload> = {}): HcpSessionStartPayload => ({
    session_id, workspace_id: "workspace", provider_instance_id: required_authentication?.provider_instance_id ?? "one", driver_kind: "codex", cwd,
    sandbox_mode: "workspace_write", approval_policy: "ask", continue_session: false, model_selection: {model: "model"}, mcp_servers: [],
    ...(required_authentication ? {required_authentication} : {}), ...extra});
  const requests = async () => (await readFile(record, "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line) as {home: string; method: string; params: unknown});
  const prompts = async () => (await requests()).filter(request => request.method === "turn/start").length;
  return {cwd, config, provider, signIn, manager, observe, bind, start, requests, prompts, state,
    cleanup: async () => {for (const owner of managers) await owner.close(); await rm(cwd, {recursive: true, force: true});}};
}

async function until<T>(read: () => T | undefined): Promise<T> {
  for (const deadline = Date.now() + 15_000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 20))) {
    const value = read();
    if (value !== undefined) return value;
  }
  throw new Error("The expected observation did not arrive.");
}

function collect(manager: HarnessSessionManager): HcpHarnessEventPayload[] {
  const events: HcpHarnessEventPayload[] = [];
  manager.subscribeEvents(event => {hcpHarnessEventPayloadSchema.parse(event); events.push(event);});
  return events;
}
const errorCode = (event: HcpHarnessEventPayload | undefined) => (event?.data as {error?: {code: string}} | undefined)?.error?.code;

test("a personal ChatGPT login yields an opaque binding without identity, a token request or a prompt", async () => {
  const f = await codex();
  try {
    const manager = f.manager(), one = await f.bind(manager), two = await f.bind(manager, "two");
    assert.equal(one.method, "subscription");
    assert.notEqual(one.verified_subject_ref, two.verified_subject_ref);
    assert.notEqual(one.identity_scope, two.identity_scope);
    const published = JSON.stringify(await f.observe(manager));
    for (const identity of ["user-a", "workspace-a", "secret@example.com", "Private name", f.cwd]) assert.equal(published.includes(identity), false, identity);
    assert.equal((await f.bind(manager)).binding_generation, one.binding_generation, "repeated proof keeps the generation");
    const requests = await f.requests();
    assert.equal(requests.some(request => /thread|turn/.test(request.method)), false);
    assert.ok(requests.filter(request => request.method === "getAuthStatus").every(request => (request.params as {includeToken: boolean}).includeToken === false));
  } finally {await f.cleanup();}
});

test("each login that cannot be proved reports its own reason", async () => {
  const f = await codex();
  try {
    const manager = f.manager();
    for (const [login, reason] of [
      [{...person, authMethod: null}, "unauthenticated"],
      [{...person, authMethod: "apikey"}, "unsupported"],
      [{...person, authMethod: "chatgptAuthTokens"}, "unsupported"],
      [{...person, old: true}, "unsupported"],
      [{...person, noSessions: true}, "unsupported"],
      [{...person, kind: "workspace"}, "isolation_unproved"],
      [{...person, offline: true}, "probe_failed"],
    ] as const) {
      await f.signIn(login);
      const observed = await f.observe(manager);
      assert.equal(observed.status === "unverified" && observed.reason, reason, JSON.stringify(login));
    }
    await f.signIn({...person, staleKind: true});
    await f.bind(manager);
  } finally {await f.cleanup();}
});

test("an ambient credential that overrides the profile is a conflict", async () => {
  const f = await codex({CODEX_ACCESS_TOKEN: "ambient"});
  try {
    const observed = await f.observe(f.manager());
    assert.equal(observed.status === "unverified" && observed.reason, "conflicting_credentials");
    assert.equal(JSON.stringify(observed).includes("ambient"), false);
    assert.deepEqual(await f.requests(), []);
  } finally {await f.cleanup();}
});

test("profiles that share a login store through an alias or a linked file are not isolated", async () => {
  const f = await codex();
  try {
    await symlink(join(f.cwd, "one"), join(f.cwd, "alias"));
    const aliased = f.manager({...f.config, provider_instances: RunnerConfigSchema.parse({...f.config,
      provider_instances: [f.provider("one", "one"), f.provider("two", "alias")]}).provider_instances});
    const shared = await f.observe(aliased);
    assert.equal(shared.status === "unverified" && shared.reason, "isolation_unproved");
    await writeFile(join(f.cwd, "one", "auth.json"), "{}");
    await link(join(f.cwd, "one", "auth.json"), join(f.cwd, "two", "auth.json"));
    const linked = await f.observe(f.manager());
    assert.equal(linked.status === "unverified" && linked.reason, "isolation_unproved");
  } finally {await f.cleanup();}
});

test("a protected session runs, and is refused before it starts once the login changes or ends", async () => {
  const f = await codex();
  try {
    const manager = f.manager(), binding = await f.bind(manager);
    const started = await manager.startSession(f.start("first", binding));
    assert.deepEqual((started.find(event => event.event_type === "session.configured")!.data as {provider_authentication: unknown}).provider_authentication, binding);
    const events = await manager.sendTurn({session_id: "first", turn_id: "turn", input: "hello"});
    assert.equal(events.at(-1)?.event_type, "turn.completed");
    assert.equal(await f.prompts(), 1);

    await f.signIn(other);
    const refused = await manager.startSession(f.start("second", binding)).catch((error: unknown) => error);
    assert.equal((refused as {code: string}).code, "provider_authentication_binding_changed");
    assert.equal(isCommandNotApplied(refused), true);
    await f.signIn({...person, authMethod: null});
    await assert.rejects(manager.startSession(f.start("third", binding)), {code: "provider_authentication_unverified"});
    await f.signIn({...person, authMethod: "apikey"});
    await assert.rejects(manager.startSession(f.start("fourth", binding)), {code: "provider_authentication_unsupported"});
    await f.signIn(person);
    await assert.rejects(manager.startSession(f.start("fifth", binding)), {code: "provider_authentication_binding_changed"}, "an ended generation never returns");
    assert.equal(await f.prompts(), 1);
  } finally {await f.cleanup();}
});

test("a login change refuses the next turn without a prompt, ends that session and leaves other profiles running", async () => {
  const f = await codex();
  try {
    const manager = f.manager(), one = await f.bind(manager), two = await f.bind(manager, "two"), events = collect(manager);
    await manager.startSession(f.start("changed", one));
    await manager.startSession(f.start("unrelated", two));
    await f.signIn(other);
    await manager.sendTurn({session_id: "changed", turn_id: "turn", input: "hello"}, () => {});
    const turn = events.filter(event => event.session_id === "changed" && event.turn_id === "turn");
    assert.deepEqual(turn.map(event => [event.event_type, errorCode(event)]), [["turn.failed", "provider_authentication_binding_changed"]]);
    assert.throws(() => manager.sendTurn({session_id: "changed", turn_id: "again", input: "hello"}), {code: "provider_authentication_binding_changed"});
    await until(() => events.find(event => event.session_id === "changed" && event.event_type === "session.exited"));
    assert.equal(events.some(event => event.session_id === "changed" && event.event_type === "turn.started"), false);
    assert.equal(await f.prompts(), 0);
    assert.equal((await manager.sendTurn({session_id: "unrelated", turn_id: "turn", input: "hello"})).at(-1)?.event_type, "turn.completed");
  } finally {await f.cleanup();}
});

test("a change seen during a running turn cancels it once and reports why", async () => {
  const f = await codex();
  try {
    const manager = f.manager(), binding = await f.bind(manager), events = collect(manager);
    await manager.startSession(f.start("running", binding));
    const turn = manager.sendTurn({session_id: "running", turn_id: "turn", input: "wait"}, () => {});
    await until(() => events.find(event => event.event_type === "native.execution.admitted"));
    await f.signIn(other);
    await f.observe(manager);
    await turn;
    await until(() => events.find(event => event.event_type === "session.exited"));
    const terminal = events.filter(event => ["turn.cancelled", "turn.failed", "turn.completed"].includes(event.event_type));
    assert.deepEqual(terminal.map(event => [event.event_type, (event.data as {final_output: {exit_reason: string}}).final_output.exit_reason]),
      [["turn.cancelled", "provider_authentication_binding_changed"]]);
    assert.equal(await f.prompts(), 1);
  } finally {await f.cleanup();}
});

test("a running Codex process that reloads another login is ended", async () => {
  const f = await codex();
  try {
    const manager = f.manager(), binding = await f.bind(manager), events = collect(manager);
    await manager.startSession(f.start("reloading", binding));
    await manager.sendTurn({session_id: "reloading", turn_id: "turn", input: "reloaded"}, () => {});
    assert.equal(errorCode(events.find(event => event.event_type === "turn.failed")), "provider_authentication_binding_changed");
    assert.ok(events.some(event => event.event_type === "turn.started"));
  } finally {await f.cleanup();}
});

test("a persistent Codex process is proved at start and before every turn, and ends with its login", async () => {
  const f = await codex();
  try {
    const manager = f.manager(), binding = await f.bind(manager), events = collect(manager);
    await manager.startSession(f.start("persistent", binding, {execution_profile: "interactive", continuation_group_key: "persistent"}));
    // Two reads per proof: one by the fresh probe, one by the process that runs the model.
    const reads = async () => (await f.requests()).filter(request => request.method === "account/read").length;
    for (const turn_id of ["first", "second"]) {
      const before = await reads();
      await manager.sendTurn({session_id: "persistent", turn_id, input: "hello"}, () => {});
      const ended = events.find(event => event.turn_id === turn_id && ["turn.completed", "turn.failed"].includes(event.event_type));
      assert.equal(ended?.event_type, "turn.completed", JSON.stringify(ended));
      assert.equal(await reads() - before, 2);
    }
    // The running process still holds the first login; only the fresh probe can see that the profile changed.
    await f.signIn(other);
    await manager.sendTurn({session_id: "persistent", turn_id: "third", input: "hello"}, () => {});
    assert.equal(errorCode(events.find(event => event.turn_id === "third")), "provider_authentication_binding_changed");
    await until(() => events.find(event => event.event_type === "session.exited"));
    assert.equal(await f.prompts(), 2);
  } finally {await f.cleanup();}
});

test("a conversation served by another model provider is refused before its prompt", async () => {
  const f = await codex();
  try {
    await f.signIn({...person, modelProvider: "custom"});
    const manager = f.manager(), binding = await f.bind(manager), events = collect(manager);
    await manager.startSession(f.start("custom", binding));
    await manager.sendTurn({session_id: "custom", turn_id: "turn", input: "hello"}, () => {});
    assert.equal(errorCode(events.find(event => event.event_type === "turn.failed")), "provider_authentication_unverified");
    assert.equal(await f.prompts(), 0);
  } finally {await f.cleanup();}
});

test("a stop during the proof ends the turn once, without a prompt", async () => {
  const f = await codex();
  try {
    const manager = f.manager(), binding = await f.bind(manager), events = collect(manager);
    await manager.startSession(f.start("stopped", binding));
    const turn = manager.sendTurn({session_id: "stopped", turn_id: "turn", input: "hello"}, () => {});
    await manager.stopSession("stopped", "done");
    await turn;
    assert.deepEqual(events.filter(event => event.turn_id === "turn").map(event => event.event_type), ["turn.cancelled"]);
    assert.equal(events.at(-1)?.event_type, "session.exited");
    assert.equal(await f.prompts(), 0);
  } finally {await f.cleanup();}
});

test("a retained conversation keeps its login across a runner restart and cannot change or gain one", async () => {
  const f = await codex();
  try {
    const first = f.manager(), binding = await f.bind(first), group = {continuation_group_key: "conversation"}, resume = {...group, continue_session: true};
    await first.startSession(f.start("original", binding, group));
    await first.sendTurn({session_id: "original", turn_id: "turn", input: "hello"});
    await first.startSession(f.start("plain", undefined, {continuation_group_key: "unprotected"}));
    await first.sendTurn({session_id: "plain", turn_id: "turn", input: "hello"});
    await first.close();

    const second = f.manager();
    await assert.rejects(second.startSession(f.start("dropped", undefined, resume)), {code: "provider_authentication_binding_changed"});
    await assert.rejects(second.startSession(f.start("gained", binding, {continuation_group_key: "unprotected", continue_session: true})), {code: "provider_authentication_binding_changed"});
    assert.deepEqual(await f.bind(second), binding, "fresh matching proof continues the generation");
    await second.startSession(f.start("resumed", binding, resume));
    assert.equal((await second.sendTurn({session_id: "resumed", turn_id: "turn", input: "hello"})).at(-1)?.event_type, "turn.completed");
    await second.stopSession("resumed", "done");

    await f.signIn(other);
    const requestsBefore = (await f.requests()).filter(request => request.method === "thread/read").length;
    await assert.rejects(second.conversationOperation("read", {session_id: "resumed", operation: {kind: "read"}}), {code: "provider_authentication_binding_changed"});
    assert.equal((await f.requests()).filter(request => request.method === "thread/read").length, requestsBefore);
    assert.equal((await second.conversationOperation("retire", {session_id: "resumed", operation: {kind: "retire"}})).operation, "retire");
  } finally {await f.cleanup();}
});

test("unprotected sessions make no identity request and keep working after a login change", async () => {
  const f = await codex();
  try {
    const manager = f.manager();
    await manager.startSession(f.start("plain"));
    await f.signIn(other);
    assert.equal((await manager.sendTurn({session_id: "plain", turn_id: "turn", input: "hello"})).at(-1)?.event_type, "turn.completed");
    assert.equal((await f.requests()).some(request => /account|getAuthStatus/.test(request.method)), false);
    await manager.close();
    assert.equal((await readFile(f.state, "utf8")).includes("provider"+"Authentications"), false, "earlier runners can still read the state");
  } finally {await f.cleanup();}
});

test("drivers without an identity readback refuse protected work and stay usable without it", async () => {
  const config = RunnerConfigSchema.parse({runner_id: "runner", control_plane_url: "ws://localhost:8787", workspaces: [{id: "workspace", path: tmpdir()}],
    provider_instances: ["claude", "antigravity", "opencode", "acp", "mock"].map(id => ({id, driver_kind: id}))});
  const manager = new HarnessSessionManager(config);
  try {
    await manager.observeProviderAuthentications();
    for (const {id} of config.provider_instances) {
      const observed = manager.latestProviderAuthentication(id);
      assert.equal(observed?.status === "unverified" && observed.reason, "unsupported", id);
    }
    const start: HcpSessionStartPayload = {session_id: "session", workspace_id: "workspace", provider_instance_id: "mock", driver_kind: "mock", cwd: tmpdir(),
      sandbox_mode: "read_only", approval_policy: "ask", continue_session: false, model_selection: {model: "mock"}, mcp_servers: []};
    await assert.rejects(manager.startSession({...start, required_authentication: {provider_instance_id: "mock", method: "subscription",
      verified_subject_ref: "a".repeat(64), identity_scope: "b".repeat(64), binding_generation: "2f1b9d5e-7c1a-4e0f-9b7d-0b8f3f6d2a11"}}),
      {code: "provider_authentication_unsupported"});
    await manager.startSession(start);
  } finally {await manager.close();}
});

const subject = (name: string): ProviderSubjectObservation => ({status: "observed", subject: {method: "subscription",
  verified_subject_ref: name.repeat(64), identity_scope: name.repeat(64)}});

function authority(observe: () => Promise<ProviderSubjectObservation>, stateStore: RunnerStateStore = new MemoryRunnerStateStore(), ids = ["one"], timeoutMs = 5_000) {
  const adapter: HarnessAdapter = Object.assign(new MockHarnessAdapter(), {observeAuthentication: observe});
  const config = RunnerConfigSchema.parse({runner_id: "runner", control_plane_url: "ws://localhost:8787", workspaces: [],
    provider_instances: ids.map(id => ({id, driver_kind: "mock"}))});
  const changed: string[] = [];
  return {changed, config, owner: new ProviderAuthenticationAuthority({config, adapters: new HarnessAdapterRegistry([adapter]), stateStore, timeoutMs,
    configurationHash: provider => (provider.home ? "b" : "a").repeat(64), onChanged: id => {changed.push(id);}})};
}
const generation = (value: ProviderAuthentication) => value.status === "observed" ? value.binding.binding_generation : undefined;

test("an unanswered probe refuses work now but keeps the generation; a definite sign-out ends it", async () => {
  let next: ProviderSubjectObservation = subject("a");
  const {owner, changed} = authority(async () => next);
  const first = await owner.observe("one");
  assert.equal(first.status, "observed");
  const {binding} = first as Extract<ProviderAuthentication, {status: "observed"}>;
  next = {status: "unverified", reason: "probe_failed", message: "No answer."};
  await assert.rejects(owner.require(binding), {code: "provider_authentication_unverified"});
  assert.deepEqual(changed, []);
  next = subject("a");
  await owner.require(binding);
  next = {status: "unverified", reason: "unauthenticated", message: "Signed out."};
  await owner.observe("one");
  assert.deepEqual(changed, ["one"]);
  assert.equal(owner.isCurrent(binding), false);
  next = subject("a");
  assert.notEqual(generation(await owner.observe("one")), binding.binding_generation);
});

test("a caller never receives a probe that began before it asked, and probes do not overlap", async () => {
  const answers: ((value: ProviderSubjectObservation) => void)[] = [];
  const {owner} = authority(() => new Promise(resolve => {answers.push(resolve);}));
  const early = owner.observe("one"), late = owner.observe("one"), alsoLate = owner.observe("one");
  assert.equal(answers.length, 1);
  answers[0]!(subject("a"));
  const old = await early;
  while (answers.length < 2) await new Promise(resolve => setImmediate(resolve));
  answers[1]!(subject("b"));
  const current = await late;
  assert.notEqual(generation(old), generation(current));
  assert.equal(generation(await alsoLate), generation(current));
  assert.equal(answers.length, 2);
  assert.equal(owner.latest("one"), current);
});

test("a configuration change ends the generation, and an answer about the replaced configuration is discarded", async () => {
  let edit: (() => void) | undefined;
  const {owner, config} = authority(async () => {edit?.(); edit = undefined; return subject("a");});
  const first = generation(await owner.observe("one"));
  edit = () => {config.provider_instances[0]!.home = "/other";};
  const during = await owner.observe("one");
  assert.equal(during.status === "unverified" && during.reason, "probe_failed");
  assert.notEqual(generation(await owner.observe("one")), first);
});

test("an instance added again under a removed ID does not regain its generation", async () => {
  const store = new MemoryRunnerStateStore(), probe = async () => subject("a");
  const before = generation(await authority(probe, store).owner.observe("one"));
  assert.equal(generation(await authority(probe, store).owner.observe("one")), before, "a restart with the instance keeps it");
  authority(probe, store, ["other"]);
  assert.notEqual(generation(await authority(probe, store).owner.observe("one")), before);
});

test("a native I/O failure reports an unverified login", async () => {
  const {owner} = authority(async function (this: void) {throw Object.assign(new Error("gone"), {code: "EIO"});}, undefined, undefined, 50);
  const observed = await owner.observe("one");
  assert.equal(observed.status === "unverified" && observed.reason, "probe_failed");
});

test("a hung adapter cannot admit work after the deadline or replace a newer observation", async () => {
  let finish!: (value: ProviderSubjectObservation) => void;
  const late = new Promise<ProviderSubjectObservation>(resolve => {finish = resolve;});
  let calls = 0;
  const {owner} = authority(async () => ++calls === 1 ? late : subject("b"), undefined, undefined, 25);
  const expired = await owner.observe("one");
  assert.equal(expired.status === "unverified" && expired.reason, "probe_failed");
  const next = await owner.observe("one");
  assert.equal(next.status, "observed");
  finish(subject("a"));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(owner.latest("one"), next);
});

test("closing the runner rejects a pending login even when the adapter ignores cancellation", async () => {
  const {owner} = authority(() => new Promise(() => {}));
  const pending = owner.observe("one");
  owner.close();
  const result = await pending;
  assert.equal(result.status === "unverified" && result.reason, "probe_failed");
});

test("restricted exports refuse unbound and subscription starts before spending", async () => {
  const f = await codex();
  try {
    const manager = f.manager(RunnerConfigSchema.parse({...f.config, restricted_export:true, local_capabilities:[]}));
    const binding = await f.bind(manager);
    await assert.rejects(manager.startSession(f.start("unbound")), /verified API key/);
    await assert.rejects(manager.startSession(f.start("personal", binding)), /verified API key/);
    assert.equal(await f.prompts(),0);
  } finally { await f.cleanup(); }
});
