# @harness-control/runner

Local runner for Harness Control Protocol, with Codex, Claude Code, OpenCode, and mock adapters. Requires Node.js 22+ and an HCP-compatible application/control plane. Install and authenticate the coding agents you intend to use locally.

```sh
npx --yes @harness-control/runner@0.8.1 setup https://your-app.example/hcp/runner
```

Approve this computer in the browser that opens, then choose coding agents and add existing project folders in your app. Your saved pairing, agents and folders are reused on later setup runs.

The `setup` command installs or updates the app-pinned runner and starts a background service on macOS/Linux after browser approval. Windows stays in the terminal; `setup <url> --foreground` explicitly chooses that mode anywhere. Node.js 22+ is required.

For other commands below, use `npx --yes @harness-control/runner@0.8.1` in place of `hcp-runner` if it is not installed globally.

For the lower-level `connect` flow, to keep HCP running without a terminal, press Ctrl+C once it is connected, then run `hcp-runner service install <url>`. It registers a per-user background service (macOS LaunchAgent or Linux systemd user unit) that starts at login, restarts after a crash and logs to `~/.hcp-runner/logs/`. `hcp-runner service status|uninstall <url>` checks or removes it, and `hcp-runner update` installs a new runner version beside the current one, switches only after the service reconnects, and rolls back otherwise. While agents work, the runner keeps the computer from idle sleep. See [background service](https://github.com/qazisaad/harness-control-protocol/blob/main/docs/background-service.md).

Repeating the ordinary `connect` command while HCP is running reports that the original process is still active; it does not start another runner. Check your app for actual connection status. To restart or change setup, press Ctrl+C in the original terminal (or run `hcp-runner service uninstall <url>` for a background service), wait for it to stop, then repeat the command. After a crash, ownership is recovered automatically while preserving saved setup. An older PID lock whose owner cannot be verified produces a diagnostic instead of deleting files. Both `connect` and `run --config` enforce exclusive ownership; see [runner ownership](https://github.com/qazisaad/harness-control-protocol/blob/main/docs/runner-ownership.md).

Use your application's actual runner URL. Guided setup allows folder registration under the local filesystem root (the home drive on Windows), but adds no folders automatically. Custom roots and provider settings can be changed in the printed configuration path. Existing settings are preserved on reconnect. Credentials stay in the local credentials file; do not commit it. The runner connects outward, so the local machine needs no inbound port.

`connect` stores one installation ID in `~/.hcp-runner/identity.json` and endpoint-specific configuration under `~/.hcp-runner/connections/`. On upgrade it adopts the existing runner ID. The ID survives reconnects, package upgrades, and credential replacement; it is not a hardware fingerprint. Do not copy this directory to another computer.

Use `--config <path>` to adopt an existing configuration on first setup. Its location is remembered, so the standard command reconnects it afterward. A second configuration for the same endpoint is rejected, and only one `connect` process can use that endpoint at a time. Use `--providers codex,claude` for explicit noninteractive selection, `--no-browser` to open the printed link manually, or `--pair` to replace revoked credentials with browser approval. Control planes should match the approved account and runner ID within their environment, rotate credentials on that existing machine record, and preserve its references. Hostnames are labels, not identity.

Missing an agent? Stop HCP and run `hcp-runner providers install codex --config <printed path>` (or `claude`, `opencode`). It installs the runner's tested version into `~/.hcp-runner/providers` with your npm, without `sudo`, and points the configuration at it. `hcp-runner providers update <agent>` switches to the tested version and `hcp-runner providers status` prints each agent's version, status and sign-in command. Apps can install agents only when you list them in `provider_setup.remote_agents`; see [installing coding agents](https://github.com/qazisaad/harness-control-protocol/blob/main/docs/provider-setup.md).

Run `codex login` or `claude auth login` locally if needed (`providers status` prints the exact command for the configured copy), then restart HCP. The lower-level `pair --out runner.json` and `run --config runner.json` commands remain available for integrations that own their runner identity and configuration lifecycle.

For embedding, public modules are available at `/connection`, `/config`, `/harnesses`, `/mcp`, `/state`, `/pairing`, `/accounts` and `/control-plane-check`. Importing the package does not start a runner. See [configuration and examples](https://github.com/qazisaad/harness-control-protocol#runner-configuration), [workspace management](https://github.com/qazisaad/harness-control-protocol/blob/main/docs/workspace-management.md), and [provider support](https://github.com/qazisaad/harness-control-protocol/blob/main/docs/native-providers.md).

Capabilities vary by provider. In particular, the current Claude adapter does not implement filesystem containment; an app requesting restricted execution must reject that combination instead of widening policy.

## Check a control plane

App developers can check their server against the [control-plane lifecycle spec](https://github.com/qazisaad/harness-control-protocol/blob/main/docs/control-plane/lifecycle.md):

```sh
hcp-runner check-control-plane https://staging.example.com/hcp/runner \
  --hooks https://staging.example.com/test-hooks/ --hooks-token-env HCP_TEST_HOOKS_TOKEN
```

It pairs, connects and revokes a throwaway machine over HTTP and WebSocket only, so it works on a server written in any language. The server must expose test-only approve, decline and revoke hooks. The exit code is 0 only when all 18 checks pass.

## Account usage

Account monitoring is independent of sessions and opt-in per provider instance:

```json
{
  "id": "work-codex",
  "driver_kind": "codex",
  "account_usage": { "scope_id": "your-organization-workspace" }
}
```

This is a provider entry inside your existing runner config, not a whole config. `scope_id` is an operator assertion used when the provider does not expose organization identity. Keep it consistent across machines only for the same billing scope. Without scope/subject, identities remain host-local. `home` selects an existing provider home; no login is created or switched.

For Claude, use `driver_kind: "claude"` and explicitly set `account_usage.allow_experimental_claude: true`. The pinned SDK API is experimental; some accounts report quota data unavailable. Missing limits are never presented as zero.

```sh
hcp-runner accounts --config /absolute/path/runner.json
```

Prints one normalized JSON account snapshot without connecting to a control plane or submitting prompts. Exit success means collection completed; individual unavailable observations include reasons. Provider credentials stay local. Configure provider display names without private email addresses because labels are shared.

Applications can import `AccountUsageReader` from `@harness-control/runner/accounts`, call `read(requestId, payload)`, then `close()` in a finally block. Reads coalesce per provider, cache for 30 seconds, bound process concurrency to four, and time out each collector after 15 seconds by default. Custom collectors must stop their native resources when the signal aborts. Wire reads require an accepted authenticated connection and advertise `account_usage`; local opt-in remains authoritative.

## Build a custom harness

The `@harness-control/runner/harnesses` export provides `HarnessAdapter`, all adapter input/output types, `ProviderDriverStatus`, `HarnessAdapterRegistry`, and `HarnessSessionManager`.

Optional retained-conversation controls use `conversationOperations` and `conversationOperation`, with the public `HarnessAdapterConversationInput` type. The runner authorizes the idle binding, the adapter owns native read/rollback semantics, and local association retirement remains runner-owned. Unsupported operations fail explicitly; implementing a custom driver never requires importing Codex internals. See [architecture](../../docs/architecture.md#optional-conversation-controls).

MCP input continuation retains result-level `_meta` in the private operation record. Server deadline hints can shorten the original caller deadline; input metadata is not copied to public tool events. The client scopes incoming metadata to each transport message because SDK 2.0.0's noncomplete-result decoder omits it. This adapter leaves the wire message, negotiated transport behavior and terminal output validation unchanged. Remove the message-scope bridge when the SDK's supported result hook retains metadata itself; concurrent-response and HTTP continuation tests cover that boundary.

```ts
import { HarnessAdapterRegistry, HarnessSessionManager } from "@harness-control/runner/harnesses";
import { RunnerConnection } from "@harness-control/runner/connection";

const sessions = new HarnessSessionManager(config, {
  adapterRegistry: new HarnessAdapterRegistry([new MyHarnessAdapter()]),
});
const connection = new RunnerConnection({ config, runnerVersion, harnessSessions: sessions });
await connection.connect();
```

Implement `HarnessAdapter` and configure a provider instance whose `driver_kind` matches your adapter's `driverKind`. Advertise the capabilities your adapter implements and validate session configuration in `validateStart`. The runner owns sequencing, receipts and transport; the adapter owns provider execution and cleanup. The repository's `examples/custom-harness.ts` is a typed example, and `examples/public-sdk.mjs` exercises it through public packages and a real loopback connection.

Local capability leases bind to HCP sessions and local resources. Keep product organization, workflow, run and node attribution in your application, mapped by the session or lease ID. The built-in `connect` command is a convenience for bundled providers; custom applications compose the public classes above.

### Managed child input expiry

A server can explicitly advertise `com.prompt2agent/input-on-expiry: "cancel"` with `com.prompt2agent/input-deadline` on an input-required result. If that deadline expires while the original operation lease is still valid, the runner durably records a cancellation-only continuation and uses the original request state to collect the parent result. It never emits a human approval/input resolution for an automatic expiry. Without the explicit cancellation policy, expiry still stops the operation.

After process loss, an uncertain cancellation is fenced and never replayed; a saved terminal result can be delivered through the original native continuation. Automatic cancellation must produce a terminal result, not another input round. This does not grant permission to execute an expired child.


### Demand-driven control planes

A control plane may authorize a separate credential-bound wake subscription in
the connection-token response. The runner requests this optional capability via
`demand_supported`. P2A supplies a metadata-only Convex subscription; hashes are
scoped to wake hints and cannot mint connection tokens or claim commands. When
this channel works, five minutes without commands or active work closes the HCP
socket and suppresses reconnect. Cached warm sessions remain local. Active turns,
reviews, native work and uncertain closure keep transport online. Workflow demand
or an explicit settings refresh reconnects and rediscovers capabilities; losing
the wake channel reconnects as a fail-safe. Control planes without this optional
response retain persistent transport. Fly machine lifecycle is owned by the
control plane deployment, not this runner.

Deploy control-plane support before distributing this runner build. Local
validation of demand transport does not certify production Fly sleep/wake.
