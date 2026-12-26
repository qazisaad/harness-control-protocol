import assert from "node:assert/strict";
import {existsSync, readFileSync, readdirSync} from "node:fs";
import {mkdtemp, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import type {HcpSessionStartPayload} from "@harness-control/protocol";
import type {RunnerConfig} from "../config/index.js";
import {HarnessAdapterRegistry, type HarnessAdapter} from "./adapters.js";
import {HarnessSessionManager} from "./index.js";

const skills = [{name: "demo-abc12345", files: [{path: "SKILL.md",
  content_base64: Buffer.from("---\nname: demo-abc12345\ndescription: Demo\n---\nBody").toString("base64")}]}];

function config(root: string): RunnerConfig {
  return {runner_id: "runner-skills-test", local_servers: [], mcp_stdio_profiles: [], host_id: "host", control_plane_url: "ws://127.0.0.1:8787",
    state_path: join(root, "state.json"), workspaces: [{id: "repo", path: root}], local_capabilities: [],
    provider_instances: [{id: "mock-provider", driver_kind: "mock", enabled: true, launch_args: [], env: {}, models: [],
      hidden_models: [], model_order: [], favorite_models: [], local_capabilities: []}]};
}

const start = (root: string, session_id: string): HcpSessionStartPayload => ({session_id, workspace_id: "repo",
  provider_instance_id: "mock-provider", driver_kind: "mock", cwd: root, sandbox_mode: "workspace_write", approval_policy: "ask",
  continue_session: false, model_selection: {model: "mock"}, mcp_servers: [], skills});

function adapter(options: {sessionSkills: boolean; failStart?: boolean; seen: string[]}): HarnessAdapter {
  return {
    driverKind: "mock", ...(options.sessionSkills ? {sessionSkills: true as const} : {}),
    async probe() {return {provider_instance_id: "mock-provider", driver_kind: "mock", installed: true, available: true, status: "ready", models: []};},
    async validateStart() {},
    async startSession(input) {
      if (input.sessionSkillsDirectory) options.seen.push(input.sessionSkillsDirectory);
      if (options.failStart) throw new Error("native start failed");
      return {adapter_session_id: input.payload.session_id};
    },
    async sendTurn() {return [];},
    async cancelTurn() {return [];},
    async stopSession() {return [];},
  };
}

test("an adapter without session skills refuses them before acquiring resources", async () => {
  const root = await mkdtemp(join(tmpdir(), "hcp-skills-life-"));
  try {
    const seen: string[] = [];
    const manager = new HarnessSessionManager(config(root), {adapterRegistry: new HarnessAdapterRegistry([adapter({sessionSkills: false, seen})])});
    await assert.rejects(manager.startSession(start(root, "refused")), /cannot install session skills/);
    assert.deepEqual(seen, []);
    assert.deepEqual(readdirSync(join(root, "session-skills", "state")), []);
  } finally {await rm(root, {recursive: true, force: true});}
});

test("session skills live exactly as long as their session", async () => {
  const root = await mkdtemp(join(tmpdir(), "hcp-skills-life-"));
  try {
    const seen: string[] = [];
    const manager = new HarnessSessionManager(config(root), {adapterRegistry: new HarnessAdapterRegistry([adapter({sessionSkills: true, seen})])});
    await manager.startSession(start(root, "owned"));
    assert.equal(seen.length, 1);
    assert.match(readFileSync(join(seen[0]!, "skills/demo-abc12345/SKILL.md"), "utf8"), /name: demo-abc12345/);
    await manager.stopSession("owned", "done");
    assert.equal(existsSync(seen[0]!), false);
  } finally {await rm(root, {recursive: true, force: true});}
});

test("a failed native start removes the session's skills", async () => {
  const root = await mkdtemp(join(tmpdir(), "hcp-skills-life-"));
  try {
    const seen: string[] = [];
    const manager = new HarnessSessionManager(config(root), {adapterRegistry: new HarnessAdapterRegistry([adapter({sessionSkills: true, failStart: true, seen})])});
    await assert.rejects(manager.startSession(start(root, "failed")));
    assert.equal(seen.length, 1);
    assert.equal(existsSync(seen[0]!), false);
  } finally {await rm(root, {recursive: true, force: true});}
});
