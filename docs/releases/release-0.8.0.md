# Release 0.8.0

## Summary

Adds first-class runner-managed ephemeral git worktree isolation for parallel and isolated harness sessions:

- **Protocol (`@harness-control/protocol@0.8.0`):**
  - Added optional `workspace_isolation` (`{ mode: "git_worktree", worktree_key, base_ref?, cleanup?: "retain" | "delete_on_exit" }`) to `harness.session.start`, rejecting `cleanup: "delete_on_exit"` combined with `continuation_group_key`.
  - Added optional `cleanup_worktree?: boolean` to `harness.session.stop`.
  - Added optional `workspace_isolation` metadata to `session.started` event payloads.
- **Runner (`@harness-control/runner@0.8.0`):**
  - Advertises `"workspace_isolation_git_worktree"` in `host.hello` capabilities.
  - Manages deterministic git worktrees per `(workspace_id, worktree_key)` under `<runner_home>/worktrees`, supporting parallel isolated sessions on the same repository, re-attaching retained worktrees across warm restarts, and cleaning up on `delete_on_exit` or `cleanup_worktree: true`.
