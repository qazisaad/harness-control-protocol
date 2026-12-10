# 0.11.4

Protocol, SDK and runner are released together at 0.11.4. The wire version remains `hcp.v0`, and `protocol_schema_sha256` is unchanged (`6f6817dc92e85acf4495a6c6df334590f244f63f4673e1be5d88b32c3083cf0e`).

## Runner

- A runner that restarts (for example during `hcp-runner update`) now closes the sessions its previous process left open. Their coding agents stopped with that process, but the old process never recorded it, so a later stop got `session_not_found` and the control plane never learned how the turn ended. A turn left waiting for approval stayed open in the control plane forever.
- The new process records the missing end only when the control plane asks about one of those sessions with a snapshot request, a stop or a cancel. An unfinished turn gets `turn.failed` with code `runner_restarted`, then the session gets `session.exited` with reason `runner_restarted`. Answering only on request means the runner reports only sessions the control plane still owns.
- Sessions kept for a saved MCP review still follow that review's recovery.

## Upgrade

- No control-plane change is needed. Update runners to 0.11.4.
