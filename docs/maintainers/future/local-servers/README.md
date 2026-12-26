# Local servers

Status: **Frozen for implementation. Not built.** Date: 2026-12-25, corrected after review 2026-12-26.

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
- Sign-in codes shown inside the app; see [Sign-in](#sign-in). This is the first addition after both slices.
- Starting, stopping or signing in to a server through a runner command. The runner has no local control channel today.
- Servers that only support polling for events, remote (HTTP) servers, and an SDK webhook forwarder.
- A background service on Windows. Local servers run while the runner runs.

**Never**

- An app sending a command, path, argument or environment value to run.
- Code for one product, such as a chat service. That belongs in the MCP server; see [What a server provides](#what-a-server-provides).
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

The owner edits this configuration and restarts the runner to apply it. Removing a server is how they stop it. Signing in is described under [Sign-in](#sign-in).

Example for a chat server:

```python
LocalServerConfig(
    id="chat",
    label="My chat",
    command="my-chat-mcp",
    allowed_tools=["send_message", "list_chats"],
    allowed_events=["message_received"],
)
```

`mcp_stdio_profiles` stay as they are. They are tied to a workspace and a coding session; these are not.

## Negotiation

- The runner lists `local_servers_v1` in `host.hello.capabilities`.
- The app opts in with `host.accepted.local_servers: true`. Without it the runner sends none of the messages below.
- The new message types change `protocol_schema_sha256`. Protocol, SDK and runner ship together. An app that has not opted in is unaffected.

## Messages

| Message | Direction | Meaning |
| --- | --- | --- |
| `host.local_servers.updated` | runner → app | Full current list, even when empty. First message after opt-in, then on change only |
| `host.local_servers.call` | app → runner | Call one tool |
| `host.local_servers.call_result` | runner → app | Its saved outcome |
| `host.local_servers.cancel` | app → runner | Stop a call, or prevent one that has not arrived yet |
| `host.local_servers.subscribe` | app → runner | The full set of wanted events |
| `host.local_servers.events` | runner → app | Events and gaps, in order |
| `host.local_servers.events_committed` | app → runner | Everything up to here is stored |

`cancel` uses the existing command acknowledgement.

```python
class LocalServersUpdated(BaseModel):
    state_id: str                            # identifies the runner's saved state; new when that state is new
    servers: list[LocalServer]

class LocalServer(BaseModel):
    id: str
    label: str
    state: Literal["starting", "ready", "needs_setup", "failed"]
    message: str | None = None               # why, and what the owner can do; secrets removed
    account: LocalAccount | None = None      # None: the server does not report one now
    tools: list[LocalTool] = []              # last known list, also while not ready
    events: list[LocalEventType] = []
    rejected_subscriptions: list[RejectedSubscription] = []

class RejectedSubscription(BaseModel):
    subscription_id: str
    reason_code: Literal["event_changed", "account_changed", "not_allowed", "invalid_arguments"]

class LocalAccount(BaseModel):
    id: str                                  # same account, same ID, also after signing in again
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
    payload_schema: dict[str, JsonValue]     # must describe an object
    revision: str

class LocalToolCall(BaseModel):
    call_id: str
    server_id: str
    tool: str
    tool_revision: str
    account_id: str | None = None            # account lock; None only if the server reports no account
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
    data: dict[str, JsonValue]

class LocalEventGap(BaseModel):
    kind: Literal["gap"]
    sequence: int
    subscription_id: str
    reason: Literal["outbox_full", "event_too_large", "source_gap"]

class LocalEvents(BaseModel):
    items: list[LocalEvent | LocalEventGap]

class LocalEventsCommitted(BaseModel):
    through_sequence: int
```

A subscription that is not rejected is active whenever its server is `ready`.

## Rules

### Tool calls

1. Check permission, tool revision, account, arguments and `not_after`. A refusal is `not_sent`.
2. Save the receipt as `unknown`, then call the server.
3. Replace the receipt with the real outcome, then send it.
4. The same `call_id` and content never runs twice:
   - while the call is still running, the runner waits for it and then answers;
   - once it has finished, the runner returns the saved outcome;
   - after a runner restart, a receipt still at step 2 is `unknown`.

   The same ID with different content is refused.
5. A timeout, a server crash or an MCP protocol error after step 2 is `unknown`. The runner never retries a call.
6. `unknown` is final for the app. It does not send that call again.
7. `cancel` for a `call_id` the runner has never received saves `not_sent` with `cancelled`, so the call cannot start later. For a running call it asks the server to stop, and the call keeps its real outcome.
8. After a reconnect the app waits for `updated`, sends its cancels, then sends its unanswered calls again. The runner does not push old results.
9. An app resends a call only to the `state_id` it was first sent to. If the ID is different, the receipt is gone and the app treats the call as `unknown`.
10. Receipts last at least 24 hours. An app must not resend a `call_id` later than that.

### Events

1. The app always sends the full set, on every connection and after each change. The latest set wins. The runner saves it, so it stays active while the connection sleeps and after a restart.
2. A `subscription_id` never changes meaning. A different event, argument or account needs a new ID.
3. An event is on disk before it is sent. It is deleted only after `events_committed`.
4. At most one `events` message is unconfirmed at a time. After a reconnect the runner sends everything not confirmed, in order. Apps remove duplicates by `subscription_id` and `event_id`.
5. Removing a subscription drops its unsent events. An app confirms and drops events for a subscription it no longer has. That never closes the connection.
6. When the outbox is full, the runner refuses new events and records one gap, so the order of kept events never changes.
7. When the outbox has items and the connection sleeps, the runner opens it. It waits up to one second to batch. Existing reconnect backoff applies.
8. The connection does not go to sleep while a call runs or an `events` message is unconfirmed.
9. An app may delay a confirmation. The delay must not hold back heartbeats, calls or coding messages in either direction.

### Saved state

- Pairing with a new credential clears receipts, subscriptions and the outbox, and creates a new `state_id`. A lost state file does the same.
- Nothing recorded for one app connection is ever sent to another.

### Keeping servers running

- A server that stops is started again without limit, waiting from 1 second up to 5 minutes between tries.
- It stays `failed` until it is ready again. The app gets a new report only when the state or message changes, so a broken server does not cause repeated traffic.
- One server failing never affects the connection, coding sessions or other servers.
- A tool list change updates the report. Saved descriptions are the last known ones, so an app can still show them.

### Sign-in

The server owns its login, whatever form it takes: a QR code, a one-time code or a link. The runner only reports the state.

1. The server starts without a login and reports `needs_setup`. Its `message` says what to do, such as which command to run or which local page to open.
2. The server shows the code itself, on that computer. It cannot print it to standard output, which carries MCP messages.
3. After sign-in the server saves its login and reports `ready` with the account. No runner restart is needed.
4. If the login ends later, the server reports `needs_setup` again.

A code must never appear in `message`, because apps save and show it.

**Later: the same codes inside the app.** One generic shape covers the three forms:

```python
class SetupPrompt(BaseModel):
    kind: Literal["qr", "code", "link"]
    value: str
    expires_at: datetime
```

It is not part of `local_servers_v1`. The message that carries it is designed when this is built, within these limits: a code is sent only while the owner has the sign-in screen open, shown only to the owner, dropped when it expires, and never saved in state, reports, logs or history.

### Account lock

A login can change on the computer without the app knowing: someone signs out and signs in with another number or address. The lock makes sure a call or subscription is only used with the account it was made for.

MCP has no standard way to report a login. A server may offer the resource `hcp://local-server/status` and announce changes with the standard MCP resource notification:

```python
class LocalServerStatusResource(BaseModel):
    state: Literal["ready", "needs_setup"]
    message: str | None = None
    account: LocalAccount | None = None
```

The runner compares the `account_id` in the call or subscription with the account the server reports, immediately before it calls the server or records an event:

| Sent by the app | Reported by the server | Result |
| --- | --- | --- |
| A | A | allowed |
| A | B | `account_changed` |
| A | none, `needs_setup` | `not_ready`; works again after signing in to A |
| A | none, `ready` | `account_changed`, because A cannot be confirmed |
| none | none | allowed, without protection |
| none | A | `account_changed`; the app must first accept A |

- The app decides which account is accepted. The runner only compares, and never picks or switches an account.
- Events recorded before the change belong to the old account and are still delivered.
- A server without this resource is `ready` once connected and has no `account`. A switch then cannot be detected, and apps must say so.
- The check depends on the server reporting a change promptly. A switch in the same instant as a call cannot be ruled out.

### Limits

| Item | Limit | Beyond it |
| --- | --- | --- |
| Servers per connection | 16 | configuration error |
| Reported tools and events, all servers | 512 KiB | the server that exceeds it is `failed`, with a message |
| Arguments | 256 KiB | `invalid_arguments` |
| Result | 512 KiB | `completed`, result omitted as `too_large` |
| Saved results | 16 MiB | oldest bodies dropped as `expired`; outcomes kept |
| Calls running per server | 8 | `busy` |
| One event | 256 KiB | gap |
| One `events` message | 512 KiB | the rest waits for the next one |
| Outbox | 16 MiB | gap |

The saved limits are small because folding the journal rewrites the whole state file.

## What a server provides

The runner works with any stdio MCP server. What the server supports decides what an app can do with it:

| The server offers | The app gets |
| --- | --- |
| MCP tools | tool calls |
| MCP Events | events |
| The status resource | sign-in status and the account lock |

A server for a chat service also has to:

- keep its login on disk, so a restart does not sign it out;
- give each account a stable ID, such as a hash of its number;
- give each message a stable `event_id`;
- leave out messages it sent itself, or offer an argument that does.

A program that offers only tools still works for tools. To also get events or the lock, the missing parts are added in that server or in a small MCP server in front of it, never in the runner.

### Sample chat server

`apps/sample-chat-server` is a stdio MCP server that imitates a chat service without any network or real account. It is the test server for both slices and the example for people who write their own. It offers:

- sign-in with a code on a local page, sign-out, and a switch to a second account;
- `send_message` and `list_chats`, with a saved count of sent messages, so a test can prove that a call ran once;
- `message_received` with a chat filter and an option to include its own messages (off by default), so a test can cover reply loops.

It is separate from `apps/sample-mcp-server`, which stays the example for proof-of-possession and coding-session tools.

## Code ownership

| Responsibility | Owner |
| --- | --- |
| Process lifetime, status, catalog | new `local-servers` module, using `McpStdioProfileClient` |
| MCP Events | one adapter inside that module, replaced when the library supports it |
| Receipts, subscriptions and outbox | existing journaled state store, new sections left out while empty |
| Waking on an event | `RunnerConnection`, next to the current demand wake |

An older runner refuses a state file that uses the new sections. That is the existing rule for new state. Release notes must say so.

## Slices and acceptance

1. **Servers and tool calls.** Built against the sample chat server. First check that one real chat server can also sign in this way. The reference control plane lists a server, calls a tool and shows its outcome. Tests: kill the runner between steps 2 and 3, drop the connection before the result, resend while the call runs, cancel before the call arrives, change a tool, every row of the account table, a server that keeps crashing, sign-in and sign-out, large result, new pairing.
2. **Events.** First check the MCP Events messages against a real server; the extension is still beta. Tests: event while asleep, crash before send, crash before confirmation, full outbox, lost state file, subscription removed while asleep, a confirmation held back while calls and heartbeats continue.

Each slice is done only when its tests pass with the packaged runner, and one real computer has gone through sleep, network loss and restart.

## New machinery

| Added | Failure without it |
| --- | --- |
| Seven message types | No existing message can carry a tool call or a sessionless event |
| Three saved sections (receipts, subscriptions, outbox) | A crash repeats an effect or loses an event |
| One process supervisor | The server dies with a coding session |

No new service, database, port or dependency.
