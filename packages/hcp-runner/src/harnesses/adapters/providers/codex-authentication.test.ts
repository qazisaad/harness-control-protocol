import assert from "node:assert/strict";
import {test} from "node:test";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import type {HcpHarnessEventPayload, HcpSessionStartPayload, ProviderAuthentication, ProviderAuthenticationBinding} from "@harness-control/protocol";
import {RunnerConfigSchema} from "../../../config/index.js";
import {JsonRunnerStateStore} from "../../../state/index.js";
import {HarnessSessionManager} from "../../index.js";
import {HarnessAdapterRegistry} from "../registry.js";
import {CodexHarnessAdapter} from "./codex.js";
import {verifyCodexExecution} from "./codex-authentication.js";

/**
 * Follows Codex 0.179.0: workload settings win over the stored login and stop a process they cannot configure,
 * a workload token is never exported, and a process keeps the credential it started with.
 * `login.json` stands in for the stored login and `workload.json` for the account a federation rule maps to.
 */
const codexFixture = String.raw`#!/usr/bin/env node
import {createInterface} from "node:readline";
import {appendFileSync, readFileSync} from "node:fs";
import {homedir} from "node:os";
if (process.argv.includes("--version")) {process.stdout.write("codex-cli 0.179.0\n"); process.exit(0);}
const env = process.env, home = env.CODEX_HOME, read = name => JSON.parse(readFileSync(home + "/" + name, "utf8"));
const send = value => process.stdout.write(JSON.stringify(value) + "\n");
const workload = ["OPENAI_FEDERATION_RULE_ID", "OPENAI_IDENTITY_TOKEN_FILE", "OPENAI_IDENTITY_TOKEN_SOURCE", "OPENAI_SPIFFE_AUDIENCE", "OPENAI_SPIFFE_ID"].some(name => env[name] !== undefined);
if (workload && !(env.OPENAI_FEDERATION_RULE_ID && env.OPENAI_IDENTITY_TOKEN_FILE)) process.exit(1);
let login = workload ? {method: "chatgptAuthTokens", ...read("workload.json")} : read("login.json");
const chatgpt = login.method?.startsWith("chatgpt") || login.method === "personalAccessToken", route = login.route ?? {};
let thread;
createInterface({input: process.stdin}).on("line", line => {
  const request = JSON.parse(line);
  appendFileSync(env.RECORD, JSON.stringify({pid: process.pid, method: request.method, params: request.params}) + "\n");
  if (request.id === undefined) return;
  const reply = result => send({id: request.id, result});
  switch (request.method) {
    case "getAuthStatus": return reply({authMethod: login.method, authToken: request.params.includeToken && !workload ? login.key ?? null : null, requiresOpenaiAuth: true});
    case "account/read": return reply({requiresOpenaiAuth: true, account: {type: chatgpt ? "chatgpt" : "apiKey"},
      userId: chatgpt ? login.user : null, workspaceRouting: chatgpt ? {chatgptAccountId: login.workspace} : null});
    case "accountSession/list": return reply({activeSessionId: "s", sessions: [{sessionId: "s", userId: login.user, selectedWorkspaceAccountId: login.workspace,
      workspaces: [{accountId: login.workspace, kind: login.kind ?? "personal"}]}]});
    case "config/read": return reply({config: {openai_base_url: null, chatgpt_base_url: "https://chatgpt.com/backend-api/", ...(request.params.cwd !== homedir() ? login.folderRoute : {}), ...route}});
    case "thread/goal/get": return reply({goal: null});
    case "thread/loaded/list": return reply({data: []});
    case "thread/unsubscribe": reply({status: "unsubscribed"}); return send({method: "thread/closed", params: {threadId: "thread"}});
    case "thread/read": return reply({thread: {id: "thread", cwd: process.cwd(), path: process.cwd() + "/session", turns: []}});
    case "mcpServerStatus/list": return reply({data: [], nextCursor: null});
    case "thread/start": case "thread/resume": thread = request.params; return reply({thread: {id: "thread"}, modelProvider: "openai", approvalPolicy: thread.approvalPolicy, approvalsReviewer: thread.approvalsReviewer,
      sandbox: {type: "workspaceWrite", writableRoots: [], excludeTmpdirEnvVar: true, excludeSlashTmp: true}});
    case "thread/settings/update": {
      const {threadId, model, summary, collaborationMode} = request.params;
      send({method: "thread/settings/updated", params: {threadId, threadSettings: {model, summary, effort: collaborationMode.settings.reasoning_effort, collaborationMode,
        cwd: thread.cwd, approvalPolicy: thread.approvalPolicy, approvalsReviewer: thread.approvalsReviewer, sandboxPolicy: {type: "workspaceWrite", writableRoots: [], excludeTmpdirEnvVar: true, excludeSlashTmp: true}}}});
      return reply({});
    }
    case "turn/start": {
      const text = request.params.input[0].text, turnId = "native-" + text;
      send({method: "turn/started", params: {threadId: "thread", turn: {id: turnId}}});
      reply({turn: {id: turnId}});
      if (text === "switched") {login = {...login, key: "sk-other", user: "someone-else"}; return send({method: "account/updated", params: {authMode: login.method, planType: null, reason: null}});}
      send({method: "item/completed", params: {threadId: "thread", turnId, item: {id: "answer", type: "agentMessage", phase: "final_answer", text: "done"}}});
      return send({method: "turn/completed", params: {threadId: "thread", turn: {id: turnId, status: "completed", error: null}}});
    }
    default: return reply({});
  }
});
`;

type ProjectKey = {project: string} | {anyProject: true} | {status: number; body?: string};
const KEY = "sk-svcacct-first", ROTATED = "sk-svcacct-second";
const apiProfile = {OPENAI_PROJECT: "proj_work"}, workloadProfile = {OPENAI_FEDERATION_RULE_ID: "rule", OPENAI_IDENTITY_TOKEN_FILE: "/token"};
const service = {user: "service-a", workspace: "business"};

async function codex(env: Record<string, string>) {
  const cwd = await mkdtemp(join(tmpdir(), "hcp-codex-authentication-"));
  const executable = join(cwd, "codex.mjs"), record = join(cwd, "record.jsonl"), home = join(cwd, "home");
  await mkdir(home);
  await Promise.all([writeFile(executable, codexFixture, {mode: 0o700}), writeFile(record, "")]);
  const signIn = (login: Record<string, unknown>) => writeFile(join(home, "login.json"), JSON.stringify(login));
  const map = (account: Record<string, unknown>) => writeFile(join(home, "workload.json"), JSON.stringify(account));
  await Promise.all([signIn({method: "apikey", key: KEY}), map(service)]);
  const provider = {id: "one", driver_kind: "codex", executable_path: executable, home, env: {RECORD: record, ...env}};
  const configure = (changes: Partial<typeof provider> = {}) => RunnerConfigSchema.parse({runner_id: "runner", control_plane_url: "ws://localhost:8787",
    workspaces: [{id: "workspace", path: cwd}], provider_instances: [{...provider, ...changes}]});
  /** OpenAI's side of the check: which project each key belongs to. */
  const keys = new Map<string, ProjectKey>([[KEY, {project: "proj_work"}], [ROTATED, {project: "proj_work"}]]);
  const calls: {url: string; method: string; project: string | null; organization: string | null}[] = [];
  const providerFetch: typeof fetch = async (input, init) => {
    const headers = new Headers(init?.headers), project = headers.get("openai-project");
    calls.push({url: String(input), method: init?.method ?? "GET", project, organization: headers.get("openai-organization")});
    const key = keys.get(headers.get("authorization")!.replace("Bearer ", ""));
    if (!key) return Response.json({error: {code: "invalid_api_key"}}, {status: 401});
    if ("status" in key) return new Response(key.body ?? JSON.stringify({error: {code: null}}), {status: key.status});
    if ("project" in key && key.project !== project) return Response.json({error: {code: "mismatched_project"}}, {status: 401});
    return Response.json({object: "list", data: []});
  };
  const managers: HarnessSessionManager[] = [];
  const manager = (config = configure(), api = providerFetch) => {
    const created = new HarnessSessionManager(config, {stateStore: new JsonRunnerStateStore(join(cwd, "state.json")),
      adapterRegistry: new HarnessAdapterRegistry([new CodexHarnessAdapter({providerFetch: api})])});
    managers.push(created);
    return created;
  };
  const observe = async (owner: HarnessSessionManager): Promise<ProviderAuthentication> => {
    await owner.observeProviderAuthentications();
    return owner.latestProviderAuthentication("one")!;
  };
  const bind = async (owner: HarnessSessionManager): Promise<ProviderAuthenticationBinding> => {
    const observed = await observe(owner);
    if (observed.status !== "observed") throw new Error(JSON.stringify(observed));
    return observed.binding;
  };
  const refusal = async (owner = manager()) => {
    const observed = await observe(owner);
    return observed.status === "unverified" ? observed.reason : observed.binding.method;
  };
  const start = (session_id: string, required_authentication: ProviderAuthenticationBinding, extra: Partial<HcpSessionStartPayload> = {}): HcpSessionStartPayload => ({
    session_id, workspace_id: "workspace", provider_instance_id: "one", driver_kind: "codex", cwd, sandbox_mode: "workspace_write", approval_policy: "ask",
    continue_session: false, model_selection: {model: "model"}, mcp_servers: [], required_authentication, ...extra});
  const turn = async (owner: HarnessSessionManager, session_id: string, turn_id: string, input = "hello") => {
    const events: HcpHarnessEventPayload[] = [];
    owner.subscribeEvents(event => {events.push(event);});
    await owner.sendTurn({session_id, turn_id, input}, () => {});
    const ended = events.find(event => event.turn_id === turn_id && ["turn.completed", "turn.failed", "turn.cancelled"].includes(event.event_type));
    return (ended?.data as {error?: {code: string}} | undefined)?.error?.code ?? ended?.event_type;
  };
  const requests = async () => (await readFile(record, "utf8")).split("\n").filter(Boolean)
    .map(line => JSON.parse(line) as {pid: number; method: string; params: Record<string, unknown>});
  const prompts = async () => (await requests()).filter(request => request.method === "turn/start").length;
  return {cwd, home, keys, calls, signIn, map, configure, manager, observe, bind, refusal, start, turn, requests, prompts,
    cleanup: async () => {for (const owner of managers) await owner.close(); await rm(cwd, {recursive: true, force: true});}};
}

const member = {method: "personalAccessToken", user: "member-a", workspace: "business", kind: "workspace"};

for (const execution_profile of ["isolated", "interactive"] as const) {
  test(`a member's access token runs ${execution_profile} work in a shared workspace, and another member is refused`, async () => {
    const f = await codex({});
    try {
      await f.signIn(member);
      const manager = f.manager(), binding = await f.bind(manager);
      assert.equal(binding.method, "subscription");
      await manager.startSession(f.start("session", binding, {execution_profile}));
      assert.equal(await f.turn(manager, "session", "first"), "turn.completed");
      assert.equal((await f.requests()).some(request => request.params?.includeToken === true), false);
      await f.signIn({...member, user: "member-b"});
      assert.equal(await f.turn(manager, "session", "second"), "provider_authentication_binding_changed");
      assert.equal(await f.prompts(), 1);
    } finally {await f.cleanup();}
  });
}

test("the same member's browser sign-in cannot replace the access token in a shared workspace", async () => {
  const f = await codex({});
  try {
    await f.signIn(member);
    const manager = f.manager(), binding = await f.bind(manager);
    await f.signIn({...member, method: "chatgpt"});
    assert.equal(await f.refusal(manager), "isolation_unproved");
    await assert.rejects(manager.startSession(f.start("session", binding)), {code: "provider_authentication_unverified"});
    // The process that runs the model refuses it too, when the sign-in changes after the probe.
    const rpc = {request: async (method: string) => ({
      getAuthStatus: {authMethod: "chatgpt"},
      "account/read": {account: {type: "chatgpt"}, requiresOpenaiAuth: true, userId: member.user, workspaceRouting: {chatgptAccountId: member.workspace}},
      "accountSession/list": {activeSessionId: "s", sessions: [{sessionId: "s", userId: member.user, selectedWorkspaceAccountId: member.workspace,
        workspaces: [{accountId: member.workspace, kind: "workspace"}]}]},
    })[method]};
    await assert.rejects(verifyCodexExecution(rpc, f.configure().provider_instances[0]!, binding), {code: "provider_authentication_unverified"});
  } finally {await f.cleanup();}
});

/** Sets variables of the runner itself for the duration of one check. */
async function withRunnerEnvironment<T>(values: Record<string, string>, run: () => Promise<T>): Promise<T> {
  const before = Object.keys(values).map(name => [name, process.env[name]] as const);
  Object.assign(process.env, values);
  try {return await run();} finally {
    for (const [name, value] of before) if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}

for (const execution_profile of ["isolated", "interactive"] as const) {
  test(`an API project key runs ${execution_profile} work, and a replaced key is refused before its prompt`, async () => {
    const f = await codex({...apiProfile, OPENAI_ORGANIZATION: "org-work"});
    try {
      const manager = f.manager(), binding = await f.bind(manager);
      assert.equal(binding.method, "api_key");
      const published = JSON.stringify(await f.observe(manager));
      for (const secret of [KEY, "proj_work", "org-work", f.cwd]) assert.equal(published.includes(secret), false, secret);
      assert.equal((await f.bind(manager)).binding_generation, binding.binding_generation);
      assert.ok(f.calls.every(call => call.url === "https://api.openai.com/v1/models" && call.method === "GET" && call.organization === "org-work"));

      await manager.startSession(f.start("session", binding, {execution_profile, continuation_group_key: "conversation"}));
      assert.equal(await f.turn(manager, "session", "first"), "turn.completed");
      const prompt = (await f.requests()).findIndex(request => request.method === "turn/start"), before = (await f.requests()).slice(0, prompt + 1);
      assert.ok(before.some(request => request.pid === before.at(-1)!.pid && request.method === "getAuthStatus" && request.params.includeToken === true),
        "the process that runs the model reports the key itself");

      await f.signIn({method: "apikey", key: ROTATED});
      assert.equal(await f.turn(manager, "session", "second"), "provider_authentication_binding_changed");
      await f.signIn({method: "apikey", key: KEY});
      await assert.rejects(manager.startSession(f.start("returned", binding)), {code: "provider_authentication_binding_changed"});
      assert.equal(await f.prompts(), 1);
      assert.equal((await readFile(join(f.cwd, "state.json"), "utf8")).includes(KEY), false);
    } finally {await f.cleanup();}
  });

  test(`a workload identity runs ${execution_profile} work in a business workspace, and a remapped account is refused`, async () => {
    const f = await codex(workloadProfile);
    try {
      const manager = f.manager(), binding = await f.bind(manager);
      assert.equal(binding.method, "workload_identity");
      assert.deepEqual(f.calls, []);
      await manager.startSession(f.start("session", binding, {execution_profile}));
      assert.equal(await f.turn(manager, "session", "first"), "turn.completed");
      assert.equal((await f.requests()).some(request => request.params?.includeToken === true), false);
      await f.map({...service, user: "service-b"});
      assert.equal(await f.turn(manager, "session", "second"), "provider_authentication_binding_changed");
      assert.equal(await f.prompts(), 1);
    } finally {await f.cleanup();}
  });
}

for (const [name, env] of [["API key", apiProfile], ["workload identity", workloadProfile]] as const) {
  test(`${name}: a process that changes its account during a turn is ended`, async () => {
    const f = await codex(env);
    try {
      const manager = f.manager(), binding = await f.bind(manager);
      await manager.startSession(f.start("session", binding));
      assert.equal(await f.turn(manager, "session", "turn", "switched"), "provider_authentication_binding_changed");
    } finally {await f.cleanup();}
  });

  test(`${name}: a conversation continues after a restart only with the same account`, async () => {
    const f = await codex(env), group = {continuation_group_key: "conversation"}, resume = {...group, continue_session: true};
    try {
      const first = f.manager(), binding = await f.bind(first);
      await first.startSession(f.start("original", binding, group));
      assert.equal(await f.turn(first, "original", "turn"), "turn.completed");
      await first.close();
      const second = f.manager();
      assert.deepEqual(await f.bind(second), binding);
      await second.startSession(f.start("resumed", binding, resume));
      assert.equal(await f.turn(second, "resumed", "turn"), "turn.completed");
      await second.stopSession("resumed", "done");
      await Promise.all([f.signIn({method: "apikey", key: ROTATED}), f.map({...service, user: "service-b"})]);
      const current = await f.bind(second);
      await assert.rejects(second.startSession(f.start("old", binding, resume)), {code: "provider_authentication_binding_changed"});
      await assert.rejects(second.startSession(f.start("new", current, resume)), {code: "provider_authentication_binding_changed"});
      assert.equal(await f.prompts(), 2);
    } finally {await f.cleanup();}
  });
}

test("an API key is observed only when OpenAI accepts it for its project and refuses it for another", async () => {
  const f = await codex(apiProfile);
  try {
    const manager = f.manager();
    for (const [key, reason] of [
      [{project: "proj_other"}, "conflicting_credentials"],
      [{anyProject: true}, "isolation_unproved"],
      [{status: 401}, "unauthenticated"],
      [{status: 403}, "probe_failed"],
      [{status: 429}, "probe_failed"],
      [{status: 503}, "probe_failed"],
      [{status: 502, body: "<html>proxy</html>"}, "probe_failed"],
      [{project: "proj_work"}, "api_key"],
    ] as [ProjectKey, string][]) {
      f.keys.set(KEY, key);
      assert.equal(await f.refusal(manager), reason, JSON.stringify(key));
    }
    const offline = f.manager(f.configure(), async () => {throw new TypeError(`fetch failed for ${KEY}`);});
    const observed = await f.observe(offline);
    assert.equal(observed.status === "unverified" && observed.reason, "probe_failed");
    assert.equal(JSON.stringify(observed).includes(KEY), false);
  } finally {await f.cleanup();}
});

test("an API project or workload profile never falls back to another sign-in", async () => {
  const chatgpt = {method: "chatgpt", user: "person", workspace: "personal"};
  const api = await codex(apiProfile), workload = await codex(workloadProfile);
  try {
    await Promise.all([api.signIn(chatgpt), workload.signIn(chatgpt), workload.map({...service, method: "apikey"})]);
    assert.equal(await api.refusal(), "conflicting_credentials");
    await api.signIn({method: null});
    assert.equal(await api.refusal(), "unauthenticated");
    await api.signIn({method: "apikey", key: null});
    assert.equal(await api.refusal(), "probe_failed");
    assert.deepEqual(api.calls, []);
    assert.equal(await workload.refusal(), "unsupported", "an API service account has no readback");
    await workload.map({...service, method: "chatgpt"});
    assert.equal(await workload.refusal(), "unsupported", "a release that ignored the workload settings used the stored login");
  } finally {await Promise.all([api.cleanup(), workload.cleanup()]);}
});

test("each profile must name its own complete sign-in settings", async () => {
  const f = await codex({});
  try {
    const RECORD = join(f.cwd, "record.jsonl");
    for (const [env, reason] of [
      [{}, "unsupported"],
      [{OPENAI_PROJECT: ""}, "unsupported"],
      [{CODEX_AUTHAPI_BASE_URL: "https://auth.example"}, "conflicting_credentials"],
      [{CODEX_REFRESH_TOKEN_URL_OVERRIDE: "https://auth.example"}, "conflicting_credentials"],
      [{...apiProfile, ...workloadProfile}, "conflicting_credentials"],
      [{...apiProfile, CODEX_API_KEY: "ambient"}, "conflicting_credentials"],
      [{...workloadProfile, CODEX_ACCESS_TOKEN: "ambient"}, "conflicting_credentials"],
      [{OPENAI_FEDERATION_RULE_ID: "rule"}, "probe_failed"],
    ] as [Record<string, string>, string][])
      assert.equal(await f.refusal(f.manager(f.configure({env: {RECORD, ...env}}))), reason, JSON.stringify(env));
    const {home: _, ...shared} = f.configure({env: {RECORD, ...apiProfile}}).provider_instances[0]!;
    assert.equal(await f.refusal(f.manager({...f.configure(), provider_instances: [shared]})), "isolation_unproved");
  } finally {await f.cleanup();}
});

test("sign-in settings inherited from the runner's environment are a conflict", async () => {
  const personal = await codex({}), api = await codex(apiProfile), workload = await codex(workloadProfile);
  try {
    await personal.signIn({method: "chatgpt", user: "person", workspace: "personal"});
    assert.equal(await personal.refusal(), "subscription");
    for (const name of ["OPENAI_FEDERATION_RULE_ID", "OPENAI_IDENTITY_TOKEN_FILE", "OPENAI_IDENTITY_TOKEN_SOURCE", "OPENAI_SPIFFE_AUDIENCE", "OPENAI_SPIFFE_ID"])
      assert.equal(await withRunnerEnvironment({[name]: ""}, () => personal.refusal()), "conflicting_credentials", name);
    assert.equal(await withRunnerEnvironment({SPIFFE_ENDPOINT_SOCKET: "unix:///agent"}, () => personal.refusal()), "subscription");
    assert.equal(await withRunnerEnvironment({OPENAI_ORGANIZATION: "org"}, () => api.refusal()), "conflicting_credentials");
    for (const name of ["OPENAI_SPIFFE_ID", "OPENAI_WORKLOAD_IDENTITY_CONTEXT", "SPIFFE_ENDPOINT_SOCKET"])
      assert.equal(await withRunnerEnvironment({[name]: "inherited"}, () => workload.refusal()), "conflicting_credentials", name);
  } finally {await Promise.all([personal.cleanup(), api.cleanup(), workload.cleanup()]);}
});

test("a custom address is refused for every sign-in, including one that only the session's folder sets", async () => {
  const personal = {method: "chatgpt", user: "person", workspace: "personal"}, api = {method: "apikey", key: KEY};
  const p = await codex({}), a = await codex(apiProfile);
  try {
    for (const [f, login] of [[p, personal], [a, api]] as const) {
      for (const route of [{openai_base_url: "https://proxy.example/v1"}, {chatgpt_base_url: "https://chatgpt.com.example/"}]) {
        await f.signIn({...login, route});
        assert.equal(await f.refusal(), "unsupported", JSON.stringify(route));
      }
      await f.signIn({...login, folderRoute: {openai_base_url: "https://proxy.example/v1"}});
      const manager = f.manager(), binding = await f.bind(manager);
      await manager.startSession(f.start("session", binding));
      assert.equal(await f.turn(manager, "session", "turn"), "provider_authentication_unsupported");
      assert.equal(await f.prompts(), 0);
    }
    await a.signIn({...api, route: {openai_base_url: "https://api.openai.com/v1/"}});
    assert.equal(await a.refusal(), "api_key");
  } finally {await Promise.all([p.cleanup(), a.cleanup()]);}
});
