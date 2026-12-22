# Binding work to one provider login

An app can require that a session runs under one exact login on the employee's machine. The runner proves the login with the coding agent's own runtime, holds the session to it, and refuses the work when it cannot. No token, email, name or path crosses the wire, and the runner never copies or stores credentials.

This is separate from [account capacity](account-capacity.md). Usage account keys are for display and never authorize work.

## Use it

1. Check that `host.hello` lists `provider_authentication_binding`.
2. Send `host.accepted` with `provider_authentication: true`. Provider snapshots then carry `authentication`.
3. Copy an observed `binding` into `required_authentication` on `harness.session.start`.

A runner without the capability cannot enforce the requirement: older runners reject the unknown field, and the SDK refuses to send it. Leaving the field out is explicit unprotected use, and behaves as before.

| `authentication.status` | Meaning |
| --- | --- |
| `observed` | `binding` names the login. `verified_subject_ref` and `identity_scope` are digests; compare them, do not read them. |
| `unverified` | No proof. `reason` is `unsupported`, `unauthenticated`, `conflicting_credentials`, `isolation_unproved` or `probe_failed`. |

`binding_generation` changes whenever the login ends: another login, a sign-out, a login that can no longer be proved, or changed instance configuration. It is never reused, even when the first person signs in again. Grant access to the whole binding.

## What the runner enforces

- A fresh identity probe runs before every protected start, turn, resume, history operation, fork and MCP continuation. A cached result never admits work.
- The process that runs the model is checked too, before its first prompt and before every later turn.
- A retained conversation keeps its login for life. It cannot be continued without the requirement, under another login, or gain a requirement later.
- When a login change is seen, sessions bound to it accept nothing more, their running turn is cancelled, and they stop. Other logins and unprotected sessions continue. A turn that may have run is never repeated.
- Cancelling, stopping, retiring a conversation and reading content the runner already holds stay possible.

| Refusal | `error.code` |
| --- | --- |
| The login is not proved now | `provider_authentication_unverified` |
| The login, or its generation, is another one | `provider_authentication_binding_changed` |
| This agent or release cannot prove a login | `provider_authentication_unsupported` |

A refused start is a nack with `not_applied: true`. A refused turn is `turn.failed` without a `turn.started`. A turn that was already running ends as `turn.cancelled` with `exit_reason: "provider_authentication_binding_changed"`, or as `turn.failed` with the same code; treat its effects as unknown.

## Which agents can prove a login

| Agent | Status |
| --- | --- |
| Codex, ChatGPT login in a personal workspace | Supported on releases that report the account and workspace (0.166.0 or later). |
| Codex, ChatGPT login in a business workspace | `isolation_unproved`. After a token refresh or a 401, a running Codex reloads the stored login when the workspace matches, without comparing the person. |
| Codex, API key, agent identity, externally supplied ChatGPT tokens, Bedrock or another cloud | `unsupported`. Codex reports the kind of sign-in, but the runner has no proof for its account. |
| Codex with `CODEX_ACCESS_TOKEN` or `CODEX_API_KEY` set | `conflicting_credentials`. The variable can override the profile's login. |
| Codex, workload identity | `unsupported`. See [workload identity](#workload-identity). |
| Claude, any sign-in | `unsupported`. The pinned Agent SDK (0.3.267) reports an email, an organization name and the kind of backend, but no stable account identifier. This includes API keys, Bedrock, Vertex, Foundry and workload identity. |
| Antigravity, Google login or Google Cloud | `unsupported`. With agy 1.6.2 a fresh profile directory still saw the operating-system user's login. ACP did not report a stable session account. |
| OpenCode, ACP | `unsupported`. The runner has no supported identity readback for them. |

`method` reserves `api_key`, `cloud_provider` and `workload_identity`, but no agent produces them in this release. A consumer must not offer them as protected choices. All of these sign-ins keep working for sessions without `required_authentication`.

Two Codex instances must not share a home folder, an alias of it, or one `auth.json`. The runner compares locations and file identity; it does not open the file.

### Workload identity

The following routes require separate verification. This records what a driver would need, from reading the vendors' published code; no workload login was tested.

- **Codex, ChatGPT workspace: the viable candidate.** Codex 0.179.0 selects workload identity from `OPENAI_FEDERATION_RULE_ID` with a token file or a SPIFFE socket, and then ignores the stored login. It keeps the first account, user and membership for the life of the process and rejects a refresh that returns another, which is the isolation a business workspace login lacks. `account/read` can report the user and workspace. A driver must still separate this from other external tokens, which Codex reports the same way (`chatgptAuthTokens`), decide which environment settings belong to the instance, and be tested against a real federation rule.
- **Codex, OpenAI API project: not provable yet.** Codex pins the service account and project internally, but its app-server reports only an API key.
- **Claude: not provable yet.** The pinned Claude executable contains workload identity settings (`ANTHROPIC_FEDERATION_RULE_ID`, `ANTHROPIC_SERVICE_ACCOUNT_ID`), but the Agent SDK does not report which account was used. Configured values are a request, not proof.

- **Antigravity.** A separate `agy login --status` process cannot prove which identity a running ACP session uses. A credential path cannot establish that either. See [Google Cloud configuration](provider-setup.md#antigravity-sign-in).

## Limits

- Each protected operation starts a short-lived Codex app-server and lets Codex look up its workspace, which takes time and needs a network connection.
- A change is noticed at the next probe. A login that changed and changed back between two probes keeps its generation, because the proved login is the same.
- A profile that is removed and added again under the same ID gets a new generation only if the runner started once without it.
- Once a runner has stored a binding, runners from before this feature refuse its state file. Without protected use, or opted-in snapshots, the file keeps its earlier shape.
