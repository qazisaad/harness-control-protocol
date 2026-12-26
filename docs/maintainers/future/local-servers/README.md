# Local servers

Status: **Slice 1 (servers and tool calls) and slice 2 (events) are built, not released.** Date: 2026-12-25, last changed 2026-12-26.

How to use what exists: [local servers](../../../local-servers.md).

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
- Remote (HTTP) servers, and an SDK webhook forwarder.
- A background service on Windows. Local servers run while the runner runs.

**Never**

- An app sending a command, path, argument or environment value to run.
- Code for one product, such as a chat service. That belongs in the MCP server; see [What a server provides](#what-a-server-provides).
- Workflow, organization, user, trigger or bot identity in this contract. An app maps its own records to `call_id` and `subscription_id`.

## What existed before slice 1

| Fact | Owner |
| --- | --- |
| Stdio profiles start per coding session and stop with it | `packages/hcp-runner/src/harnesses` |
| Connect, list, call and close for one stdio server, for coding sessions | `mcp/McpStdioProfileClient.ts`. Not reused: it uses the library's transport, which starts two processes, and has no change notices |
| Receipts and events are on disk before the call returns, kept 24 hours | `state/journal.ts`, `state/index.ts` |
| A sleeping runner wakes only when the app asks | `connection/runner-connection.ts` |
| No message carries a tool call from the app, or an event without a session | `packages/hcp-protocol` |
| The runner pinned MCP library 2.4.0, which has no Events client. 2.6.0 (2026-12-17) has one, marked experimental | `packages/hcp-runner/package.json`, `@modelcontextprotocol/client/ext/events` |

## Standards this builds on

| Need | Standard or earlier work | Choice |
| --- | --- | --- |
| Events from a server | [MCP Events](https://github.com/modelcontextprotocol/ext-events/blob/main/specification/beta/events/events.mdx), `io.modelcontextprotocol/events`, SEP-3415, beta. The official TypeScript library implements the client and server sides | Used as it is between runner and server. No own implementation |
| Calls that survive a crash | None. MCP lets a client retry a lost call, and [safe repeats are still under discussion](https://github.com/modelcontextprotocol/modelcontextprotocol/issues/3394). MCP Tasks does not help when the reply with the task ID is lost | Own receipts and three outcomes. This is why calls are HCP messages and not tunnelled MCP |
| Confirmed delivery to the app | None for push or poll. MCP Events only has a cursor kept by the client | Own outbox and `events_committed` |
| Sign-in state and account | No MCP standard. OpenAI's [profile tool](https://developers.openai.com/plugins/build/auth.md) has good rules for account IDs, but no sign-in state and no change notice | Own status resource, same ID rules |
| A changed tool | MCP leaves approval to the client | Own `revision` |
| Configuration | `command`, `args` and `env` mean the same as in the common `mcpServers` format | Values can be copied from a server's own instructions |

[OpenClaw nodes](https://docs.openclaw.ai/nodes/mcp-and-skills) are the closest existing product: MCP servers on a person's machine, called over an existing connection. Its documentation describes no saved call outcomes and no events from those machines.

## Owner's configuration

```python
class LocalServerConfig(BaseModel):          # runner config: local_servers
    id: str                                  # stable, chosen by the owner; up to 64 letters, digits, '.', '_', '-'
    label: str
    command: str
    args: list[str] = []
    env: dict[str, str] = {}                 # never reported to the app
    cwd: str | None = None                   # default: a private folder for this server
    allowed_tools: list[str] | None = None   # None means all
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
- The app opts in with `host.accepted.local_servers: true`. Without it the runner sends none of the messages below, and refuses calls.
- `local_servers_v1` covers slice 1 only: the first four messages, without the events fields.
- Slice 2 has its own capability, `local_server_events_v1`, and its own opt-in, `host.accepted.local_server_events: true`. It needs `local_servers: true` too. Without it an app never meets an event message or field, and the runner refuses `subscribe`.
- The new message types change `protocol_schema_sha256`. Protocol, SDK and runner ship together. An app that has not opted in is unaffected.

## Messages

| Message | Direction | Meaning |
| --- | --- | --- |
| `host.local_servers.updated` | runner → app | Full current list, even when empty. First message after opt-in, then on change only |
| `host.local_servers.call` | app → runner | Call one tool |
| `host.local_servers.call_result` | runner → app | Its saved outcome |
| `host.local_servers.cancel` | app → runner | Stop a call, or prevent one that has not arrived yet. Answered with `call_result` |
| `host.local_servers.subscribe` (slice 2) | app → runner | The full set of wanted events. Answered with `hcp.command.ack` when it is saved, or `hcp.command.nack` |
| `host.local_servers.events` (slice 2) | runner → app | Events and gaps, in order |
| `host.local_servers.events_committed` (slice 2) | app → runner | Everything up to here is stored |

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
    events: list[LocalEventType]             # slice 2; both only for an app that opted in to events
    rejected_subscriptions: list[RejectedSubscription]   # slice 2

class RejectedSubscription(BaseModel):
    subscription_id: str
    message: str                             # safe to show; from the runner or the server

class LocalAccount(BaseModel):
    id: str                                  # opaque; same account, same ID; never reused for another account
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
    revision: str                            # SHA-256 of canonical [name, input_schema, payload_schema]

class LocalToolCall(BaseModel):
    call_id: str
    server_id: str
    tool: str
    tool_revision: str
    account_id: str | None = None            # account lock; None only if the server reports no account
    arguments: dict[str, JsonValue]
    not_after: datetime                      # do not start later than this
    timeout_ms: int                          # at most one hour

class Completed(BaseModel):
    outcome: Literal["completed"]
    is_error: bool                           # the tool answered, and its answer is an error
    result: dict[str, JsonValue] | None      # None: done, but the result was too large or is no longer saved

class NotSent(BaseModel):
    outcome: Literal["not_sent"]             # proven: the server never received it
    reason_code: Literal["tool_changed", "account_changed", "not_allowed", "not_ready",
                         "too_late", "cancelled", "invalid_arguments"]

class Unknown(BaseModel):
    outcome: Literal["unknown"]              # it may have taken effect
    message: str

class LocalToolCallCancel(BaseModel):
    call_id: str

class LocalToolCallResult(BaseModel):
    call_id: str
    outcome: Completed | NotSent | Unknown

class LocalSubscriptions(BaseModel):
    items: list[LocalSubscription]           # at most 200, each ID once

class LocalSubscription(BaseModel):
    subscription_id: str
    server_id: str
    event: str
    event_revision: str
    account_id: str | None = None            # account lock, as in a call
    arguments: dict[str, JsonValue]

class LocalEvent(BaseModel):
    kind: Literal["event"]
    sequence: int                            # from 1, increasing; may skip numbers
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
    items: list[LocalEvent | LocalEventGap]  # 1 to 50

class LocalEventsCommitted(BaseModel):
    through_sequence: int
```

A subscription that is not rejected is active whenever its server is `ready`. The app can see from the report itself that an event, permission or account changed, so a rejection needs only a message.

## Rules

### Tool calls

1. **Look up `call_id` first.** A known call is answered only from its receipt; no check below is applied to it:
   - while the call is still running, the runner waits for it and then answers;
   - once it has finished, the runner returns the saved outcome;
   - after a runner restart, a receipt that was never replaced is `unknown`.

   The same ID with different content is refused. A saved `cancelled` answers any content.
2. For a new call, check in this order: permission, readiness, tool revision, account, size of the arguments and `not_after`. A refusal is `not_sent`, and is saved too. An unknown server is `not_allowed`. A server that is still `starting` gets time until `not_after` before the readiness check; the call can be cancelled meanwhile, and stopping the runner saves no receipt for it. The server checks what the arguments contain; its answer is `completed` with `is_error`.
3. Save the receipt as `unknown`, then call the server.
4. Replace the receipt with the real outcome, then send it.
5. A timeout, a server crash or an MCP protocol error after step 3 is `unknown`. The runner never retries a call.
6. `unknown` is final for the app. It does not send that call again.
7. `cancel` always answers with `call_result`:
   - never received: saves and returns `not_sent` with `cancelled`, so the call cannot start later;
   - running: asks the server to stop and returns the server's answer, or `unknown` if it gives none;
   - finished: returns the saved outcome.
8. After a reconnect the app waits for `updated`, then sends either `cancel` or `call` for each unanswered call, never both. The runner does not push old results.
9. An app resends a call only to the `state_id` it was first sent to. If the ID is different, the receipt is gone and the app treats the call as `unknown`.
10. Receipts last at least 24 hours. An app must not resend a `call_id` later than that.

### Events

1. The app always sends the full set, on every connection and after each change. The latest set wins. The runner saves it, so it stays active while the connection sleeps and after a restart.
2. A `subscription_id` never changes meaning. A different event, argument or account needs a new ID. A known ID with other content refuses the whole message, and the earlier set stays. A subscription for a server that is not on the computer is not saved and not listed as rejected: the app sees that the server is missing.
3. An event is on disk before it is sent. It is deleted only after `events_committed`.
4. **The runner saves the server's cursor with the event, in one write.** After a restart of the server or the runner it continues from that cursor. The cursor never runs ahead of the saved events; it may be one page behind, because all events of a page share one cursor. The runner removes the repeated ones by `event_id`, up to 1000 since the saved cursor; the app removes any beyond that. A cursor that moves without an event is saved at most once a minute. Cursors stay on the computer.
5. At most one `events` message is unconfirmed at a time, with at most 50 items. After a reconnect the runner sends everything not confirmed, in order. Apps remove duplicates by `subscription_id` and `event_id`.
6. Removing a subscription drops its unsent events and its cursor. An app confirms and drops events for a subscription it no longer has. That never closes the connection.
7. When the outbox is full, the runner stops reading from the servers and continues from the saved cursor when there is room. Only an event type that cannot resume loses events; the runner records one `outbox_full` gap for them.
8. Some event types cannot resume: their cursor is `null`. They lose what happens while the server or runner is down. The runner records one `source_gap` when it subscribes to them again.
9. A subscription the server refuses is listed in `rejected_subscriptions` with the reason. The runner tries it again with the same waits as a stopped server. The list is empty while the server is not `ready`. The library repeats a check that fails inside the server by itself and does not report it, so that is not listed.
10. When the outbox has items and the connection sleeps, the runner opens it. It waits up to one second to batch. Existing reconnect backoff applies. It does so only if the app opted in to events on its last connection.
11. The connection does not go to sleep while a call runs or an `events` message is unconfirmed.
12. An app may delay a confirmation. The delay must not hold back heartbeats, calls or coding messages in either direction.
13. A confirmation covers at most what was sent on this connection.
14. An `event_id` that is empty or over 512 characters is replaced by its hash, and an unreadable time by the time of arrival.
15. MCP has no notice for a changed list of events. The runner reads the list at each server start, after a refused subscription and once a minute, so events in a new form can be delivered under the old revision for up to a minute.
16. A gap may stand slightly before events that were already on their way.

### MCP library and events

- The runner moves to `@modelcontextprotocol/client`, `core` and `server` 2.6.0 and `node` 2.1.3, all pinned exactly. `node` needs the new `server`, so they move together. This is the first change of slice 1, and all existing runner tests must pass before anything is added.
- The runner uses the library's `EventsClientExtension` for listing, push, poll, retry, resume and gaps. It writes no protocol code for events. One small module maps the library's subscriptions to the outbox, because the library API is experimental and may change.
- Push is used when the server offers it, otherwise poll. Polling happens only between the runner and the server on the same computer. Webhook delivery is not configured.
- Field mapping: `eventId` → `event_id`, `timestamp` → `occurred_at`, `data` → `data`, `onGap` → `source_gap`.
- Events need MCP protocol `2026-07-28`, so local servers connect with `versionNegotiation: {mode: "auto"}`. Older servers still work for tools and status.

**One process per server, always.** With the library's own stdio transport, `auto` starts a short-lived second copy of the server to check its version. Two copies can disturb a login that allows one session. The runner therefore has its own small transport; the library checks any transport but its own inside the one process. If an old server exits on the check, the runner waits for it to end and starts it once more in `legacy` mode.

### Saved state

- Pairing with a new credential clears receipts, subscriptions with their cursors, and the outbox, and creates a new `state_id`. A lost state file does the same. No gap is recorded for it: the new `state_id` tells the app that events may be missing.
- Nothing recorded for one app connection is ever sent to another.

### Keeping servers running

- A server that stops is started again without limit, waiting from 1 second up to 5 minutes between tries.
- It stays `failed` until it is ready again. The app gets a new report only when the state or message changes, so a broken server does not cause repeated traffic.
- One server failing never affects the connection, coding sessions or other servers.
- The first wait returns only after the server has worked for one minute, so a server that fails after a few seconds does not restart in a fast loop.
- A server runs in its own process group and holds a lock file. After a runner is killed, the next runner waits until the old server is gone. Windows has no such lock.
- A server's own output stays in its private folder on the computer and is never sent, because it can hold a sign-in code.
- A change while the connection sleeps wakes it, after up to one second to batch. Without this, an app would show "Sign in needed" long after the person signed in. The connection does not go to sleep while a server is `starting`.
- A dead network link is noticed: the runner sends a WebSocket ping with each heartbeat and reconnects after two intervals without any answer. This holds for the whole connection, not only for local servers.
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

MCP has no standard way to report a login. A server may offer the resource `hcp://local-server/status` and announce changes with the MCP resource update notification:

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

- The runner listens with `subscriptions/listen` on MCP `2026-07-28` and `resources/subscribe` on older versions. It reads the resource after every server start and again right before every call, so a switch the server has not announced is caught too.
- Only a "resource not found" answer (`-32602`, or `-32002` on older versions) means that the server has no status resource. After any other read error the server is `failed`, not "without account".
- The app decides which account is accepted. The runner only compares, and never picks or switches an account.
- A cursor belongs to the account it was made for. The server must refuse it while another account is signed in; the runner cannot see whose events a server returns.
- Events recorded before the change belong to the old account and are still delivered.
- A server without this resource is `ready` once connected and has no `account`. A switch then cannot be detected, and apps must say so.
- A switch in the same instant as a call cannot be ruled out.

### Limits

| Item | Limit | Beyond it |
| --- | --- | --- |
| Reported tools and events, all servers | 512 KiB | the server that exceeds it is `failed`, with a message |
| Arguments | 256 KiB | `invalid_arguments` |
| Result | 512 KiB | `completed` without the result |
| Saved results | 16 MiB | oldest results dropped; outcomes kept |
| Subscriptions of one app | 200 | the message is refused |
| One event | 256 KiB | gap |
| One `events` message | 50 items and 512 KiB | the rest waits for the next one |
| Outbox | 16 MiB; gaps may go slightly over it | reading pauses; a gap only for event types that cannot resume |

The saved limits are small because folding the journal rewrites the whole state file.

## What a server provides

The runner works with any stdio MCP server. What the server supports decides what an app can do with it:

| The server offers | The app gets |
| --- | --- |
| MCP tools | tool calls |
| MCP Events, by push or poll | events |
| The status resource | sign-in status and the account lock |

A server for a chat service also has to:

- keep its login on disk, so a restart does not sign it out;
- give each account an opaque ID that stays the same after signing in again and is never reused. The service's own internal ID is best. Otherwise use a hash with a secret kept on the computer. A phone number, or a plain hash of one, is not good enough: numbers get new owners and such hashes can be guessed;
- give each message a stable `eventId`, and support a cursor so that messages are not lost while it is down;
- leave out messages it sent itself, or offer an argument that does.

A program that offers only tools still works for tools. To also get events or the lock, the missing parts are added in that server or in a small MCP server in front of it, never in the runner.

### Sample chat server

A second entry point in `apps/sample-mcp-server` imitates a chat service without any network or real account. It is the test server for both slices and the example for people who write their own. It uses the library's server side of MCP Events and offers:

- a separate command that signs in, signs out or switches to a second account by writing the login file;
- `send_message` and `list_chats`, with a saved count of sent messages, so a test can prove that a call ran once;
- `message_received` with a chat filter and a cursor, so a test can prove that nothing is lost across a restart.

## Code ownership

| Responsibility | Owner |
| --- | --- |
| Process lifetime, status, catalog, calls | `local-servers` module, with its own MCP session and transport |
| MCP Events | the official library; one mapping to the outbox inside that module |
| Receipts, subscriptions with cursors, and outbox | existing journaled state store, new sections left out while empty |
| Waking on an event | `RunnerConnection`, next to the current demand wake |

An older runner refuses a state file that uses the new sections. That is the existing rule for new state. Release notes must say so.

## Slices and acceptance

1. **Servers and tool calls. Built.** In this order:
   1. Update the MCP library and pass all existing tests.
   2. A short test with the sample chat server and the packaged runner: one process starts, sign-in is reported, and one event survives a restart. This checks the library before anything depends on it.
   3. Check that one real chat server can also sign in this way. Result, from its source and documentation and not from a live account: [telegram-mcp](https://github.com/chigwell/telegram-mcp) signs in with its own command on the computer, saves its login and offers MCP Events with cursors. It exits when it is not signed in, so it shows as `failed` until the owner has signed in, and it has no status resource, so no account lock.
   4. Build the slice. The reference control plane lists a server, calls a tool and shows its outcome.

   Tests: kill the runner between steps 3 and 4 of a call; then resend it after `not_after`, after an account change and while the server is starting, and get `unknown` each time. Drop the connection before the result, resend while the call runs, cancel before the call arrives and while it runs, change a tool, every row of the account table, an old server that exits on the version check, never two processes, a server that keeps crashing, sign-in and sign-out, large result, new pairing.
2. **Events. Built.** Tests: event while asleep, crash before send, crash before confirmation, events during a runner restart with and without a cursor, a poll-only server, a refused subscription, full outbox, 300 waiting events, lost state file, subscription removed while asleep, a confirmation held back while calls and heartbeats continue.

Each slice is done only when its tests pass with the packaged runner, and one real computer has gone through sleep, network loss and restart.

State of slice 1: all tests pass, also with the packaged runner. A silent network loss, a frozen and resumed runner, a killed runner and an app restart are automated in `apps/reference-control-plane/src/local-servers.test.ts`. A real computer that sleeps, and a real chat account, are still open.

State of slice 2: each test above exists. Those with real processes are in `apps/reference-control-plane/src/local-events.test.ts`; full outbox, poll-only server, a held-back confirmation and removal while asleep are tested inside the runner, in `src/local-servers/events.test.ts` and `src/connection/local-servers.test.ts`. A real computer that sleeps, and a real chat account, are still open.

## New machinery

| Added | Failure without it |
| --- | --- |
| Seven message types | No existing message can carry a tool call or a sessionless event |
| Three saved sections (receipts, subscriptions with cursors, outbox) | A crash repeats an effect or loses an event |
| One process supervisor | The server dies with a coding session |

No new service, database, port or package. The MCP library already in use moves to a newer version.
