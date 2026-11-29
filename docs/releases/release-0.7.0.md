# 0.7.0

Protocol, SDK and runner are released together at 0.7.0. The wire version remains `hcp.v0`. This release adds an event type and optional fields, so **`protocol_schema_sha256` changes**.

## Protocol

- New `native.conversation.replaced` event (`reason`, `previous_native_reference`, `native_reference`, `seed {fidelity, source, message_count, omitted_item_count}`). The runner emits it once when it replaces a native conversation whose history the provider can no longer continue, before retrying the same turn on the new conversation. See [unusable native history](../native-providers.md#unusable-native-history).
- Turn failures caused by unusable history carry `error.code: "native_history_unusable"` with typed `details` (`reason`, `native_reference`, `recovery: "fresh_native_conversation"`).
- `final_output.prompt_dropped: true` on a cancelled or failed turn means the native agent never recorded the user's prompt; the control plane can carry that prompt into the next turn. A completed turn cannot carry the flag.
- Machine health: the runner advertises the `machine_health` capability; `host.accepted.machine_health_interval_seconds` (60–86400) opts in, and heartbeats then carry `machine_health {sampled_at, cpu?, memory, disks, conditions}` with `status: "degraded"` while a condition (`memory_low`, `disk_low`) is present. See [machine health](../background-service.md#machine-health).

## Runner

- Automatic in-turn recovery of unusable native history for Codex and Claude's turn-by-turn profile, bounded to one replacement per failure cause per turn and proven by a durable receipt.
- Dropped-prompt tracking for Codex and Claude.
- Codex app-server request deadlines and a shared native turn watchdog end silent or endlessly retrying turns.
- Codex threads start with concurrent reasoning summaries.
- `hcp-runner service install|status|uninstall` runs the runner as a background service with safe updates and keep-awake while work runs. See [background service](../background-service.md).
- One `driver_kind: "acp"` driver for local agents that speak the Agent Client Protocol. See [ACP agents](../native-providers.md#acp-agents).

## Upgrade together

- `protocol_schema_sha256` is now `34f4c350a2f6d6dd1131112730324c55ac486d52fab1979fdc5ff66e1b463cf4`. A control plane that pins the digest must move its pin and its runner install command to 0.7.0 in one release.
- Strict 0.6.x parsers reject the new event type and fields. Control planes that validate heartbeats strictly receive `machine_health` only after they opt in.

## Verification

Recorded on macOS arm64 (29 November 2026): `npm run check` clean; `npm run release:check` passed (1,170 workspace tests, 0 failures, 4 opt-in skips; packed packages, public JSON contracts and consumer checks).
