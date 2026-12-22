import assert from "node:assert/strict";
import {mkdtemp, realpath, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import type {HcpHarnessEventPayload} from "@harness-control/protocol";
import {RunnerConfigSchema} from "../config/index.js";
import {MemoryRunnerStateStore} from "../state/index.js";
import {HarnessAdapterError} from "./adapters.js";
import {HarnessSessionManager} from "./index.js";

/** Speaks Claude's stream protocol and, like Claude, exits when its input closes. FRAME arrives before `init`. */
const fixture = String.raw`
import {createInterface} from "node:readline";
const send = value => process.stdout.write(JSON.stringify(value) + "\n");
const session_id = process.argv.find(value => value.startsWith("--session-id="))?.slice(13) ?? process.argv[process.argv.indexOf("--session-id") + 1];
const input = createInterface({input: process.stdin});
input.on("line", line => {
  const request = JSON.parse(line);
  if (request.type === "control_request") return send({type: "control_response", response: {subtype: "success", request_id: request.request_id, response: {}}});
  if (request.type !== "user") return;
  send({session_id, ...JSON.parse(process.env.FRAME)});
  send({type: "system", subtype: "init", session_id, cwd: process.cwd(), permissionMode: "default", mcp_servers: [], plugins: [], tools: [], apiKeySource: "none"});
  send({...JSON.parse(process.env.FRAME), session_id});
  send({type: "result", subtype: "success", is_error: false, result: "done", session_id, user_message_uuids: [request.uuid], modelUsage: {}});
});
input.on("close", () => process.exit(1));
`;

async function firstTurn(frame: object): Promise<HcpHarnessEventPayload[]> {
  const cwd = await realpath(await mkdtemp(join(tmpdir(), "hcp-claude-startup-"))), executable = join(cwd, "claude.mjs");
  await writeFile(executable, fixture);
  const manager = new HarnessSessionManager(RunnerConfigSchema.parse({runner_id: "runner", control_plane_url: "ws://localhost:8787",
    workspaces: [{id: "workspace", path: cwd}],
    provider_instances: [{id: "claude", driver_kind: "claude", executable_path: executable, home: cwd, env: {FRAME: JSON.stringify(frame)}}]}),
  {stateStore: new MemoryRunnerStateStore()});
  const events: HcpHarnessEventPayload[] = [];
  manager.subscribeEvents(event => {events.push(event);});
  try {
    await manager.startSession({session_id: "session", workspace_id: "workspace", provider_instance_id: "claude", driver_kind: "claude", cwd,
      sandbox_mode: "danger_full_access", approval_policy: "ask", continue_session: false, model_selection: {model: "sonnet"}, mcp_servers: [],
      execution_profile: "interactive"});
    await manager.sendTurn({session_id: "session", turn_id: "turn", input: "hello"});
    return events;
  } finally {
    // A lost owner keeps its lease on purpose: what its turn did is unknown.
    await manager.close().catch((error: unknown) => {if (!(error instanceof HarnessAdapterError && error.code === "native_work_shutdown_unknown")) throw error;});
    await rm(cwd, {recursive: true, force: true});
  }
}
const failure = (events: HcpHarnessEventPayload[]) =>
  (events.find(event => event.event_type === "turn.failed")?.data as {error?: {code: string; message: string}} | undefined)?.error;

test("a redraw notice before Claude's initialization proof does not end an interactive session", {timeout: 30_000}, async () => {
  const events = await firstTurn({type: "system", subtype: "ui_invalidate", event: "ui.render"});
  assert.equal(failure(events), undefined);
  assert.equal(events.some(event => event.event_type === "turn.completed"), true);
});

test("a redraw notice of another native session is refused", {timeout: 30_000}, async () => {
  assert.equal(failure(await firstTurn({type: "system", subtype: "ui_invalidate", event: "ui.render", session_id: "another"}))?.code, "native_continuation_binding");
});

test("any other message before the initialization proof is refused and named, not reported as a process exit", {timeout: 30_000}, async () => {
  const refused = failure(await firstTurn({type: "system", subtype: "future_notice"}));
  assert.equal(refused?.code, "native_continuation_binding");
  assert.match(refused?.message ?? "", /system\/future_notice/);
});
