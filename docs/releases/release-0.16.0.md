# HCP 0.16.0

The runner can now keep MCP servers running on your computer, outside any coding session. An app can call their tools and receive their events over the connection the runner already has. See [local servers](../local-servers.md).

- **Tools.** The app calls a tool at most once. When a connection or the runner fails in the middle, the app is told the outcome is unknown; the call is never repeated by itself.
- **Events.** The runner saves each event before it sends it, so a lost connection or a restart does not lose it.
- **You decide.** Only the computer's owner can add a server, in the runner configuration. All its tools are allowed unless `allowed_tools` names fewer; no event is sent unless `allowed_events` names it.
- **Sign-in stays on the computer.** An app can lock calls and events to the account it was set up for, so switching accounts does not send as the wrong person.

## Before you upgrade

- `protocol_schema_sha256` changes. A control plane that pins it must update its pin and its runner install command together.
- A control plane that does not opt in receives none of the new messages.
- Once local servers are configured, earlier runners refuse the state file. A rollback starts with a new, empty one; keep the old file.
- Control planes must answer WebSocket pings, as every standard WebSocket server does. The runner now replaces a connection on which nothing arrives.

Details are in [compatibility](../compatibility.md#0160).
