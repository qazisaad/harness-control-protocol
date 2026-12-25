# Local servers

Status: **Frozen for implementation. Not built.** Date: 2026-12-25.

A local server is an MCP server that the runner keeps running on the user's computer, outside any coding session. An app can call its tools and receive its events over the connection the runner already has. The app needs no open port, webhook or tunnel on that computer.

This document is the only owner of the wire contract. Apps link to it instead of copying it.

## Scope

**Must**

- Always-on stdio MCP servers, set up by the computer's owner.
- Status, tools and events reported to the app when they change.
- Tool calls with a saved outcome that survives a crash or lost connection.
- Event subscriptions with a saved outbox, confirmation and explicit gaps.
- A sleeping runner that reconnects by itself when an event arrives.
- The reference control plane passes the same tests as any other app.

**Later**

- One server shared by several app connections. Until then a server that allows one login, such as a chat account, belongs in one connection's configuration.
- Local servers on restricted (shared) runners. `restricted_export` keeps refusing them. This needs its own permission and isolation review.
- Setup codes shown inside the app.
- Servers that only support polling for events, remote (HTTP) servers, and an SDK webhook forwarder.
- A background service on Windows. Local servers run while the runner runs.

**Never**

- An app sending a command, path, argument or environment value to run.
- Workflow, organization, user, trigger or bot identity in this contract. An app maps its own records to `call_id` and `subscription_id`.

## What exists today

| Fact | Owner |
| --- | --- |
| Stdio profiles start per coding session and stop with it | `packages/hcp-runner/src/harnesses` |
| Connect, list, call and close for one stdio server | `mcp/McpStdioProfileClient.ts`, reused here |
| Receipts and events are on disk before the call returns, kept 24 hours | `state/journal.ts`, `state/index.ts` |
| A sleeping runner wakes only when the app asks | `connection/runner-connection.ts` |
| No message carries a tool call from the app, or an event without a session | `packages/hcp-protocol` |
| The MCP library in use has no client for MCP Events | `@modelcontextprotocol/client` 2.4.0, checked up to 2.6.0 |

## Owner's configuration

```python
class LocalServerConfig(BaseModel):          # runner config: local_servers
    id: str                                  # stable, chosen by the owner
    label: str
    command: str
    args: list[str] = []
    env: dict[str, str] = {}                 # never reported to the app
    cwd: str | None = None                   # default: a private folder for this server
    allowed_tools: list[str] | None = None   # None means all
    denied_tools: list[str] = []
    allowed_events: list[str] = []           # none unless the owner lists them
```

`mcp_stdio_profiles` stay as they are. They are tied to a workspace and a coding session; these are not.

## Negotiation

- The runner lists `local_servers_v1` in `host.hello.capabilities`.
- The app opts in with `host.accepted.local_servers: true`. Without it the runner sends none of the messages below.
- The new message types change `protocol_schema_sha256`. Protocol, SDK and runner ship together. An app that has not opted in is unaffected.

## Messages

| Message | Direction | Meaning |
| --- | --- | --- |
| `host.local_servers.updated` | runner → app | Full current list. Sent after opt-in and on change only |
| `host.local_servers.call` | app → runner | Call one tool |
| `host.local_servers.call_result` | runner → app | Its saved outcome |
| `host.local_servers.cancel` | app → runner | Stop a call if possible |
| `host.local_servers.restart` | app → runner | Start a failed server again |
| `host.local_servers.subscribe` | app → runner | The full set of wanted events |
| `host.local_servers.subscribed` | runner → app | State of each subscription |
| `host.local_servers.events` | runner → app | Events and gaps, in order |
| `host.local_servers.events_committed` | app → runner | Everything up to here is stored |

`cancel` and `restart` use the existing command acknowledgement.

```python
class LocalServer(BaseModel):
    id: str
    label: str
    state: Literal["starting", "ready", "needs_setup", "failed", "stopped"]
    reason_code: Literal["crash_loop", "start_failed", "catalog_too_large", "stopped_by_owner"] | None = None
    message: str | None = None               # safe to show; secrets removed
    account: LocalAccount | None = None      # None: the server does not report one
    tools: list[LocalTool] = []              # last known list, also while not ready
    events: list[LocalEventType] = []

class LocalAccount(BaseModel):
    id: str                                  # stable for the login, opaque to the app
    label: str

class LocalTool(BaseModel):
    name: str
    description: str
    input_schema: dict[str, JsonValue]
    output_schema: dict[str, JsonValue] | None = None
    revision: str                            # SHA-256 of canonical [name, description, input_schema]

class LocalEventType(BaseModel):
    name: str
    description: str
    input_schema: dict[str, JsonValue]       # subscription arguments, such as a chat filter
    payload_schema: dict[str, JsonValue]
    revision: str

class LocalToolCall(BaseModel):
    call_id: str
    server_id: str
    tool: str
    tool_revision: str
    account_id: str | None = None
    arguments: dict[str, JsonValue]
    not_after: datetime                      # do not start later than this
    timeout_ms: int

class Completed(BaseModel):
    outcome: Literal["completed"]
    is_error: bool                           # the tool answered, and its answer is an error
    result: dict[str, JsonValue] | None      # None when omitted
    omitted: Literal["too_large", "expired"] | None = None

class NotSent(BaseModel):
    outcome: Literal["not_sent"]             # proven: the server never received it
    reason_code: Literal["tool_changed", "account_changed", "not_allowed", "not_ready",
                         "busy", "too_late", "cancelled", "invalid_arguments"]

class Unknown(BaseModel):
    outcome: Literal["unknown"]              # it may have taken effect
    message: str

class LocalToolCallResult(BaseModel):
    call_id: str
    outcome: Completed | NotSent | Unknown

class LocalSubscriptions(BaseModel):
    revision: int                            # rejects a set older than the saved one
    items: list[LocalSubscription]

class LocalSubscription(BaseModel):
    subscription_id: str
    server_id: str
    event: str
    event_revision: str
    account_id: str | None = None
    arguments: dict[str, JsonValue] = {}

class LocalEvent(BaseModel):
    kind: Literal["event"]
    sequence: int
    subscription_id: str
    event_id: str                            # unique within the subscription
    occurred_at: datetime
    data: JsonValue

class LocalEventGap(BaseModel):
    kind: Literal["gap"]
    sequence: int
    subscription_id: str
    reason: Literal["outbox_full", "event_too_large", "expired", "source_gap"]

class LocalEvents(BaseModel):
    outbox_id: str                           # changes if saved state was lost
    items: list[LocalEvent | LocalEventGap]

class LocalEventsCommitted(BaseModel):
    outbox_id: str
    through_sequence: int
```

`LocalSubscribed` returns the accepted `revision` and, for each `subscription_id`, `active`, `waiting` (server not ready) or `rejected` with `event_changed`, `account_changed`, `not_allowed` or `invalid_arguments`.

## Rules

### Tool calls

1. Check permission, tool revision, account, arguments and `not_after`. A refusal is `not_sent`.
2. Save the receipt as `unknown`, then call the server. This is the rule local actions already follow.
3. Replace the receipt with the real outcome, then send it.
4. The same `call_id` and content returns the saved outcome and never runs twice. The same ID with different content is refused.
5. After a reconnect the app sends unresolved calls again. The runner does not push old results.
6. A timeout, a server crash or an MCP protocol error after step 2 is `unknown`. The runner never retries a call.
7. Receipts last at least 24 hours. An app must not resend a `call_id` later than that.

### Events

1. The app always sends the full set. The runner saves it, so it stays active while the connection sleeps and after a restart.
2. An event is on disk before it is sent. It is deleted only after `events_committed`.
3. After a reconnect the runner sends everything not confirmed, in order. Apps remove duplicates by `subscription_id` and `event_id`.
4. Removing a subscription drops its unsent events.
5. When the outbox is full, the runner refuses new events and records one gap, so the order of kept events never changes.
6. When the outbox has items and the connection sleeps, the runner opens it. It waits up to one second to batch. Existing reconnect backoff applies.

### Keeping servers running

- Restart with backoff from 1 to 60 seconds. Five failures in ten minutes means `failed` with `crash_loop`, until the owner or the app asks for a restart.
- One server failing never affects the connection, coding sessions or other servers.
- A tool list change updates the report. Saved descriptions are the last known ones, so an app can still show them.

### Status and account

MCP has no standard way to report a login. A server may offer the resource `hcp://local-server/status` and announce changes with the standard MCP resource notification:

```python
class LocalServerStatusResource(BaseModel):
    state: Literal["ready", "needs_setup"]
    message: str | None = None
    account: LocalAccount | None = None
```

- A server without it is `ready` once connected and has no `account`. An account switch then cannot be detected, and apps must say so.
- `hcp-runner servers` lists, stops, starts and sets up servers on the computer. QR codes and login codes are shown there and are never sent to the app.

### Limits

| Item | Limit | Beyond it |
| --- | --- | --- |
| Servers per connection | 16 | configuration error |
| Reported tools and events, all servers | 512 KiB | `catalog_too_large` on the server that exceeds it |
| Arguments | 256 KiB | `invalid_arguments` |
| Result | 512 KiB | `completed`, result omitted as `too_large` |
| Saved results | 64 MiB | oldest bodies dropped as `expired`; outcomes kept |
| Calls running per server | 8 | `busy` |
| One event | 256 KiB | gap |
| Outbox | 10,000 events or 64 MiB, 7 days | gap |

## Code ownership

| Responsibility | Owner |
| --- | --- |
| Process lifetime, status, catalog | new `local-servers` module, using `McpStdioProfileClient` |
| MCP Events | one adapter inside that module, replaced when the library supports it |
| Receipts, subscriptions and outbox | existing journaled state store, new sections left out while empty |
| Waking on an event | `RunnerConnection`, next to the current demand wake |

An older runner refuses a state file that uses the new sections. That is the existing rule for new state. Release notes must say so.

## Slices and acceptance

1. **Servers and tool calls.** The reference control plane lists a server, calls a tool and shows its outcome. Tests: kill the runner between steps 2 and 3, drop the connection before the result, resend, change a tool, switch account, crash loop, large result.
2. **Events.** First check the MCP Events messages against a real server; the extension is still beta. Tests: event while asleep, crash before send, crash before confirmation, full outbox, lost state file, subscription removed while asleep.

Each slice is done only when its tests pass with the packaged runner, and one real computer has gone through sleep, network loss and restart.

## New machinery

| Added | Failure without it |
| --- | --- |
| Nine message types | No existing message can carry a tool call or a sessionless event |
| Three saved sections (receipts, subscriptions, outbox) | A crash repeats an effect or loses an event |
| One process supervisor | The server dies with a coding session |

No new service, database, port or dependency.
