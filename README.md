# Harness Control Protocol (HCP)

[![License: Apache-2.0](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178c6.svg)](https://www.typescriptlang.org/)
[![Protocol](https://img.shields.io/badge/protocol-hcp.v0-orange.svg)](packages/hcp-protocol)

Open-source protocol and local runner for connecting hosted harnesses to local developer tools.
New in 0.16.0: [local servers](docs/local-servers.md) keep MCP servers running on your computer, so an app can call their tools and receive their events.
See [team setup](docs/releases/release-0.15.2.md) to connect a separate Docker or dedicated runner with organization API keys.

HCP connects hosted apps, workflow systems, and local coding-agent harnesses through an outbound WebSocket connection. The control plane can start sessions, send turns, attach short-lived MCP servers, and receive normalized runtime events without requiring inbound network access to the user's machine.

This repository contains the protocol package, runner implementation, MCP attachment layer, local capability engine, mock control plane, sample MCP server, examples, and architecture docs needed to build and test HCP integrations.

See [0.15.1](docs/releases/release-0.15.1.md) for provider sign-in hints.
See the [0.15.0 upgrade notes](docs/releases/release-0.15.0.md) for restricted API exports.

See the [0.14.0 upgrade notes](docs/releases/release-0.14.0.md) for protected coding accounts.

## Start here

Read the [docs index](docs/README.md), which has a path for each reader:

| You are | Start with |
| --- | --- |
| Building an app that uses HCP | [Concepts](docs/concepts.md), then [build a control plane in an afternoon](docs/control-plane/tutorial.md) |
| Connecting your own machine | [Runner README](packages/hcp-runner/README.md) |
| Making a program on your computer available to an app | [Local servers](docs/local-servers.md) and the [skill for AI coding agents](skills/hcp-local-server/SKILL.md) |
| Adding a new coding agent | [Architecture](docs/architecture.md) and the [custom harness example](examples/custom-harness.ts) |
| Changing the protocol | [Compatibility policy](docs/compatibility.md) |

You don't need every feature. The [adoption levels](docs/README.md#adoption-levels) tell you where to stop: Level 1 runs a turn, Level 2 adds tools and approvals, Level 3 adds durable sessions and conversation controls.

Using an AI coding agent to integrate? Point it at [`llms.txt`](llms.txt).

## Project Status

HCP is pre-1.0. The protocol, runner, app-side SDK, a reference control plane and a control-plane lifecycle check are implemented, and P2A is the first consuming application. Provider support depends on each agent's capabilities; see the generated [provider support tables](docs/native-providers.md). Changes are recorded in [release notes](docs/releases/).

Account capacity is observed through the protocol, SDK and runner and shown by an independent read-only [reference dashboard](demo/accounts/README.md). Capacity policy, budgets, renewals and provider administration belong to the consuming application. See [account capacity](docs/account-capacity.md).

## Why HCP Exists

Most hosted automation products need a safe way to use a developer's local environment: source code, Git state, provider credentials, local tools, and running dev servers. Opening inbound ports or copying long-lived credentials into a hosted service is a poor default.

HCP uses a local runner instead:

```mermaid
flowchart LR
  App["Hosted app or workflow"] --> CP["HCP control plane"]
  Runner["Local HCP runner"] --> CP
  Runner --> Workspace["Local workspace"]
  Runner --> Provider["Coding-agent harness"]
  Runner --> MCP["Temporary MCP servers"]
  Provider --> Workspace
```

The runner is the local trust boundary. It advertises what is available, accepts only policy-bound commands, launches local harness sessions, attaches temporary MCP tools, and streams normalized events back to the control plane.

## Repository Layout

| Path | Purpose |
| --- | --- |
| `packages/hcp-protocol` | Public TypeScript types, Zod schemas, HCP message envelopes, and parser helpers. |
| `demo/accounts` | Standalone read-only account observation dashboard. |
| `packages/hcp-sdk` | App-side typed commands, reply correlation, and connection event reduction. |
| `packages/hcp-runner` | Local runner CLI, connection lifecycle, config loading, session management, MCP attachment client, and local action policies. |
| `apps/reference-control-plane` | Small deployable control plane on SQLite: pairing, tokens, revocation, folders and one turn. Used by the [tutorial](docs/control-plane/tutorial.md). |
| `apps/mock-control-plane` | In-process WebSocket control plane for runner development and tests. Not for deployment. |
| `apps/sample-mcp-server` | Streamable HTTP MCP server that verifies HCP proof-of-possession headers, and a sample chat server for [local servers](docs/local-servers.md). |
| `demo/quickstart` | Browser-based quickstart control plane for local actions, provider turns, and sample MCP attachment flow. |
| `examples` | Ordered examples, from one turn to adapters; see the [examples index](examples/README.md). `examples/package-checks` holds the per-feature release fixtures. |
| `docs` | User documentation; see the [docs index](docs/README.md). `docs/releases` has release notes, `docs/maintainers` has maintainer notes. |
| `skills` | Installable skills for AI coding agents that build something for HCP. `.claude/skills` (Claude Code) and `.agents/skills` (Codex, Antigravity) are links to it, so edit a skill only here. |
| `llms.txt` | A short integration guide for AI coding agents. |
| `CONTRIBUTING.md` | Development setup, validation, and pull request expectations. |
| `SECURITY.md` | Security boundary and vulnerability reporting policy. |

## Use the public packages

Applications install `@harness-control/sdk` and `@harness-control/protocol`; local users install `@harness-control/runner`. All three use the same release version.

```sh
npm install @harness-control/sdk @harness-control/protocol
# On the local machine:
npm install --global @harness-control/runner
hcp-runner connect https://your-app.example/hcp/runner
# Choose detected agents, approve in your browser, then add folders in your app.
```

Use the actual runner URL supplied by your app. There is no central HCP service. Guided setup saves endpoint-specific configuration, starts the runner, and reuses the same configuration on reconnect. It runs in that terminal; `hcp-runner service install <url>` keeps it running in the background instead (see [background service](docs/background-service.md)). See the [public package contract](docs/public-packages.md), [SDK API](packages/hcp-sdk/README.md), and [standalone package example](examples/public-sdk.mjs). Before registry publication, `npm run release:check` builds and verifies installable release candidates.

## Develop from source

Prerequisites:

- Node.js 22 or newer.
- npm 10 or newer.

Clone and validate the project:

```bash
git clone https://github.com/qazisaad/harness-control-protocol.git
cd harness-control-protocol
npm install
npm run check
npm test
npm run build
```

Run the browser quickstart demo:

```bash
npm run demo:quickstart
```

Open the printed URL, usually `http://127.0.0.1:8790`.

![HCP quickstart console](demo/quickstart/assets/quickstart.png)

The browser console starts a local demo control plane and a local HCP runner, then sends real HCP messages across the runner/control-plane WebSocket. It includes buttons for README read, Git status, a hardcoded safe Node shell command, and dev-server start/stop.

Codex and Claude Code appear in the provider list when configured by the demo runner. If the local CLI is installed and authenticated, the prompt panel can send a real `harness.turn.send` to that provider. If a CLI is missing or unauthenticated, the demo reports the provider as unavailable and does not fake a response.

The MCP panel starts the sample Streamable HTTP MCP server and attaches it through HCP. For Codex and Claude Code sessions, the runner creates a session-owned loopback proxy and passes process-local MCP config to the provider. On machines without a ready provider CLI, the mock provider still validates the proof-bound Streamable HTTP client path.

Start the mock control plane in one terminal:

```bash
npm run dev:mock -- --host 127.0.0.1 --port 8787
```

For a local mock-only connection, create an offline config and connect the runner in another terminal:

```bash
npm run dev:runner -- pair http://127.0.0.1:8787 \
  --runner-id local-runner \
  --host-id local-host \
  --offline \
  --out ./runner.local.json

npm run dev:runner -- run --config ./runner.local.json
```

For an authenticated control plane such as P2A, omit `--offline` and use its runner connection URL. The CLI displays a browser approval URL immediately, polls with a private runner-held secret, and stores credentials only after approval. Remote URLs require HTTPS/WSS; plain HTTP/WS is restricted to loopback. See [pairing](docs/pairing.md) for the shared HTTP contract and credential requirements.

The mock exposes an in-process `decidePairing` test hook, not a production browser authorization endpoint. Standalone examples below use that hook explicitly and exercise the same pending/approved exchange states.

Run the standalone example:

```bash
npx tsx examples/basic-runner-flow.ts
```

Run the Codex live-smoke reference flow:

```bash
npx tsx examples/codex-runner-flow.ts
```

This flow pairs with the mock control plane, connects a local runner, validates proxied MCP setup, and runs a fresh Codex app-server turn over local stdio. It uses `approval_policy: "full_access"` (no interactive approval) with `sandbox_mode: "workspace_write"`. Native adapters reject raw `launch_args`; use structured model options. When no model catalog is configured, Codex models and reasoning efforts come from native `model/list`.

Run the Claude Code live-smoke reference flow:

```bash
npx tsx examples/claude-runner-flow.ts
```

This flow pairs with the mock control plane, connects a local runner, validates proxied MCP setup, and runs a fresh Claude Agent SDK turn with partial messages and session persistence disabled. It explicitly uses `danger_full_access` and `full_access`: Claude filesystem containment is not implemented by this adapter. The browser quickstart retains its workspace-write policy, so it cannot run Claude under this profile. No client should silently widen its requested sandbox to make a provider available.

Run the public protocol conformance fixtures:

```bash
npm run conformance --workspace @harness-control/protocol
```

## Runner Configuration

A runner config describes the local host, allowed workspaces, provider instances, and local capabilities that may be advertised to the control plane.

```json
{
  "runner_id": "local-runner",
  "host_id": "local-host",
  "control_plane_url": "ws://127.0.0.1:8787/",
  "workspaces": [
    {
      "id": "app",
      "path": "/absolute/path/to/workspace",
      "git_remote": "git@github.com:example/app.git"
    }
  ],
  "provider_instances": [
    {
      "id": "codex-local",
      "driver_kind": "codex",
      "display_name": "Codex Local",
      "enabled": true,
      "models": [
        {
          "id": "gpt-5.5",
          "label": "GPT-5.5",
          "is_default": true,
          "capabilities": {
            "option_descriptors": []
          }
        }
      ],
      "local_capabilities": ["filesystem", "git", "shell", "dev_server"]
    }
  ],
  "mcp_stdio_profiles": [
    {
      "id": "sample-tools",
      "command": "node",
      "args": ["/absolute/path/to/hcp-runner/apps/sample-mcp-server/dist/stdio.js"],
      "workspace_relative_cwd": ".",
      "provider_instance_ids": ["codex-local"],
      "allowed_tools": ["echo", "server_status"],
      "denied_tools": ["secret_admin"]
    }
  ],
  "local_capabilities": [
    {
      "id": "filesystem",
      "status": "available",
      "scopes": ["workspace_read", "workspace_write"],
      "approval_required": false
    },
    {
      "id": "git",
      "status": "available",
      "scopes": ["workspace_read", "workspace_write"],
      "approval_required": false
    },
    {
      "id": "shell",
      "status": "available",
      "scopes": ["workspace"],
      "approval_required": true
    },
    {
      "id": "dev_server",
      "status": "available",
      "scopes": ["workspace"],
      "approval_required": true
    }
  ]
}
```

Provider and MCP executable paths, arguments, home directories, and environment variables stay in local runner config. Capability snapshots advertise only stdio profile ids, provider bindings, and tool policy.

`hcp-runner providers install <claude|codex|opencode> --config runner.json` installs the runner's tested agent version into `~/.hcp-runner/providers` and sets that provider's `executable_path`. An optional `"provider_setup": {"remote_agents": ["codex"]}` lets the control plane request the same install; it is off when absent. See [installing coding agents](docs/provider-setup.md).

For OpenCode, configure `driver_kind: "opencode"` and use OpenCode model ids in `provider/model` form, for example `anthropic/claude-sonnet-4`. The adapter starts a session-owned `opencode serve` process, creates a server session, subscribes to `/event` before prompting, emits text and reasoning deltas immediately, and waits for `session.idle` before publishing the terminal HCP event. `harness.turn.cancel` aborts the OpenCode session and session stop terminates the server process.

Build and run the reference stdio server directly with `npm run build --workspace @harness-control/sample-mcp-server` followed by `node apps/sample-mcp-server/dist/stdio.js`. In normal HCP use, put that command in `mcp_stdio_profiles` and let the control plane request only its profile id.

## Protocol Model

HCP messages are JSON envelopes with an id, type, protocol version, timestamp, payload, and optional metadata.

Core message families:

- Host lifecycle: `host.hello`, `host.accepted`, `host.rejected`, `host.heartbeat`, `host.capabilities.updated`, `host.replay.unavailable`.
- Control-plane commands: `harness.session.start`, `harness.session.snapshot.request`, `harness.turn.send`, `harness.turn.cancel`, `harness.session.stop`, `harness.approval.respond`, `harness.input.respond`, `tool_servers.detach`.
- Command results: `hcp.command.ack`, `hcp.command.nack`. A nack with `not_applied: true` means the runner refused the command before it had any effect, so the host has nothing to clean up (for example, a session start refused during validation).
- Session recovery: `harness.session.snapshot`.
- Runtime events: `harness.event` with known event types such as `session.started`, `turn.completed`, `mcp_tool.started`, and `local_capability.action.failed`.

The protocol package exposes both TypeScript types and runtime schemas so control planes, runners, and tests can validate the same contract.

The CLI persists replay events and settled idempotency receipts at `~/.hcp-runner/state/<runner-id>.json`. Set `state_path` in runner config to choose another location. See [Reliability And Snapshots](docs/reliability-and-snapshots.md) for the normative delivery flow.

## MCP Attachments

HCP can attach temporary MCP servers to a workflow-launched harness session. Runner-side MCP support is intentionally wrapped behind `McpAttachmentClient` so the official SDK handles protocol mechanics while runner-owned policy remains local.

The runner enforces:

- Streamable HTTP transport validation.
- Attachment expiry.
- Proof-bound request headers.
- Allowed and denied tool lists.
- Redaction of headers, arguments, outputs, and errors before logging.
- Event emission for connection, discovery, tool calls, denial, and failure.
- Client close and cleanup when the harness session ends.

For Codex, Claude Code, and OpenCode sessions, the runner creates a session-owned loopback MCP proxy for each attachment. Remote attachments use `McpAttachmentClient`, which injects proof-of-possession headers upstream. Named stdio profiles launch only commands already present in local runner config and bridge their stdio transport to the same loopback interface. Provider CLIs receive only a temporary `http://127.0.0.1:<port>/mcp` endpoint; platform credentials and local process configuration never cross that boundary.

The control plane selects a configured profile with `{ "transport": "runner_stdio_profile", "profile_id": "sample-tools" }`. Raw `{ "transport": "stdio", "command": ..., "args": ... }` payloads and executable fields on profile references remain protocol-invalid. Profile and request tool allowlists are intersected, denylists are combined, provider bindings are checked, and profile working directories must resolve inside the selected workspace. See [MCP Stdio And Cursor](docs/mcp-stdio-and-cursor.md).

## Local Capability Leases

Local capabilities are short-lived grants minted by the control plane and enforced by the runner. A lease is bound to a session, host, provider instance, and workspace.

Local machine actions are HCP-native protocol contracts, not MCP tool calls. The protocol package defines `local.action.request`, `local.action.response`, and `local.action.error` envelopes for filesystem read/list/write/patch, Git status/diff, shell exec, and dev-server start/stop. The runner handles inbound `local.action.request` messages over the control-plane WebSocket and returns protocol-valid `local.action.response` or `local.action.error` messages. Each request binds session and turn attribution, lease identity, sandbox requirements, output limits, cancellation behavior, approval action hashes when required, and the expected local capability audit event mapping.

The runner validates:

- Lease expiry and revocation.
- Session, host, provider, and workspace binding.
- Requested scopes against configured runner capabilities.
- Provider support for each capability.
- Max-call limits.
- Local action request idempotency by `request_id` and payload hash.
- Protocol output limits and truncation flags for filesystem, Git, and shell outputs.
- Shell command policy including executable allow/deny lists, argument patterns, shell-wrapper permission, timeout, and selected-workspace-only current working directory.
- Workspace containment using real paths so symlink escapes are rejected.

## Development

Useful commands:

| Command | What it does |
| --- | --- |
| `npm run check` | Type-checks every workspace with `tsc -b --pretty false`. |
| `npm test` | Runs all package and app tests. |
| `npm run build` | Builds all TypeScript projects. |
| `npm run demo:quickstart` | Starts the browser quickstart demo on `127.0.0.1:8790` or the next available port. |
| `npm run dev:mock -- --port 8787` | Starts the local mock control plane. |
| `npm run dev:runner -- version` | Prints the runner and protocol versions. |
| `npm run dev:runner -- pair <url>` | Generates a runner config for a control-plane URL. |
| `npm run dev:runner -- run --config <path>` | Connects the runner to a control plane. |

The repo uses npm workspaces:

```bash
npm test --workspace @harness-control/protocol
npm test --workspace @harness-control/runner
npm test --workspace @harness-control/mock-control-plane
npm test --workspace @harness-control/quickstart-demo
```

## Security Posture

HCP treats the local machine as the sensitive boundary.

- The runner connects outbound; it does not require inbound network access.
- Provider paths, homes, launch args, and persistent environment remain runner-local.
- Workspaces must be explicitly configured when workspace restrictions are enabled.
- Local actions require leases and are checked again at action time.
- MCP tools are attached per session and closed at session end.
- Tool arguments, outputs, request headers, and errors are redacted before event logging.
- The sample MCP server rejects invalid proof signatures, nonce reuse, stale timestamps, host/session/provider/workspace/server binding mismatches, revoked leases, and unselected tools.

See [SECURITY.md](SECURITY.md) for vulnerability reporting and supported security boundaries.

## Contributing

For the current generic harness controls work, its validation and remaining migration tasks, start with the [implementation and agent handoff](docs/maintainers/harness-migration-handoff.md).

Contributions are welcome while the project is still taking shape. See [CONTRIBUTING.md](CONTRIBUTING.md) for setup, validation, and pull request expectations. The most useful contributions right now are small, focused pull requests that improve one of the core contracts:

- Protocol schema clarity and test coverage.
- Runner lifecycle behavior.
- MCP attachment policy and compatibility.
- Local capability lease enforcement.
- Mock control-plane developer experience.
- Architecture docs and examples.

Before opening a larger change, start with an issue describing the use case and the protocol surface it needs.

## License

Harness Control Protocol is licensed under the [Apache License 2.0](LICENSE). The license was chosen because this project is intended to be adopted by applications, companies, and open-source infrastructure while preserving a clear patent grant.

### Restricted API export

For an operator-isolated installation, use `hcp-runner connect <url> --restricted-export --config /absolute/path/team-runner.json`.
Prepare the file locally with `restricted_export: true`, explicit workspaces, enabled API profiles with separate absolute home paths, and `local_capabilities: []`. Omit workspace management, remote agent installation and stdio servers. Use fresh state and credentials, and leave the connection in its isolated environment. The runner advertises `restricted_api_export_v1` and refuses session starts without an API key binding. Reconnecting preserves the local export list.

The capability describes runner controls only. The operator must independently restrict the execution environment, including file access, credentials, IPC and network reachability. Never export a personal environment or reuse its runner state.
