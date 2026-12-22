import assert from "node:assert/strict";
import {mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {fileURLToPath} from "node:url";
import type {HcpSessionStartPayload, ProviderAuthenticationBinding, ProviderAuthenticationMethod} from "@harness-control/protocol";
import {RunnerConfigSchema} from "../config/index.js";
import {JsonRunnerStateStore} from "../state/index.js";
import {ANTIGRAVITY_LOGIN_COMMAND, AntigravityHarnessAdapter} from "./adapters/providers/antigravity.js";
import {HarnessAdapterRegistry, HarnessSessionManager} from "./index.js";

const fakeAgy = fileURLToPath(new URL("../../test-fixtures/fake-agy-cli.mjs", import.meta.url));
const signInVariables = ["AGY_ADC_AUTH", "GOOGLE_APPLICATION_CREDENTIALS"] as const;
const workload = {AGY_ADC_AUTH: "true", GOOGLE_APPLICATION_CREDENTIALS: "/credentials/workload.json"};
type Frame = {type?: string; method?: string; signIn?: string};

const adapter = () => new AntigravityHarnessAdapter({deadlines: {initializeMs: 5_000, sessionMs: 5_000, cancelMs: 300},
  resolveCommand: (_provider, args) => ({executable: process.execPath, args: [fakeAgy, ...args]})});

/** Personal and workload profiles on one runner, over a fake `agy` that records the sign-in each process runs with. */
async function runner(t: {after(cleanup: () => Promise<void>): void}) {
  const inherited = signInVariables.map(name => [name, process.env[name]] as const);
  for (const name of signInVariables) delete process.env[name];
  const cwd = await mkdtemp(join(tmpdir(), "hcp-agy-authentication-"));
  const record = join(cwd, "frames.jsonl");
  await writeFile(record, "");
  const config = RunnerConfigSchema.parse({runner_id: "runner", control_plane_url: "ws://localhost:1", workspaces: [{id: "workspace", path: cwd}],
    provider_instances: [["personal", {}], ["workload", workload]].map(([id, env]) =>
      ({id, driver_kind: "antigravity", env: {FAKE_AGY_RECORD: record, ...env as object}}))});
  const managers: HarnessSessionManager[] = [];
  const manager = () => {
    const created = new HarnessSessionManager(config, {adapterRegistry: new HarnessAdapterRegistry([adapter()]),
      stateStore: new JsonRunnerStateStore(join(cwd, "state.json"))});
    managers.push(created);
    return created;
  };
  t.after(async () => {
    for (const owner of managers) await owner.close();
    for (const [name, value] of inherited) if (value !== undefined) process.env[name] = value;
    await rm(cwd, {recursive: true, force: true});
  });
  const start = (session_id: string, provider_instance_id: string, extra: Partial<HcpSessionStartPayload> = {}): HcpSessionStartPayload => ({
    session_id, provider_instance_id, workspace_id: "workspace", driver_kind: "antigravity", cwd, model_selection: {model: "gemini-4-neon"},
    sandbox_mode: "danger_full_access", approval_policy: "ask", continue_session: false, mcp_servers: [], ...extra});
  const frames = async () => (await readFile(record, "utf8")).split("\n").filter(Boolean).map(line => JSON.parse(line) as Frame);
  return {config, manager, start, frames};
}

const binding = (provider_instance_id: string, method: ProviderAuthenticationMethod): ProviderAuthenticationBinding => ({provider_instance_id, method,
  verified_subject_ref: "a".repeat(64), identity_scope: "b".repeat(64), binding_generation: "2f1b9d5e-7c1a-4e0f-9b7d-0b8f3f6d2a11"});

test("personal and workload sign-ins report why they cannot be proved, and protected starts never launch agy", async t => {
  const f = await runner(t), manager = f.manager();
  await manager.observeProviderAuthentications();
  for (const [id, method, explanation] of [["personal", "subscription", /shares one Google sign-in/], ["workload", "workload_identity", /Google Cloud identity/]] as const) {
    const observed = manager.latestProviderAuthentication(id);
    assert.equal(observed?.status === "unverified" && observed.reason, "unsupported");
    assert.match(observed?.status === "unverified" ? observed.message : "", explanation);
    const start = f.start(`protected-${id}`, id, {required_authentication: binding(id, method)});
    await assert.rejects(manager.startSession(start), {code: "provider_authentication_unsupported"});
    const provider = f.config.provider_instances.find(instance => instance.id === id)!;
    await assert.rejects(adapter().startSession({payload: start, provider}), {code: "provider_authentication_unsupported"},
      "the adapter refuses without relying on the manager");
  }
  assert.deepEqual(await f.frames(), []);
});

test("a conversation cannot gain a login requirement, also after a restart, and keeps its profile's sign-in", async t => {
  const f = await runner(t), before = f.manager();
  for (const id of ["personal", "workload"]) {
    await before.startSession(f.start(`first-${id}`, id, {continuation_group_key: `conversation-${id}`}));
    assert.equal((await before.sendTurn({session_id: `first-${id}`, turn_id: `turn-${id}`, input: "hello"})).at(-1)?.event_type, "turn.completed");
  }
  assert.deepEqual((await f.frames()).filter(frame => frame.type === "launch").map(frame => frame.signIn),
    ["machine-google-account", workload.GOOGLE_APPLICATION_CREDENTIALS], "both profiles run at once without sharing a setting");
  assert.equal(process.env.AGY_ADC_AUTH, undefined);
  await before.close();

  const after = f.manager(), launched = (await f.frames()).length;
  const resume = (id: string, extra: Partial<HcpSessionStartPayload> = {}) =>
    f.start(`second-${id}`, id, {continuation_group_key: `conversation-${id}`, continue_session: true, ...extra});
  for (const [id, method] of [["personal", "subscription"], ["workload", "workload_identity"]] as const)
    await assert.rejects(after.startSession(resume(id, {required_authentication: binding(id, method)})), {code: "provider_authentication_unsupported"});
  assert.equal((await f.frames()).length, launched, "a refused continuation reaches no process");

  await assert.rejects(after.startSession(resume("personal", {provider_instance_id: "workload"})), {code: "native_continuation_binding"}, "a conversation does not move to another profile");
  assert.equal((await f.frames()).length, launched);

  await after.startSession(resume("workload"));
  const resumed = (await f.frames()).slice(launched);
  assert.equal(resumed.find(frame => frame.type === "launch")?.signIn, workload.GOOGLE_APPLICATION_CREDENTIALS);
  assert.ok(resumed.some(frame => frame.method === "session/load"));
});

test("a changed sign-in setting stops an existing conversation from continuing", async t => {
  const f = await runner(t), before = f.manager();
  await before.startSession(f.start("first", "workload", {continuation_group_key: "conversation"}));
  assert.equal((await before.sendTurn({session_id: "first", turn_id: "turn", input: "hello"})).at(-1)?.event_type, "turn.completed");
  await before.close();
  f.config.provider_instances.find(instance => instance.id === "workload")!.env.GOOGLE_APPLICATION_CREDENTIALS = "/credentials/other.json";
  const launched = (await f.frames()).length;
  await assert.rejects(f.manager().startSession(f.start("second", "workload", {continuation_group_key: "conversation", continue_session: true})), {code: "native_continuation_binding"});
  assert.equal((await f.frames()).length, launched);
});

test("sign-in guidance matches the profile, and a flag agy would ignore is refused", async t => {
  const f = await runner(t), owner = adapter();
  const [personal, cloud] = f.config.provider_instances;
  const signedOut = await owner.probe({...personal!, env: {FAKE_AGY_MODELS_AUTH: "1"}});
  assert.equal(signedOut.loginCommand, ANTIGRAVITY_LOGIN_COMMAND);
  const missing = await owner.probe({...cloud!, env: {AGY_ADC_AUTH: "true"}});
  assert.equal(missing.status, "unauthenticated");
  assert.equal(missing.loginCommand, undefined, "signing in with Google would change the shared login and not repair this profile");
  assert.match(missing.message!, /GOOGLE_APPLICATION_CREDENTIALS/);

  const ignored = {...cloud!, env: {...workload, AGY_ADC_AUTH: "yes"}};
  assert.match((await owner.probe(ignored)).message!, /AGY_ADC_AUTH/);
  await assert.rejects(owner.startSession({payload: f.start("ignored", "workload"), provider: ignored}), {code: "antigravity_provider_configuration_invalid"});

  const fileOnly = {...cloud!, env: {GOOGLE_APPLICATION_CREDENTIALS: workload.GOOGLE_APPLICATION_CREDENTIALS}};
  assert.match((await owner.probe(fileOnly)).message!, /AGY_ADC_AUTH=true/);
  await assert.rejects(owner.startSession({payload: f.start("file-only", "workload"), provider: fileOnly}),
    {code: "antigravity_provider_configuration_invalid"});

  const unused = await owner.observeAuthentication({provider: {...personal!, env: {GOOGLE_APPLICATION_CREDENTIALS: "/credentials/workload.json"}},
    peers: [], signal: AbortSignal.timeout(1_000)});
  assert.match(unused.message, /not used for sign-in/);
});
