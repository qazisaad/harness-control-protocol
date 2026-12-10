# 0.11.2

Protocol, SDK and runner are released together at 0.11.2. The wire version remains `hcp.v0`, and `protocol_schema_sha256` is unchanged (`6f6817dc92e85acf4495a6c6df334590f244f63f4673e1be5d88b32c3083cf0e`).

## Runner

- The demand socket a sleeping runner keeps open to its wake relay now sends a WebSocket ping every 30 seconds (`DEMAND_KEEPALIVE_MS`). If the previous ping got no pong, the runner terminates the socket and reconnects it, and reports the demand source as unavailable meanwhile. Before, a socket that died silently (for example after a network change or sleep) stayed open on the runner side, so wake pushes were never delivered and the runner stayed asleep.

## Upgrade

- No control-plane change is needed. Update runners to 0.11.2.
