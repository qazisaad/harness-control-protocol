# Local servers

A local server is an MCP server that the runner keeps running on a user's computer, outside any coding session. Your app can call its tools and receive its events over the connection the runner already has. The computer needs no open port, webhook or tunnel.

Use it for programs that must stay on that computer: a chat account that is signed in there, a local database, a device on the home network.

An event is something that happens there, such as "a message arrived". The runner saves each event before it sends it, so a lost connection or a restart does not lose it.

## For the computer's owner

Add the server to `local_servers` in the runner configuration, then restart the runner. Only the owner can do this: an app can never send a command to run.

```json
{
  "local_servers": [
    {
      "id": "chat",
      "label": "My chat",
      "command": "node",
      "args": ["/absolute/path/to/chat-server.js"],
      "env": { "CHAT_LANGUAGE": "en" },
      "allowed_tools": ["send_message", "list_chats"],
      "allowed_events": ["message_received"]
    }
  ]
}
```

| Setting | Meaning |
| --- | --- |
| `id` | Stable name: up to 64 letters, digits, `.`, `_` or `-`. Upper and lower case count as the same |
| `label` | The name people see in the app |
| `command`, `args`, `env` | The same values as in the common `mcpServers` format. `env` values are never sent to the app |
| `cwd` | Working folder. Default: a private folder for this server, `local-servers/<id>`, inside this connection's runner folder |
| `allowed_tools` | The tools the app may use. Leave it out to allow all of them |
| `allowed_events` | The events the app may receive. Leave it out to allow **none** |

- **Sign-in happens on the computer.** The server says what to do in its status, for example which command to run. A running server is not restarted for it.
- **The server's own output** is in `server.log` in its private folder. It is never sent to the app, because it can hold a sign-in code.
- **A server that stops is started again**, after 1 second at first and at most every 5 minutes. The app sees `failed` with the reason until it works.
- **To stop a server**, remove it from the configuration and restart the runner.
- **Events wait on this computer** until the app has stored them. They are in the runner's state file, without encryption. Removing the server from the configuration stops new ones.
- Put a server that allows one login at a time in one app connection only.
- Restricted (shared) runners refuse local servers.

Local servers run while the runner runs. See [background service](background-service.md).

## For your app

### 1. Ask for it

When `host.hello.capabilities` lists `local_servers_v1`, send `local_servers: true` in `host.accepted`. Without that the runner sends no local-server messages and refuses calls.

### 2. Keep the list

`host.local_servers.updated` holds the full list. It arrives first after `host.accepted`, even when the list is empty, and then only when something changes. There is nothing to poll.

| `state` | Show |
| --- | --- |
| `starting` | It is starting |
| `ready` | It can take calls. `account` is the login in use, when the server reports one |
| `needs_setup` | The owner has to do something on the computer. `message` says what |
| `failed` | It is not working. `message` says why; the runner keeps trying |

The tools stay in the list while a server is not ready, so an app can still show them. When the machine is offline, the last list is all you know: show the machine as offline.

### 3. Call a tool

```ts
const result = await host.callLocalTool({
  call_id: "call-1",                 // yours, unique, saved before you send
  server_id: "chat",
  tool: "send_message",
  tool_revision: tool.revision,      // the version you showed or checked
  account_id: server.account?.id,    // the login you mean to use
  arguments: { chat: "family", text: "Hello" },
  not_after: new Date(Date.now() + 60_000).toISOString(),
  timeout_ms: 60_000,
});
```

| `outcome` | Meaning | Do |
| --- | --- | --- |
| `completed` | The tool answered. `is_error` says whether its answer is an error. `result` is `null` when it was over 512 KiB or is no longer saved | Use it |
| `not_sent` | Proven: the server never received the call. `reason_code` says why | Fix the cause, then make a new call |
| `unknown` | The call may have taken effect | Tell the user. Never repeat it on your own |

| `reason_code` | Cause |
| --- | --- |
| `tool_changed` | The tool is gone, or its description or arguments changed since you read them |
| `account_changed` | Another account is signed in, or the server does not report one |
| `not_allowed` | The owner does not allow this tool, or there is no such server |
| `not_ready` | The server needs setup or failed, or was still starting when `not_after` passed |
| `too_late` | `not_after` had passed |
| `cancelled` | You cancelled it before it started |
| `invalid_arguments` | The arguments are over 256 KiB. The server itself checks what they contain |

### 4. Survive a lost connection

A call must run once, even when the connection, the runner or your app stops halfway.

1. Save the call, with the `state_id` of the current list, before you send it.
2. After a reconnect, wait for the list. Then for each unanswered call:
   - the same `state_id`: send the **same** call again. The runner answers from what it saved and never runs it twice;
   - another `state_id`: the runner no longer knows the call. Record `unknown`.
3. To stop a call, use `cancelLocalToolCall`. It answers with the outcome. If the call had not arrived yet, it can no longer start. For one unanswered call send the call or the cancel, not both.
4. Never send a `call_id` again after 24 hours.

[`store.ts`](../apps/reference-control-plane/src/store.ts) and [`server.ts`](../apps/reference-control-plane/src/server.ts) in the reference control plane do exactly this.

### 5. Respect the account lock

A person can sign in to another account on the computer at any time. `account_id` makes sure that a call only goes out from the account it was made for. When the list shows another account, ask a person before you use it.

A server that does not report an account has no lock. Say so in your app.

### 6. Receive events

Ask for them separately: when `host.hello.capabilities` lists `local_server_events_v1`, also send `local_server_events: true` in `host.accepted`. Each server in the list then has `events` (what the owner allows) and `rejected_subscriptions`.

**Say what you want.** Send the full set after every `host.accepted`, and again after each change:

```ts
await host.subscribeLocalEvents({ items: [{
  subscription_id: "sub-1",          // yours; a new ID whenever anything below changes
  server_id: "chat",
  event: "message_received",
  event_revision: event.revision,    // the version you showed or checked
  account_id: server.account?.id,    // the login you mean to listen to; leave it out only if there is none
  arguments: { chat: "family" },
}] });
```

- The set replaces the one before. Leaving a subscription out ends it and drops its unsent events. An empty set ends all of them.
- The runner keeps the set while the connection sleeps and after a restart.
- An ID that comes back with other content is refused with `duplicate_subscription_payload_mismatch`. The whole message is refused, and the earlier set stays.

**Store, then confirm.** `host.local_servers.events` carries 1 to 50 items in order:

```ts
if (message.type === "host.local_servers.events") {
  await store(message.payload.items);
  host.commitLocalEvents({ through_sequence: message.payload.items.at(-1)!.sequence });
}
```

1. Confirm only after the items are stored. The runner deletes what you confirm, and sends the next items only then.
2. The same event can arrive again. Store it once by `subscription_id` and `event_id`.
3. Confirm and drop items of a subscription you no longer have.

**Show what is missing.** An item with `kind: "gap"` says that events may be missing at about that point:

| `reason` | Cause |
| --- | --- |
| `source_gap` | The server cannot say what happened while it or the runner was down |
| `outbox_full` | You confirmed nothing for so long that the saved events reached the limit, and this kind of event cannot wait |
| `event_too_large` | One event was over 256 KiB |

A new `state_id` also means that events may be missing: the runner lost its saved events and its place, and starts from now.

**Show a subscription that does not work.** A subscription in `rejected_subscriptions` is not active; `message` says why. The runner tries again by itself. If the event or the account changed, let a person check it and make a new subscription. The list is empty while a server is not `ready`. A subscription for a server that is not in the list at all is not saved: send the set again when the server appears.

A sleeping runner connects by itself when an event arrives or the state of a server changes, so your app does not have to wake it.

## For server authors

Using an AI coding agent? Give it the [`hcp-local-server` skill](../skills/hcp-local-server/SKILL.md): `npx skills add qazisaad/harness-control-protocol --skill hcp-local-server`. Its [check script](../skills/hcp-local-server/scripts/check-local-server.mjs) uses a server as the runner does, and works without a runner or an app.

Any stdio MCP server works for tools. To report sign-in, offer one resource, `hcp://local-server/status`:

```json
{ "state": "ready", "account": { "id": "acct_7f3a", "label": "Work" } }
```

```json
{ "state": "needs_setup", "message": "Run `chat-server signin <name>` on this computer." }
```

- Send the MCP resource update notification when it changes.
- Start without a login and report `needs_setup`. A server that exits instead is shown as `failed`, and the runner starts it again and again.
- Keep the login on disk, so a restart does not sign the user out.
- `account.id` is opaque, stays the same after signing in again, and is never reused for another account. Do not use a phone number, an email address or a plain hash of one.
- `message` is saved and shown by apps. Never put a sign-in code or link with a secret in it. Show the code on the computer itself.
- Do not write to standard output; it carries MCP messages.
- Stop when standard input closes. The runner allows one process per server, and waits for the old one to end.

To send events, use [MCP Events](https://github.com/modelcontextprotocol/ext-events) (`io.modelcontextprotocol/events`, MCP `2026-07-28`). Push and poll both work.

- Give each event an `eventId` that stays the same when it is sent again.
- Support a cursor. Without one, events are lost while the server or the runner is down, and the app sees a gap.
- When events before the ones you return may be missing, for example because the service keeps no history, return `truncated: true`. The app sees a gap.
- A cursor belongs to one account. Refuse it while another account is signed in, and never answer it with that account's events. Then nobody's messages are mixed up when two people use one computer.
- Leave out what the account sent itself, or offer an argument that does. An app that answers messages could otherwise answer itself.
- Refuse a subscription with a clear reason. The app shows it, so it must hold no secret.
- The runner reads the status before it saves each event, so keep that read quick.
- An event with a changed description or arguments is noticed within about a minute.

[`chat-server.ts`](../apps/sample-mcp-server/src/chat-server.ts) is a complete example without a network or a real account.

## Try it

This runs the sample chat server through the reference control plane. First follow steps 1 to 3 of the [tutorial](control-plane/tutorial.md), so that a runner is paired and `HCP_ADMIN_TOKEN` is set. Set `MACHINE` to the `credential_id` that step 3 prints.

Build the sample, add it to `local_servers` in that runner's configuration, and restart the runner:

```json
{
  "id": "chat",
  "label": "Sample chat",
  "command": "node",
  "args": ["/absolute/path/to/apps/sample-mcp-server/dist/chat-server.js", "--home", "/tmp/sample-chat"],
  "allowed_events": ["message_received"]
}
```

```sh
# The app shows needs_setup, and then ready with the account
curl -s "http://127.0.0.1:8787/admin/local-servers?credential_id=$MACHINE" -H "Authorization: Bearer $HCP_ADMIN_TOKEN"
node apps/sample-mcp-server/dist/chat-server.js signin work --home /tmp/sample-chat

# Copy tool_revision and account_id from the list
curl -s -X POST http://127.0.0.1:8787/admin/local-servers/call \
  -H "Authorization: Bearer $HCP_ADMIN_TOKEN" -H "content-type: application/json" \
  -d "{\"credential_id\":\"$MACHINE\",\"server_id\":\"chat\",\"tool\":\"send_message\",\"tool_revision\":\"<revision>\",\"account_id\":\"<account id>\",\"arguments\":{\"chat\":\"family\",\"text\":\"Hello\"}}"
```

Sign in as somebody else and send the same request again: the answer is `not_sent` with `account_changed`.

Then receive a message. Sign in as `work` again and copy `event_revision` and `account_id` from the list:

```sh
curl -s -X POST http://127.0.0.1:8787/admin/local-servers/subscriptions \
  -H "Authorization: Bearer $HCP_ADMIN_TOKEN" -H "content-type: application/json" \
  -d "{\"credential_id\":\"$MACHINE\",\"items\":[{\"server_id\":\"chat\",\"event\":\"message_received\",\"event_revision\":\"<revision>\",\"account_id\":\"<account id>\",\"arguments\":{}}]}"

node apps/sample-mcp-server/dist/chat-server.js receive family "Good morning" --home /tmp/sample-chat
curl -s "http://127.0.0.1:8787/admin/local-servers/events?credential_id=$MACHINE" -H "Authorization: Bearer $HCP_ADMIN_TOKEN"
```

Stop the runner, receive another message and start the runner again: the message still arrives.

## Limits

| Item | Limit |
| --- | --- |
| Tool and event lists of all servers together | 512 KiB. The server that goes over it is `failed` |
| Arguments of one call | 256 KiB |
| Result of one call | 512 KiB |
| Saved results | 16 MiB. The oldest results go first; their outcomes stay |
| `timeout_ms` | 1 hour |
| Subscriptions of one connection | 200 |
| One event | 256 KiB. A larger one becomes a gap |
| One message with events | 50 items and 512 KiB |
| Events waiting on the computer | 16 MiB. Then the runner stops reading until you confirm; only events without a cursor are lost |

- A second runner process cannot start a second copy of a server on macOS and Linux. On Windows this is not guaranteed after a runner is killed.
- An account switch in the same instant as a call or an event cannot be ruled out.
- A server that keeps failing inside while it looks for events is asked again and again, but is not shown as rejected.
- A runner that starts without a network ends, and the background service starts it again. Events with a cursor are read once it is connected; others are lost until then.
