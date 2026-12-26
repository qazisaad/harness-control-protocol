# Compatibility Policy

Harness Control Protocol is pre-1.0. This document describes the intended compatibility model so consumers can track changes deliberately.

## Compatibility Surfaces

HCP has four main compatibility surfaces:

- Protocol messages: envelopes, payload schemas, event types, local action contracts, and conformance fixtures.
- Runner behavior: connection lifecycle, pairing, replay, local action enforcement, audit events, and MCP attachment handling.
- Harness adapters: Codex, Claude Code, OpenCode, and future provider-specific process/config behavior.
- Package APIs: TypeScript exports from `@harness-control/protocol` and `@harness-control/runner`.

## Protocol Compatibility

Compatible protocol changes include:

- Adding optional fields.
- Adding new event types under documented extension rules.
- Adding new conformance fixtures that clarify existing behavior.
- Tightening docs without changing parser behavior.

Breaking protocol changes include:

- Removing or renaming fields.
- Making optional fields required.
- Changing accepted enum values.
- Changing local action lease binding or approval semantics.
- Changing MCP attachment transport policy.
- Changing event terminality or replay cursor semantics.

The pre-release cursor contract changed before package publication: `host.hello` now advertises runner-owned `retained_events`, while `host.accepted.resume` carries the control plane's last durably applied sequence. Consumers must not send the old `host.hello.resume` shape.

Every breaking protocol change should update conformance fixtures and release notes.

Version 0.4.0 removes `org_id`, `workflow_id`, `run_id`, and `node_id` from local capability leases, and removes `run_id` from local action attribution, lease bindings and action events. Consumers must omit those fields and keep product attribution in their own records, mapped by HCP session or lease ID. Strict schemas reject the old fields. Session, host, provider, workspace and lease authorization bindings remain enforced. Upgrade the protocol, SDK, runner and the consuming control plane's generated schema together; the wire envelope remains `hcp.v0`.

The native-adapter update adds optional provider `execution_capabilities`. Its presence describes actual streaming, multi-turn/continuation, sandbox, and approval support; omission is unknown. Older strict parsers may reject the added field, so pre-release clients must use a matching schema/build.

The reference pairing HTTP contract now requires private exchange-secret binding, explicit pending/approved responses, and a dedicated MCP proof secret. Connection-token requests include the exported protocol schema digest. Upgrade the control plane and runner together; re-pair old development credentials. This does not change the WebSocket `hcp.v0` envelope schema. See [pairing](pairing.md).

The native Codex/Claude drivers replace the old completion-only CLI paths. Their current source supports retained continuation, multiple turns and the explicitly advertised approval policies. They reject nonempty `launch_args` and unsupported model options; Claude rejects restricted sandbox modes. `temporaryDirectoryRoot` is removed from Codex adapter options because final output files are no longer used. Optional conversation, context and portable-history contracts require matching public schemas. See [native provider support](native-providers.md) before updating a consumer. Unsupported behavior fails instead of rerunning work through an older driver.

## Runner Compatibility

### Next version

The messages `host.local_servers.updated`, `call`, `call_result` and `cancel`, and the optional field `host.accepted.local_servers`, change the generated message schema, so `protocol_schema_sha256` changes. Control planes that pin the digest must update their pin and runner install command together with their runners. A control plane that does not opt in receives none of these messages. Once a runner has `local_servers` configured, earlier runners refuse its state file, so a rollback starts with a new, empty state file. Keep the old one: it holds the outcomes of recent calls. A runner without local servers saves nothing new. See [local servers](local-servers.md).

The messages `host.local_servers.subscribe`, `events` and `events_committed`, the optional field `host.accepted.local_server_events`, and the fields `events` and `rejected_subscriptions` of a local server are part of the same schema change. A control plane receives them only after it opts in to events, separately from local servers. The owner has to list each event in `allowed_events`; none is allowed by default. Subscriptions and waiting events are saved in the same state file, so the rollback rule above holds for them too: events that were not confirmed stay behind in the old file.

A runner now ends a connection on which nothing arrives for two heartbeat intervals although it sent WebSocket pings, and connects again. Control planes must answer WebSocket pings, as every standard WebSocket server does.

### 0.13.0

New optional fields `host.accepted.provider_authentication`, provider snapshot `authentication`, `harness.session.start.required_authentication` and `session.configured.provider_authentication` change the generated message schema, so `protocol_schema_sha256` changes. Control planes that pin the digest must update their pin and runner install command together with their runners. Snapshots carry the new field only after the control plane opts in. Strict older runners reject a start with the new requirement; they never run it without one. Once a runner stores a binding, earlier runners refuse its state file, so stop using protected sessions and keep that file before a rollback. See [provider login binding](provider-authentication.md).

### 0.12.0

Use `setup <url> --connection <32 lowercase hex digits>` to run independent connections to one server. Use the same key for connect, service install, status and uninstall. Each gets a separate service, configuration, state and credential on the shared runtime. Unkeyed commands keep the existing installation. The runner ID ends in `.hcp-<key>` for keyed connections. The key is public routing metadata, never authorization. No wire schema changes.

### 0.11.4

Runner-only fix: a restarted runner closes sessions its previous process left open when the control plane asks about them. The wire contract and `protocol_schema_sha256` are unchanged, so 0.11.1 to 0.11.4 runners and control planes interoperate. See [release-0.11.4.md](releases/release-0.11.4.md).

### 0.11.3

Runner-only fix: Claude sessions with session skills can load them when the runner restricts Claude's builtin tools. The wire contract and `protocol_schema_sha256` are unchanged, so 0.11.1 to 0.11.3 runners and control planes interoperate. See [release-0.11.3.md](releases/release-0.11.3.md).

### 0.11.2

Runner-only fix: the demand socket is kept alive with pings and replaced when a pong is missed. The wire contract and `protocol_schema_sha256` are unchanged, so 0.11.1 and 0.11.2 runners and control planes interoperate. See [release-0.11.2.md](releases/release-0.11.2.md).

### 0.11.1

The new optional `skills` start field and the `execution_capabilities.session_skills` flag change the generated message schema, so `protocol_schema_sha256` changes to `6f6817dc92e85acf4495a6c6df334590f244f63f4673e1be5d88b32c3083cf0e`. Control planes that pin the digest must update their pin and runner install command to 0.11.1 together with their runners; strict 0.11.0 parsers reject the new field. See [release-0.11.1.md](releases/release-0.11.1.md).

### 0.11.0

Breaking. Start `instructions` changes from native roles (`{system?, developer?}` or a plain string) to `{text, placement}`, and the capability `instruction_roles` is replaced by `instruction_placements` (`append`, `replace`). `append` adds the text to the harness's native base prompt; `replace` makes it the entire native base/system prompt. Strict 0.10.x parsers reject the new shape and 0.11.0 parsers reject the old one, so `protocol_schema_sha256` changes to `65b30df18ab790b400c91f30943e014b1f9b9d0587ad9ca109cce3b7b8b2b43c` and control planes must move their pin, generated schema and runner install command to 0.11.0 together with their runners. An unadvertised placement fails with `instruction_placement_unsupported`, which replaces `instruction_role_unsupported` and `instructions_unsupported`. Placement is part of the continuation binding, so conversations retained with old-shape instructions must be restarted. The release also adds `host.events.committed` and the `committed_event_cursor` hello capability. See [release-0.11.0.md](releases/release-0.11.0.md).

### 0.7.1

The new optional `output_schema` request field on `harness.session.start.first_turn` and `harness.turn.send`, along with `execution_capabilities.structured_output`, change the generated message schema, so `protocol_schema_sha256` changes. Control planes that pin the digest must update their pin and runner install command to 0.7.1 together with their runners. See [release-0.7.1.md](releases/release-0.7.1.md).

### 0.7.0

The new `native.conversation.replaced` event, `final_output.prompt_dropped`, the `machine_health` heartbeat field and `host.accepted.machine_health_interval_seconds` change the generated message schema, so `protocol_schema_sha256` changes. Control planes that pin the digest must update their pin and runner install command to 0.7.0 together with their runners; strict 0.6.x parsers reject the new event type and fields. Machine health is sent only after the control plane opts in. See [release-0.7.0.md](releases/release-0.7.0.md).

### 0.6.0

New `host.providers.setup.request` and `host.providers.setup.result` message types, the optional capability field `provider_setup` and the optional `auth.login_command` change the generated message schema, so `protocol_schema_sha256` changes. Control planes that pin the digest must update their pin and runner install command to 0.6.0 together with their runners; strict 0.5.x parsers reject the new types and fields. Remote agent setup is off unless the machine's user lists agents in `provider_setup.remote_agents`. See [installing coding agents](provider-setup.md) and [release-0.6.0.md](releases/release-0.6.0.md).

### 0.5.4

The zod upgrade changes the generated message schema, so `protocol_schema_sha256` changes and pinned control planes must move to 0.5.4 together with their runners. Timestamps now require seconds; unions of plain types are written as type lists with the same meaning. See [release-0.5.4.md](releases/release-0.5.4.md).

### 0.5.3

The WebSocket message schema is unchanged, so `protocol_schema_sha256` matches 0.5.2 and control planes pinned to 0.5.2 admit 0.5.3 runners. Claude now advertises `read_only` and `workspace_write` and enforces them with its OS shell sandbox. In those modes its Write, Edit, NotebookEdit and sub-agent tools are unavailable, so apps that relied on Claude rejecting contained modes must now expect them to run. Claude models mark the account default with `is_default`. The pairing HTTP contract is newly exported as `pairing.schema.json`; it describes existing behaviour and changes nothing on the wire. See [release-0.5.3.md](releases/release-0.5.3.md).

### 0.5.1

Upgrade protocol, SDK, runner and the consumer's generated schema together. Older strict parsers reject workspace `git`, preflight `expected_root_commit`/`root_commit` and the profile field `writable_roots_enforcement`. Workspace preflight is now enforced instead of refused, so a consumer that sent expectations must be ready for `workspace_preflight_failed`. Claude interactive now accepts permission-scoped `writable_roots` under `danger_full_access`; consumers must present this as native permission scope, not OS containment. See [release-0.5.1.md](releases/release-0.5.1.md).

### 0.5.0 migration candidate

Upgrade protocol, SDK, runner and the consuming control plane's generated schema together. The envelope remains `hcp.v0`; strict older parsers reject the new known `native.execution.admitted` event and new capability/result/event data fields, including optional native part and request identity. Pairing continues to compare the exported schema digest. This candidate has not been published.

Native work history results now require `owner_status`, separating live and retained reads. Retained inspection does not restore an execution owner. Child fork and terminal reconciliation require explicit capabilities, unchanged revision/custody and durable command receipts. Unknown session closure remains fenced across restart. New private custody, root admission and configuration authority fields are optional on old state; missing evidence cannot authorize new recovery or catalog replacement.

`turn.started` remains application admission. Consumers needing native checkpoint boundaries must use `native.execution.admitted`; multiple native executions can belong to one application turn. `session.configured.native_reference` is emitted only with native conversation readiness. An absent reference is unavailable.

Explicit MCP catalog transitions retain non-tool authority and require exact native registry readback. `approval_reviewer: "native_auto"` is capability-gated and confirmed through native policy/settings. Codex service-tier selection preserves the effective native value, including `fast` → `priority` and clearing → `default`. Task progress counters are native work observations, not additional billed conversation usage.

Compatible runner changes include:

- Stronger validation that rejects previously invalid or unsafe inputs.
- More complete redaction of paths, tokens, arguments, outputs, and errors.
- Additional events that do not replace existing required events.
- Process-local provider configuration hardening.

Breaking runner changes include:

- Changing CLI flags or config file shape.
- Mutating persistent provider config where previous behavior was process-local.
- Changing local action output shapes.
- Removing supported adapters.
- Changing workspace containment rules in a way that affects valid existing configurations.

## MCP Compatibility

Current supported MCP attachment transports:

- `streamable_http`
- `runner_stdio_profile`, which references executable configuration owned by the local runner

Current unsupported transport from backend payloads:

- `stdio`

Backend-supplied stdio command/args are intentionally rejected. Named profile references may select local runner configuration, but cannot override command paths, args, environment, or working directory policy.

### Managed MCP review recovery

The runner retains modern URL elicitation without inventing a legacy `elicitationId`; responses bind to the pending request-map key. HTTP and HTTPS URLs are presented for user completion, followed by accept, decline or cancel. URL responses cannot contain form values. Both legacy and modern URL requests use the same persisted operation and deadline as form input. Sampling and roots input remain unsupported in the managed UI.

Codex managed MCP review uses the existing runner state file and standard HCP approval messages. The control plane must support exact-call grants and atomic child-effect claims before admitting review-required attachments. Other drivers do not inherit this capability.

Native probes passed against `codex-cli 0.153.4`, including process loss before a decision, after result persistence, and after native result insertion. The native item-list API omits injected response items. The adapter therefore checks the native-owned JSONL path returned by `thread/read` before inserting a saved result. It validates thread, call, arguments and result; partial, changed or oversized history fails closed. The disk path/format is an unstable native dependency that must be reverified on upgrades. Replace it when the native API provides equivalent idempotent insertion or complete response-item reads.

A dispatch-intent record without a saved result is unknown and never automatically retried. A saved result can resume the native model without another MCP call. Cancellation prevents native continuation even when an already dispatched result arrives. These probes use a local model and read-only callback fixture; they do not certify a deployed control-plane/HTTP/workflow integration.

## Package Compatibility

Public package imports should use:

```ts
import { HCP_VERSION } from "@harness-control/protocol";
```

The old `@hcp-runner/*` scope is not a published compatibility target. It was replaced before public package release.

## Deprecation Practice

Before 1.0, prefer direct cleanup over long compatibility shims when the affected surface has not been published.

After 1.0, deprecations should include:

- A documented replacement.
- A warning period when practical.
- Conformance coverage for both old and new behavior during the transition.
- A release note naming the removal version.
