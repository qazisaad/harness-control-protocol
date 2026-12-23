# Binding work to one provider login

An app can require that a session runs under one exact login on the employee's machine. The runner proves the login with the coding agent's own runtime, holds the session to it, and refuses the work when it cannot. The binding contains no token, email, name or path. Keep local runner configuration private. API checks use credentials locally and contact the provider directly.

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
| Codex, native personal access token | `subscription` when the process reports `personalAccessToken` and identifies the user and workspace. This also covers individual seats in a shared workspace. |
| Codex, API key | `api_key` requires a separate home and `OPENAI_PROJECT` on the profile. The runner reads the active API key in memory from Codex. It checks model listing for the intended project and requires a project mismatch for a control project. The binding identifies the key within its project. |
| Codex with `CODEX_ACCESS_TOKEN` or `CODEX_API_KEY` set | `conflicting_credentials`. Environment overrides are separate from a native personal access token login. |
| Codex, workload identity | `workload_identity` for a verified ChatGPT workspace identity. API service account federation remains unsupported. |
| Claude, direct Anthropic API | `api_key` requires `ANTHROPIC_API_KEY` on the instance, model listing permission, organization identification from Anthropic and confirmation of host-managed credentials by the running process. The subject represents the organization. |
| Claude stored sign-in, cloud backends and other Codex sign-ins | Unsupported for protected use. A stored Claude login can change while a process runs. |
| Antigravity, Google login or Google Cloud | `unsupported`. With agy 1.6.2 a fresh profile directory still saw the operating-system user's login. ACP did not report a stable session account. |
| OpenCode, ACP | `unsupported`. The runner has no supported identity readback for them. |

Consumer applications must check the actual observation before offering a protected choice. The method alone cannot prove that an organization authorized a key or that a particular person owns a subscription. The runner does not currently produce `cloud_provider`.

Two Codex instances must not share a home folder, an alias of it, or one `auth.json`. The runner compares locations and file identity; it does not open the file.

### Workload identity

- **Codex.** Configure `OPENAI_FEDERATION_RULE_ID` and the provider's token file or SPIFFE settings on the instance. Do not inherit these settings from the parent runner or combine them with `OPENAI_PROJECT`. The app-server must report external ChatGPT authentication and identify the user and workspace. Test with your actual federation rule before rollout.
- **Claude.** Federation settings alone cannot establish the identity used by the running SDK. Use the verified direct API path only where authorized.
- **Antigravity.** A separate `agy login --status` process cannot prove which identity a running ACP session uses. A credential path cannot establish that either. See [Google Cloud configuration](provider-setup.md#antigravity-sign-in).

## Limits

- Each protected Codex operation starts a short-lived app-server and lets Codex look up its workspace, which takes time and needs a network connection.
- A change is noticed at the next probe. A login that changed and changed back between two probes keeps its generation, because the proved login is the same.
- A profile that is removed and added again under the same ID gets a new generation only if the runner started once without it.
- Once a runner has stored a binding, runners from before this feature refuse its state file. Without protected use, or opted-in snapshots, the file keeps its earlier shape.

## Displaying a profile's billing method

On a ready profile, the runner can report a display hint in the existing `auth.type` field. Codex login status can indicate ChatGPT or an API key. Claude Code can report a known subscription plan, an API key or a cloud provider. Antigravity configured for application default credentials reports a cloud provider. Ordinary Google sign-in and unsupported profiles leave the method unknown.

These are sign-in methods, not invoices. Prefer a current observed binding when present. Never use a hint to identify the payer, establish ownership, approve a profile, or construct a required authentication binding. Refresh the profile after switching accounts. The hint contains no raw login output or account identifier.
