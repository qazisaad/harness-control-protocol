import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {mkdir, mkdtemp, readFile, realpath, rm, writeFile} from "node:fs/promises";
import {createServer, type ServerResponse} from "node:http";
import type {AddressInfo} from "node:net";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import {dirname, join} from "node:path";
import {test} from "node:test";
import {query, type Query} from "@anthropic-ai/claude-agent-sdk";
import type {HcpHarnessEventPayload, HcpSessionStartPayload, ProviderAuthentication, ProviderAuthenticationBinding} from "@harness-control/protocol";
import {RunnerConfigSchema} from "../config/index.js";
import {JsonRunnerStateStore} from "../state/index.js";
import {ClaudeHarnessAdapter, HarnessAdapterRegistry} from "./adapters.js";
import {claudeLaunchAuthentication, observeClaudeAuthentication, verifyClaudeExecution} from "./adapters/providers/claude-authentication.js";
import {HarnessSessionManager} from "./index.js";

/** HCP_LIVE_CLAUDE_EXECUTABLE, or the one the pinned Agent SDK ships for this platform; undefined where optional packages are absent. */
const executable = process.env.HCP_LIVE_CLAUDE_EXECUTABLE ?? (() => {
  const sdk = createRequire(import.meta.url).resolve("@anthropic-ai/claude-agent-sdk");
  const path = join(dirname(sdk), "..", `claude-agent-sdk-${process.platform}-${process.arch}`, process.platform === "win32" ? "claude.exe" : "claude");
  return existsSync(path) ? path : undefined;
})();
const native = {skip: executable ? false : "the pinned Claude executable is not installed", timeout: 90_000};
const organizations: Record<string, string> = {"key-a": "org-a", "key-a2": "org-a", "key-b": "org-b", "key-json": "org-b"};

/** Stands in for the Claude API: names each key's organization, and answers prompts without a model. */
async function fakeApi() {
  const prompts: string[] = [], identified: string[] = [], held: ServerResponse[] = [], revoked = new Set<string>();
  const state = {hold: false};
  const server = createServer((request, response) => {
    let body = "";
    request.on("data", (chunk: Buffer) => {body += chunk.toString();});
    request.on("end", () => {
      const key = String(request.headers["x-api-key"] ?? request.headers.authorization);
      if (request.method === "GET" && request.url?.startsWith("/v1/models?limit=1") && !request.headers["user-agent"]?.includes("claude")) identified.push(key);
      if (!request.url?.startsWith("/v1/messages") && !request.url?.startsWith("/v1/models")) {response.writeHead(404).end("{}"); return;}
      if (!organizations[key] || revoked.has(key)) {response.writeHead(401, {"content-type": "application/json"}).end("{}"); return;}
      if (request.url.startsWith("/v1/models")) {
        response.writeHead(200, {"content-type": "application/json", "anthropic-organization-id": organizations[key]}).end(JSON.stringify({data: []})); return;
      }
      prompts.push(key);
      if (state.hold) {held.push(response); return;}
      response.writeHead(200, {"content-type": "text/event-stream"});
      const send = (type: string, data: object) => response.write(`event: ${type}\ndata: ${JSON.stringify({type, ...data})}\n\n`);
      send("message_start", {message: {id: `message-${prompts.length}`, type: "message", role: "assistant", model: "claude-sonnet-4-5", content: [],
        stop_reason: null, stop_sequence: null, usage: {input_tokens: 1, output_tokens: 1}}});
      send("content_block_start", {index: 0, content_block: {type: "text", text: ""}});
      send("content_block_delta", {index: 0, delta: {type: "text_delta", text: "done"}});
      send("content_block_stop", {index: 0});
      send("message_delta", {delta: {stop_reason: "end_turn", stop_sequence: null}, usage: {output_tokens: 1}});
      send("message_stop", {});
      response.end();
    });
  });
  await new Promise<void>(resolve => {server.listen(0, "127.0.0.1", resolve);});
  return {prompts, identified, revoked, state, origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () => {server.closeAllConnections(); await new Promise(resolve => {server.close(resolve);});}};
}

async function claude(keys: Record<string, string> = {one: "key-a", two: "key-b"}) {
  const api = await fakeApi();
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "hcp-claude-authentication-"))), stateFile = join(cwd, "state.json");
  const profile = (id: string, key: string) => ({id, driver_kind: "claude", executable_path: executable ?? "claude", home: join(cwd, id, "config"),
    // A scratch HOME also keeps the operating system's real keychain out of reach.
    env: {HOME: join(cwd, id), CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1", ANTHROPIC_API_KEY: key}});
  for (const id of Object.keys(keys)) await mkdir(join(cwd, id, "config"), {recursive: true});
  const config = RunnerConfigSchema.parse({runner_id: "runner", control_plane_url: "ws://localhost:8787", workspaces: [{id: "workspace", path: cwd}],
    provider_instances: Object.entries(keys).map(([id, key]) => profile(id, key))});
  const managers: HarnessSessionManager[] = [];
  const manager = () => {
    const created = new HarnessSessionManager(config, {stateStore: new JsonRunnerStateStore(stateFile),
      adapterRegistry: new HarnessAdapterRegistry([new ClaudeHarnessAdapter({apiOrigin: api.origin})])});
    managers.push(created);
    return created;
  };
  const bind = async (owner: HarnessSessionManager, id = "one"): Promise<ProviderAuthenticationBinding> => {
    await owner.observeProviderAuthentications();
    const observed = owner.latestProviderAuthentication(id);
    assert.equal(observed?.status, "observed", JSON.stringify(observed));
    return (observed as Extract<ProviderAuthentication, {status: "observed"}>).binding;
  };
  const start = (session_id: string, required_authentication?: ProviderAuthenticationBinding, extra: Partial<HcpSessionStartPayload> = {}): HcpSessionStartPayload => ({
    session_id, workspace_id: "workspace", provider_instance_id: required_authentication?.provider_instance_id ?? "one", driver_kind: "claude", cwd,
    sandbox_mode: "danger_full_access", approval_policy: "ask", continue_session: false, model_selection: {model: "claude-sonnet-4-5"}, mcp_servers: [],
    ...(required_authentication ? {required_authentication} : {}), ...extra});
  const setKey = (id: string, key: string) => {config.provider_instances.find(provider => provider.id === id)!.env.ANTHROPIC_API_KEY = key;};
  return {api, cwd, config, stateFile, manager, bind, start, setKey,
    cleanup: async () => {
      await Promise.all(managers.map(owner => owner.close())); await api.close();
      await rm(cwd, {recursive: true, force: true, maxRetries: 5, retryDelay: 200});
    }};
}
const outcome = (events: HcpHarnessEventPayload[]) => {
  const last = events.at(-1);
  return [last?.event_type, (last?.data as {error?: {code: string}} | undefined)?.error?.code];
};
const completed = ["turn.completed", undefined], changed = ["turn.failed", "provider_authentication_binding_changed"];
const collect = (manager: HarnessSessionManager) => {
  const events: HcpHarnessEventPayload[] = [];
  manager.subscribeEvents(event => {events.push(event);});
  return events;
};
/** A session whose login ended is stopped while its turn is refused; the event stream carries the refusal. */
const ofTurn = (events: HcpHarnessEventPayload[], turn_id: string) => events.filter(event => event.turn_id === turn_id);
async function until(done: () => boolean): Promise<void> {
  for (const deadline = Date.now() + 20_000; !done(); await new Promise(resolve => {setTimeout(resolve, 20);}))
    if (Date.now() > deadline) throw new Error("The expected observation did not arrive.");
}

for (const execution_profile of ["isolated", "interactive"] as const)
test(`an ${execution_profile} session runs on the profile's API key whatever the config directory says`, native, async () => {
  const f = await claude({one: "key-a"});
  try {
    const home = f.config.provider_instances[0]!.home!;
    await writeFile(join(home, ".credentials.json"), JSON.stringify({claudeAiOauth: {accessToken: "someone-else", refreshToken: "refresh",
      expiresAt: Date.now() + 86_400_000, scopes: ["user:inference"], subscriptionType: "max"}}), {mode: 0o600});
    await writeFile(join(home, ".claude.json"), JSON.stringify({env: {ANTHROPIC_API_KEY: "key-json"}}));
    const manager = f.manager(), binding = await f.bind(manager);
    assert.equal(binding.method, "api_key");
    assert.deepEqual(f.api.prompts, [], "a proof sends no prompt");
    const events = collect(manager);
    await manager.startSession(f.start("protected", binding, {execution_profile}));
    for (const turn_id of ["first", "second"])
      assert.deepEqual(outcome(await manager.sendTurn({session_id: "protected", turn_id, input: "hello"})), completed);
    assert.ok(f.api.prompts.length >= 2);
    assert.deepEqual([...new Set(f.api.prompts)], ["key-a"]);
    const published = JSON.stringify([binding, events]) + await readFile(f.stateFile, "utf8");
    for (const secret of ["key-a", "org-a", "someone-else"]) assert.equal(published.includes(secret), false, secret);
    // The hazard is real: the same profile without the requirement follows `.claude.json`.
    f.config.provider_instances[0]!.env.ANTHROPIC_BASE_URL = f.api.origin;
    await manager.startSession(f.start("plain", undefined, {execution_profile}));
    f.api.prompts.length = 0;
    await manager.sendTurn({session_id: "plain", turn_id: "turn", input: "hello"});
    assert.deepEqual([...new Set(f.api.prompts)], ["key-json"]);
  } finally {await f.cleanup();}
});

for (const execution_profile of ["isolated", "interactive"] as const)
test(`a replaced key stops an ${execution_profile} session before the next prompt and needs a new session`, native, async () => {
  const f = await claude();
  try {
    const manager = f.manager(), events = collect(manager), [first, other] = [await f.bind(manager), await f.bind(manager, "two")];
    await manager.startSession(f.start("old", first, {execution_profile, continuation_group_key: "conversation"}));
    await manager.startSession(f.start("unaffected", other, {execution_profile}));
    assert.deepEqual(outcome(await manager.sendTurn({session_id: "old", turn_id: "before", input: "hello"})), completed);
    f.setKey("one", "key-b");
    f.api.prompts.length = 0;
    await manager.sendTurn({session_id: "old", turn_id: "after", input: "hello"});
    assert.deepEqual(outcome(ofTurn(events, "after")), changed);
    assert.equal(ofTurn(events, "after").length, 1, "the turn never started");
    assert.deepEqual(f.api.prompts, []);
    const second = await f.bind(manager);
    assert.notEqual(second.verified_subject_ref, first.verified_subject_ref);
    await assert.rejects(manager.startSession(f.start("resumed", second, {execution_profile, continue_session: true, continuation_group_key: "conversation"})));
    await manager.startSession(f.start("new", second, {execution_profile}));
    assert.deepEqual(outcome(await manager.sendTurn({session_id: "new", turn_id: "turn", input: "hello"})), completed);
    assert.deepEqual(outcome(await manager.sendTurn({session_id: "unaffected", turn_id: "turn", input: "hello"})), completed);
    assert.deepEqual([...new Set(f.api.prompts)], ["key-b"]);
    f.setKey("one", "key-a");
    await assert.rejects(manager.startSession(f.start("back", first, {execution_profile})), {code: "provider_authentication_binding_changed"});
    const third = await f.bind(manager);
    assert.equal(third.verified_subject_ref, first.verified_subject_ref, "the same organization keeps its reference");
    assert.notEqual(third.binding_generation, first.binding_generation);
  } finally {await f.cleanup();}
});

test("a conversation continues after a restart only with the login it started with", native, async () => {
  const f = await claude({one: "key-a"});
  try {
    const before = f.manager(), binding = await f.bind(before);
    const retained = {continuation_group_key: "conversation"};
    await before.startSession(f.start("before", binding, retained));
    assert.deepEqual(outcome(await before.sendTurn({session_id: "before", turn_id: "turn", input: "hello"})), completed);
    await before.close();
    const after = f.manager();
    assert.deepEqual(await f.bind(after), binding);
    await assert.rejects(after.startSession(f.start("unprotected", undefined, {...retained, continue_session: true})), {code: "provider_authentication_binding_changed"});
    await after.startSession(f.start("after", binding, {...retained, continue_session: true}));
    assert.deepEqual(outcome(await after.sendTurn({session_id: "after", turn_id: "turn", input: "again"})), completed);
    await after.close();
    f.setKey("one", "key-a2");
    f.api.prompts.length = 0;
    await assert.rejects(f.manager().startSession(f.start("rotated", binding, {...retained, continue_session: true})), {code: "provider_authentication_binding_changed"});
    assert.deepEqual(f.api.prompts, []);
  } finally {await f.cleanup();}
});

test("a switch during a turn cancels it once and leaves other profiles running", native, async () => {
  const f = await claude();
  try {
    const manager = f.manager(), [binding, other] = [await f.bind(manager), await f.bind(manager, "two")];
    const events = collect(manager);
    await manager.startSession(f.start("running", binding));
    await manager.startSession(f.start("unaffected", other));
    f.api.state.hold = true;
    const turn = manager.sendTurn({session_id: "running", turn_id: "turn", input: "hello"});
    await until(() => f.api.prompts.length > 0);
    f.api.state.hold = false;
    f.setKey("one", "key-b");
    await manager.observeProviderAuthentications();
    await turn;
    await until(() => events.some(event => event.session_id === "running" && event.event_type === "session.exited"));
    const ended = events.filter(event => event.turn_id === "turn" && /^turn\.(cancelled|failed|completed)$/.test(event.event_type));
    assert.equal(ended.length, 1);
    assert.match(JSON.stringify(ended[0]), /provider_authentication_binding_changed/);
    assert.deepEqual(outcome(await manager.sendTurn({session_id: "unaffected", turn_id: "other", input: "hello"})), completed);
    assert.deepEqual(f.api.prompts, ["key-a", "key-b"], "the interrupted prompt is not repeated");
  } finally {await f.cleanup();}
});

test("a revoked key refuses the next turn and ends the generation", native, async () => {
  const f = await claude({one: "key-a"});
  try {
    const manager = f.manager(), events = collect(manager), binding = await f.bind(manager);
    await manager.startSession(f.start("session", binding));
    f.api.revoked.add("key-a");
    await manager.sendTurn({session_id: "session", turn_id: "turn", input: "hello"});
    assert.deepEqual(outcome(ofTurn(events, "turn")), changed);
    assert.deepEqual(f.api.prompts, []);
    f.api.revoked.clear();
    assert.notEqual((await f.bind(manager)).binding_generation, binding.binding_generation);
  } finally {await f.cleanup();}
});

test("Claude reveals another credential source when it is not host-managed", native, async () => {
  const f = await claude({one: "key-a"});
  try {
    const provider = f.config.provider_instances[0]!;
    const observed = await observeClaudeAuthentication(provider, AbortSignal.timeout(30_000), input => {
      const {CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: _managed, ...env} = input.options!.env!;
      return query({...input, options: {...input.options, env}});
    }, f.api.origin);
    assert.equal(observed.status === "unverified" && observed.reason, "conflicting_credentials");
  } finally {await f.cleanup();}
});

const provider = (env: Record<string, string>) => RunnerConfigSchema.parse({runner_id: "runner", control_plane_url: "ws://localhost:1",
  provider_instances: [{id: "claude", driver_kind: "claude", env}]}).provider_instances[0]!;
const noProcess = () => {throw new Error("No process may start.");};

test("stored logins, setup tokens and overridden keys are refused without starting Claude or calling the API", async () => {
  for (const [env, reason] of [
    [{}, "unsupported"],
    [{CLAUDE_CODE_OAUTH_TOKEN: "token"}, "unsupported"],
    ...["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_BASE_URL", "ANTHROPIC_CUSTOM_HEADERS", "ANTHROPIC_PROFILE", "CLAUDE_CODE_OAUTH_TOKEN", "CLAUDE_CODE_USE_BEDROCK", "CLAUDE_CODE_USE_VERTEX"]
      .map(name => [{ANTHROPIC_API_KEY: "key-a", [name]: "1"}, "conflicting_credentials"]),
  ] as [Record<string, string>, string][]) {
    const observed = await observeClaudeAuthentication(provider(env), AbortSignal.timeout(1_000), noProcess, "http://127.0.0.1:1");
    assert.equal(observed.status === "unverified" && observed.reason, reason, JSON.stringify(Object.keys(env)));
    assert.throws(() => claudeLaunchAuthentication(provider(env), {method: "api_key", identity_scope: "a", verified_subject_ref: "b"}), {name: "ProviderAuthenticationError"});
  }
});

test("execution is refused on an administrator's login rule, another source, another organization or no answer", async () => {
  const api = await fakeApi();
  try {
    const own = {apiProvider: "firstParty", apiKeySource: "ANTHROPIC_API_KEY", tokenSource: "none"};
    const stream = (account: object = own, effective: object = {}, extra: object = {}) => Object.assign({async accountInfo() {return account;},
      async getSettings() {return {effective};}}, extra) as unknown as Query;
    const a = provider({ANTHROPIC_API_KEY: "key-a"});
    const observed = await observeClaudeAuthentication(a, AbortSignal.timeout(5_000), () => Object.assign(stream(), {close() {}}), api.origin);
    assert.equal(observed.status, "observed");
    const {subject} = observed as Extract<typeof observed, {status: "observed"}>;
    await verifyClaudeExecution(stream(), a, subject, api.origin);
    const refused = (candidate: Query, code: string, using = a, origin = api.origin) =>
      assert.rejects(verifyClaudeExecution(candidate, using, subject, origin), {code});
    await refused(stream(own, {forceLoginOrgUUID: "org"}), "provider_authentication_unsupported");
    await refused(stream(own, {}, {getSettings: undefined}), "provider_authentication_unsupported");
    for (const account of [{...own, apiProvider: "bedrock"}, {...own, apiKeySource: "apiKeyHelper"}, {...own, tokenSource: "claude.ai"}])
      await refused(stream(account), "provider_authentication_unverified");
    await refused(stream(), "provider_authentication_binding_changed", provider({ANTHROPIC_API_KEY: "key-b"}));
    await refused(stream(own, {}, {async accountInfo() {throw new Error("closed");}}), "claude_identity_unavailable");
    await refused(stream(), "claude_identity_unavailable", a, "http://127.0.0.1:1");
    await assert.rejects(verifyClaudeExecution(stream(), provider({ANTHROPIC_API_KEY: "bad\nsecret"}), subject, api.origin),
      (error: Error) => !JSON.stringify([error.message, error.stack, String(error.cause)]).includes("secret"));
  } finally {await api.close();}
});
