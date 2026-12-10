# 0.11.1

Protocol, SDK and runner are released together at 0.11.1. The wire version remains `hcp.v0`. This release adds optional session skills and a provider capability flag, so **`protocol_schema_sha256` changes**.

## Protocol

- New optional `skills` on `harness.session.start`: named skill directories, each with a `SKILL.md` and its files as canonical base64. Names are lowercase letters, digits and hyphens; paths are relative POSIX paths without dot segments; names and paths are unique. The decoded total is at most `HARNESS_SESSION_SKILLS_MAX_BYTES` (512 KiB).
- New optional `execution_capabilities.session_skills` capability flag (`true` on Claude only).

## Runner

- A start with skills fails with `session_skills_unsupported` before acquiring resources when the adapter does not advertise the capability.
- The runner writes the skills as the local plugin `hcp-session-skills` in a fresh directory under `session-skills/<state file name>` beside its state file, removes it when the session stops or its start fails, and clears that root when the runner starts.
- Claude (interactive and isolated) loads the plugin with the Agent SDK `plugins` option. Initialization must report exactly that plugin at that path, plus bundled builtins, or the start fails closed. The model sees each skill as `hcp-session-skills:<name>`.
- Codex and OpenCode do not advertise session skills.

## Upgrade together

- `protocol_schema_sha256` is now `6f6817dc92e85acf4495a6c6df334590f244f63f4673e1be5d88b32c3083cf0e`. A control plane that pins the digest must move its pin and its runner install command to 0.11.1 in one release, and send `skills` only to runners that advertise `session_skills`.
