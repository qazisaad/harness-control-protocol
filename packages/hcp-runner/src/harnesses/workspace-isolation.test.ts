import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtemp, readFile, realpath, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { HarnessSessionManager } from "./index.js";
import { HarnessAdapterRegistry, type HarnessAdapter, type HarnessAdapterStartInput } from "./adapters.js";
import type { RunnerConfig } from "../config/index.js";

function createGitRepo(dir: string): void {
  execFileSync("git", ["init", "-q"], { cwd: dir });
  execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: dir });
  execFileSync("git", ["config", "user.name", "Test User"], { cwd: dir });
  execFileSync("git", ["commit", "--allow-empty", "-m", "init"], { cwd: dir });
}

function makeFixture(repoPath: string, worktreeRoot: string) {
  const startedCwds: string[] = [];
  const adapter: HarnessAdapter = {
    driverKind: "fixture",
    async probe() {
      return { driver_kind: "fixture", installed: true, available: true, models: [] };
    },
    async validateStart() {},
    async startSession(input: HarnessAdapterStartInput) {
      startedCwds.push(input.payload.cwd);
      return { adapter_session_id: input.payload.session_id };
    },
    async sendTurn() {
      return [{event_type: "turn.completed", data: {status: "completed", final_output: {exit_reason: "completed"}}}];
    },
    async cancelTurn() {
      return [];
    },
    async stopSession() {
      return [];
    },
  };
  const registry = new HarnessAdapterRegistry([adapter]);
  const config: RunnerConfig = {
    runner_id: "runner-1",
    control_plane_url: "wss://control.example.test",
    workspaces: [{ id: "ws-1", path: repoPath }],
    provider_instances: [
      {
        id: "fixture-1",
        driver_kind: "fixture",
        enabled: true,
        launch_args: [],
        env: {},
        models: [],
        hidden_models: [],
        model_order: [],
        favorite_models: [],
        local_capabilities: ["filesystem", "git", "shell"],
      },
    ],
    local_servers: [],
    mcp_stdio_profiles: [],
    local_capabilities: [
      { id: "filesystem", status: "available", scopes: ["workspace_read", "workspace_write"], approval_required: false },
      { id: "git", status: "available", scopes: ["workspace_read"], approval_required: false },
      { id: "shell", status: "available", scopes: ["workspace"], approval_required: true },
    ],
  };
  const manager = new HarnessSessionManager(config, {
    hostId: "host-1",
    adapterRegistry: registry,
    worktreeRoot,
  });
  return { manager, startedCwds };
}

test("parallel git_worktree sessions get distinct isolated directories, retain edits across restarts, and clean up on request", async () => {
  const root = await mkdtemp(join(tmpdir(), "hcp-worktree-test-"));
  const repoDir = join(root, "repo");
  const worktreesDir = join(root, "worktrees");
  try {
    await mkdtemp(join(root, "pad-"));
    execFileSync("mkdir", ["-p", repoDir]);
    createGitRepo(repoDir);
    await writeFile(join(repoDir, "README.md"), "base\n", "utf8");
    execFileSync("git", ["add", "README.md"], { cwd: repoDir });
    execFileSync("git", ["commit", "-q", "-m", "add readme"], { cwd: repoDir });

    const { manager, startedCwds } = makeFixture(repoDir, worktreesDir);

    const startPayload = (sessionId: string, worktreeKey: string, cleanup: "retain" | "delete_on_exit") => ({
      session_id: sessionId,
      workspace_id: "ws-1",
      provider_instance_id: "fixture-1",
      driver_kind: "fixture",
      cwd: repoDir,
      sandbox_mode: "workspace_write" as const,
      approval_policy: "full_access" as const,
      continue_session: false,
      model_selection: { model: "fixture" },
      mcp_servers: [],
      workspace_isolation: { mode: "git_worktree" as const, worktree_key: worktreeKey, cleanup },
    });

    // Two concurrent sessions on the same workspace get isolated worktrees.
    const [eventsA, eventsB] = await Promise.all([
      manager.startSession(startPayload("sess-a", "node-a", "retain")),
      manager.startSession(startPayload("sess-b", "node-b", "delete_on_exit")),
    ]);

    const startedA = eventsA.find((e) => e.event_type === "session.started");
    const startedB = eventsB.find((e) => e.event_type === "session.started");
    assert.ok(startedA && startedB);
    const cwdA = String((startedA.data as { cwd?: string }).cwd);
    const cwdB = String((startedB.data as { cwd?: string }).cwd);
    const canonicalRepo = await realpath(repoDir);
    assert.notEqual(cwdA, canonicalRepo);
    assert.notEqual(cwdB, canonicalRepo);
    assert.notEqual(cwdA, cwdB);
    assert.equal(startedCwds.includes(cwdA), true);
    assert.equal(startedCwds.includes(cwdB), true);

    const initial = eventsA.find(e => e.event_type === "extension.worktree.git");
    assert.ok(initial);
    assert.ok(initial.data.fields && typeof initial.data.fields === "object" && !("branch" in initial.data.fields));
    assert.partialDeepStrictEqual(initial.data.fields, {
      head_commit: execFileSync("git", ["rev-parse", "HEAD"], {cwd: repoDir, encoding: "utf8"}).trim(), dirty: false,
    });
    await writeFile(join(cwdA, "local.txt"), "untracked");
    execFileSync("git", ["switch", "-c", "feature/observed"], {cwd: cwdA});
    const result = await manager.sendTurn({session_id: "sess-a", turn_id: "turn-a", input: "inspect"});
    assert.partialDeepStrictEqual(result.find(e => e.event_type === "extension.worktree.git")?.data, {fields: {branch: "feature/observed", dirty: true}});

    // Edits in worktree A do not leak to worktree B or source repo.
    await writeFile(join(cwdA, "README.md"), "edited-by-a\n", "utf8");
    assert.equal(await readFile(join(cwdB, "README.md"), "utf8"), "base\n");
    assert.equal(await readFile(join(repoDir, "README.md"), "utf8"), "base\n");

    // Stopping sess-b (delete_on_exit) removes its worktree; stopping sess-a (retain) keeps it.
    await manager.stopSession("sess-b", "done");
    await assert.rejects(stat(cwdB));

    await manager.stopSession("sess-a", "idle");
    assert.equal(await readFile(join(cwdA, "README.md"), "utf8"), "edited-by-a\n");

    // Restarting with the same worktree_key re-attaches the exact same cwd with edits intact.
    const eventsA2 = await manager.startSession(startPayload("sess-a-2", "node-a", "retain"));
    const startedA2 = eventsA2.find((e) => e.event_type === "session.started");
    assert.equal((startedA2?.data as { cwd?: string } | undefined)?.cwd, cwdA);
    assert.equal(await readFile(join(cwdA, "README.md"), "utf8"), "edited-by-a\n");

    // Stopping with cleanupWorktree: true deletes the retained worktree cleanly.
    await manager.stopSession("sess-a-2", "reset", { cleanupWorktree: true });
    await assert.rejects(stat(cwdA));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test("git_worktree isolation fails explicitly on non-git workspace", async () => {
  const root = await mkdtemp(join(tmpdir(), "hcp-worktree-nongit-"));
  const plainDir = join(root, "plain");
  const worktreesDir = join(root, "worktrees");
  try {
    execFileSync("mkdir", ["-p", plainDir]);
    const { manager } = makeFixture(plainDir, worktreesDir);
    await assert.rejects(
      manager.startSession({
        session_id: "sess-plain",
        workspace_id: "ws-1",
        provider_instance_id: "fixture-1",
        driver_kind: "fixture",
        cwd: plainDir,
        sandbox_mode: "workspace_write",
        approval_policy: "full_access",
        continue_session: false,
        model_selection: { model: "fixture" },
        mcp_servers: [],
        workspace_isolation: { mode: "git_worktree", worktree_key: "key-1", cleanup: "delete_on_exit" },
      }),
      /git repository/i,
    );
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
