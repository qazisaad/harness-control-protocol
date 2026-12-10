# 0.11.3

Protocol, SDK and runner are released together at 0.11.3. The wire version remains `hcp.v0`, and `protocol_schema_sha256` is unchanged (`6f6817dc92e85acf4495a6c6df334590f244f63f4673e1be5d88b32c3083cf0e`).

## Runner

- Claude can now read a session's skills when the runner limits its builtin tools. Contained sandbox modes (`read_only`, `workspace_write`) and explicit `tool_selection` pass Claude a builtin allowlist, and that list left out Claude's `Skill` tool. The skills were installed, but Claude had no way to open them. When a session has skills, the runner now adds `Skill` to a restricted allowlist. The tool-selection readback expects it, and `settings.tools.effective` still reports only the application's selection. `danger_full_access` sessions were not affected.

## Upgrade

- No control-plane change is needed. Update runners to 0.11.3.
