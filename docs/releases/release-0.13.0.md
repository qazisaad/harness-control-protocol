# HCP 0.13.0

Upgrade protocol, SDK and runner together. The protocol remains `hcp.v0`. Regenerate pinned message schemas and check the pairing schema digest before reconnecting an existing installation.

## Require one login for a session

A control plane can now ask a capable runner for [provider authentication evidence](../provider-authentication.md). When a user chooses a profile, the control plane checks ownership and permission, then sends that exact binding with the session start. The runner checks it again before provider operations. On a new login generation, stop dispatch and obtain a fresh authorization. Retrying without the binding removes the protection.

The included driver can prove eligible personal Codex logins. Unverified logins cannot run protected sessions. Inspect the [driver limits](../provider-authentication.md#which-agents-can-prove-a-login) before rollout. A matching login proves neither subscription ownership by an application user nor eligibility for a particular use.

## Upgrade and recovery

- Roll out readers before enabling protected starts. A runner that lacks the capability cannot accept protected work. Existing unbound conversations need a new session to become protected.
- Once a runner persists login bindings, older versions cannot read that state. Keep the updated state and use a compatible runner for recovery. Reconcile work that may already have started before retrying.
- This release includes structured Codex output handling for optional fields, Git observations on isolated checkouts and journaled runner state updates. Consumers that applied those fixes locally should remove their backports when upgrading.
