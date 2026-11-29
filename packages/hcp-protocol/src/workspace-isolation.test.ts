import assert from "node:assert/strict";
import test from "node:test";

import {
  hcpSessionStartPayloadSchema,
  hcpSessionStopPayloadSchema,
  harnessWorkspaceIsolationSchema,
} from "./index.js";

const baseStart = {
  session_id: "sess-1",
  workspace_id: "ws-1",
  provider_instance_id: "codex-1",
  driver_kind: "codex",
  cwd: "/repo",
  sandbox_mode: "workspace_write" as const,
  approval_policy: "full_access" as const,
  continue_session: false,
  model_selection: { model: "gpt-5" },
  mcp_servers: [],
};

test("workspace_isolation validates git_worktree fields and rejects unsafe keys or base_ref", () => {
  const parsed = harnessWorkspaceIsolationSchema.parse({
    mode: "git_worktree",
    worktree_key: "thread-1:node-coder",
    base_ref: "main",
    cleanup: "retain",
  });
  assert.equal(parsed.mode, "git_worktree");
  assert.equal(parsed.worktree_key, "thread-1:node-coder");

  assert.throws(() =>
    harnessWorkspaceIsolationSchema.parse({
      mode: "git_worktree",
      worktree_key: "../escape",
    }),
  );
  assert.throws(() =>
    harnessWorkspaceIsolationSchema.parse({
      mode: "git_worktree",
      worktree_key: "ok-key",
      base_ref: "--force",
    }),
  );
});

test("session.start rejects delete_on_exit when continuation_group_key is set", () => {
  assert.doesNotThrow(() =>
    hcpSessionStartPayloadSchema.parse({
      ...baseStart,
      continuation_group_key: "chat-1",
      workspace_isolation: { mode: "git_worktree", worktree_key: "chat-1", cleanup: "retain" },
    }),
  );

  assert.doesNotThrow(() =>
    hcpSessionStartPayloadSchema.parse({
      ...baseStart,
      workspace_isolation: { mode: "git_worktree", worktree_key: "inv-1", cleanup: "delete_on_exit" },
    }),
  );

  assert.throws(
    () =>
      hcpSessionStartPayloadSchema.parse({
        ...baseStart,
        continuation_group_key: "chat-1",
        workspace_isolation: { mode: "git_worktree", worktree_key: "chat-1", cleanup: "delete_on_exit" },
      }),
    /delete_on_exit/,
  );
});

test("session.stop accepts optional cleanup_worktree flag", () => {
  const parsed = hcpSessionStopPayloadSchema.parse({
    session_id: "sess-1",
    reason: "reset",
    cleanup_worktree: true,
  });
  assert.equal(parsed.cleanup_worktree, true);
});
