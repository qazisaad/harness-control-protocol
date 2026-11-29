# 0.7.1

Protocol, SDK and runner are released together at 0.7.1. The wire version remains `hcp.v0`. This release adds optional structured-output request fields and a provider capability flag, so **`protocol_schema_sha256` changes**.

## Protocol

- New optional `output_schema` (bounded 64 KiB JSON Schema with `type: "object"` root) on `harness.session.start.first_turn` and `harness.turn.send`. Disallowed with `mode: "plan"`, `action: "compact"`, or `goal.action: "resume"` in both Zod and the generated JSON Schema.
- New optional `execution_capabilities.structured_output` boolean capability flag (`true` on Codex and Claude; `false` on OpenCode and ACP).

## Runner

- `HarnessSessionManager` forwards `first_turn.output_schema` and `sendTurn.output_schema` and fails closed with `structured_output_unsupported` when the selected adapter does not declare native structured output.
- Codex forwards `outputSchema` on app-server `turn/start`, parses the returned JSON text into `final_output.structured_output`, and fails closed with `structured_output_invalid` / `structured_output_missing` on invalid or missing output.
- Claude (isolated and interactive) forwards `outputFormat: { type: "json_schema", schema }` to the Claude Agent SDK, returns `result.structured_output`, maps retry exhaustion to `structured_output_failed`, fails closed with `structured_output_missing` if omitted, and rejects changing `output_schema` on an already-open interactive session with `output_schema_change_unsupported`.

## Upgrade together

- `protocol_schema_sha256` is now `438a373e608f6376c13968deedc4878d558b930fd8531bf2ef62bfac931ba84c`. A control plane that pins the digest must move its pin and its runner install command to 0.7.1 in one release.
