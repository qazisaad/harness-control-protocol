// A real runner probe. No model calls unless an explicit model and live opt-in are supplied.
import assert from "node:assert/strict";
import {randomUUID} from "node:crypto";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {HarnessSessionManager} from "@harness-control/runner/harnesses";
import {loadRunnerConfig, RunnerConfigSchema} from "@harness-control/runner/config";
import {JsonRunnerStateStore} from "@harness-control/runner/state";

const [driver, method, model] = process.argv.slice(2);
assert.ok(["codex", "claude", "antigravity"].includes(driver));
assert.ok(["subscription", "api_key", "cloud_provider", "workload_identity"].includes(method));
if (model) assert.equal(process.env.HCP_NATIVE_LIVE, "1", "Set HCP_NATIVE_LIVE=1 to spend model quota");
const root = await mkdtemp(join(tmpdir(), "hcp-binding-"));
try {
  const home = process.env.HCP_LIVE_PROFILE_HOME;
  const configPath = process.env.HCP_LIVE_RUNNER_CONFIG;
  const id = process.env.HCP_LIVE_PROFILE_ID ?? driver;
  assert.ok(!configPath || !home, "Choose a runner config or a profile home");
  const profiles = configPath ? (await loadRunnerConfig(configPath)).provider_instances.filter(p => p.driver_kind === driver)
    : [{id, driver_kind: driver, ...(home ? {home} : {})}];
  assert.ok(profiles.some(p => p.id === id), "Profile not found for this driver");
  const config = RunnerConfigSchema.parse({runner_id: "authentication-check", control_plane_url: "ws://localhost:8787",
    workspaces: [{id: "workspace", path: root}], provider_instances: profiles});
  const manager = new HarnessSessionManager(config, {stateStore: new JsonRunnerStateStore(join(root, "state.json"))});
  try {
    await manager.observeProviderAuthentications();
    const auth = manager.latestProviderAuthentication(id);
    if (auth?.status !== "observed") throw new Error(auth?.reason ?? "No profile observation");
    assert.equal(auth.binding.method, method);
    const start = {workspace_id: "workspace", provider_instance_id: id, driver_kind: driver, cwd: root,
      sandbox_mode: "workspace_write", approval_policy: "ask", continue_session: false, mcp_servers: [],
      model_selection: {model: model ?? "never-start"}, required_authentication: auth.binding};
    await assert.rejects(manager.startSession({...start, session_id: "stale",
      required_authentication: {...auth.binding, binding_generation: randomUUID()}}),
      {code: "provider_authentication_binding_changed"});
    console.log(JSON.stringify({driver, method, stale_login_rejected: true}));
    if (model) {
      const session_id = "protected";
      await manager.startSession({...start, session_id});
      for (const turn_id of ["first", "second"]) {
        let cancellation;
        const timer = setTimeout(() => {
          cancellation = manager.cancelTurn(session_id, turn_id);
          void cancellation.catch(() => {}); // Await and report the cancellation below.
        }, 120000);
        try {
          const events = await manager.sendTurn({session_id, turn_id, input: "Reply with OK. Do not use tools."});
          assert.equal(cancellation, undefined, "Protected turn timed out");
          const terminal = events.findLast(event => ["turn.completed", "turn.failed", "turn.cancelled"].includes(event.event_type));
          assert.equal(terminal?.event_type, "turn.completed");
          console.log(JSON.stringify({driver, method, turn_id, completed: true}));
        } finally {clearTimeout(timer); if (cancellation) await cancellation;}
      }
    }
  } finally {await manager.close();}
} finally {await rm(root, {recursive: true, force: true});}
