---
name: hcp-local-server
description: Build an MCP server that an HCP runner keeps running on a person's computer, so that an app can call its tools and receive its events (triggers). Use when asked to make a local MCP server or local server for HCP, `hcp-runner` or an app that uses it; to connect a chat account, local database, device or program on this computer to such an app; or to add sign-in status or events to an existing MCP server for that purpose.
---

# Build an HCP local server

An HCP runner starts the server as a child process on its owner's computer, talks MCP over standard input and output, and passes its tools and events to an app. The computer opens no port.

[Local servers](https://github.com/qazisaad/harness-control-protocol/blob/main/docs/local-servers.md) owns the rules, settings and limits. Read "For the computer's owner" and "For server authors" before you write code. ([Plain text](https://raw.githubusercontent.com/qazisaad/harness-control-protocol/main/docs/local-servers.md).)

## Decide what it needs

| Need | Build |
| --- | --- |
| Tools only, no login | Any stdio MCP server, in any language. If one exists for the service, use it as it is and go to [Connect it](#connect-it) |
| A login | Also the status resource `hcp://local-server/status`, with an account ID when the service has accounts |
| Something that happens here starts work in the app | Also MCP Events. The runner is tested with the TypeScript library, `@modelcontextprotocol/server` 2.6.0 |

Prefer the service's official API. Check that its terms allow automated use, and tell the user if they do not, or if the only library is unofficial.

Ask the user only what the service and the code cannot tell you. Usually that is which actions the app may take and which events it needs.

## Build it

For a login or events, start from the [sample chat server](https://github.com/qazisaad/harness-control-protocol/blob/main/apps/sample-mcp-server/src/chat-server.ts) ([plain text](https://raw.githubusercontent.com/qazisaad/harness-control-protocol/main/apps/sample-mcp-server/src/chat-server.ts)). Keep how its status, events and sign-in command work together, and replace its pretend service. It needs Node.js 22, `@modelcontextprotocol/server@2.6.0` and `zod@4`. Plain JavaScript works too, and needs no build.

**Sign-in and accounts**

- **Sign-in is a separate command** that the owner runs in a terminal, such as `my-server signin`. A QR code or one-time code is shown there. The running server only sees that the saved login changed, and announces it on the status resource.
- **Both commands use the same data folder.** Use a fixed default in the owner's home folder, readable only by the owner. The sample's default, the current folder, does not work here: a runner starts the server in a private folder of its own.
- **Without a login the server keeps running** and reports `needs_setup`. Do the same when the owner has to act for another reason: the service refuses the saved login, or a program on this computer is not started. Say in the message what to do.
- **The account ID is opaque.** Use the service's internal ID. If it only knows a phone number or an address, make a random ID and keep the list of IDs apart from the login, so that the same person gets the same ID after signing out and in.
- **Work only for the account in the status.** Other people who use this computer are not listened to until they sign in.

**Connection to the service**

- Open it once, outside the function given to `serveStdio`, and close it when standard input ends. Otherwise the process may not stop.
- If the status depends on it, wait about a second at most for the first connection before you answer.
- Do not read a long, quiet stream with Node's `fetch`, which ends it after five minutes. Use `node:http` or a library that keeps it alive, and connect again when it ends.

**Events**

- **They need a cursor that belongs to one account.** If the service has a history, use its own position, so that events from the time the computer was off still arrive.
- **If the service only pushes**, save each event to SQLite or a file before you offer it, and use the position there. If it also keeps no history, events from the time the server was off or disconnected are lost. Then return `truncated: true` from `check` with the first batch after such a time, which the app sees as a gap, and tell the owner about this limit.
- **An event keeps its ID when it is read again.** Use the service's ID.
- **Leave out what the account sent itself**, so an app that answers messages does not answer itself.

**Tools**

- **A tool that did nothing says so with `isError`.** When the outcome of a send is unknown, say that it may have been sent, and do not repeat it inside the tool.
- **Descriptions are for the app's agent.** Say what the tool does and what it changes. An app may ask its user again when a description or the input changes, so put nothing in them that varies, such as a date.
- **Logs go to standard error.** Standard output carries MCP only.

## Check it

Copy [`scripts/check-local-server.mjs`](scripts/check-local-server.mjs) into the project and run `npm install --save-dev @modelcontextprotocol/client@2.6.0`. For a server in another language, use a small Node.js folder next to it. The script uses the server as a runner does.

```sh
node check-local-server.mjs -- node /absolute/path/to/server.js

# The trigger makes one event happen, the switch signs in to a second account, and the call is really made
node check-local-server.mjs --event message_received \
  --trigger "node server.js receive family hello" \
  --switch-account "node server.js signin second" \
  --call '{"name":"send_message","arguments":{"chat":"family","text":"Hello"}}' \
  -- node /absolute/path/to/server.js
```

- Use test accounts and a test data folder. If a real service cannot be used for this, write a small pretend one, and say what was not tested with the real one.
- The trigger has to go through the service. One that writes into the server's own store hides lost events.
- Add `--no-history` only for a service that keeps no history. The script then expects the gap.
- Ask before a `--call` that reaches a real person or changes real data.

The work is done when the check ends with exit code 0 with every option that applies, and each tool was called. Tell the owner each line that says `not run` or `LIMIT`.

## Connect it

Changing the runner's settings and restarting it affects everything that runs through it. Show the owner the entry and get their agreement first.

1. Find `runner.json` of the right app. Each folder in `~/.hcp-runner/connections/` is one connection; its `control_plane_url` says which app it is for. Two folders can have the same address: `hcp-runner service status <url>`, or the newest `runner-ready.json`, shows which one is in use. Read only the fields you need: `env` values can be secrets.
2. Add an entry to `local_servers` and keep everything else. Use absolute paths, also for `command` if a background service may not find it. List the tools the app needs in `allowed_tools`, and the events in `allowed_events`: without that list the app gets no events.
3. Run the app's setup command again, with version 0.16.0 or newer. It updates and restarts the background runner and keeps its settings. It first waits for running coding agents. A runner in a terminal is stopped with Ctrl+C and started again.

   ```sh
   npx --yes @harness-control/runner@0.16.0 setup <control_plane_url>
   ```
4. Look in the app. On `needs_setup`, the owner runs the sign-in command. On `failed`, read `server.log` in the server's private folder, `local-servers/<id>` inside that connection's folder. It can hold a sign-in code, so do not repeat it.

How to use the server from here on is up to the app.
