# HCP 0.14.0

Upgrade the protocol, SDK and runner together. The wire version remains `hcp.v0`. Existing 0.13.0 runners lack the new sign-in methods even when they advertise account binding.

## Protected sessions

- Codex can check native personal access tokens for individual workspace seats, API project keys and workload identities mapped to ChatGPT workspaces. API project checks require model listing and a rejected request for a different project. Reauthorize after key rotation.
- Claude Code can use a profile-specific Anthropic API key. The API organization is the observed subject. Stored personal logins remain unsupported.
- Antigravity does not identify the session account. Profiles with an invalid `AGY_ADC_AUTH` value or an explicit credential file without ADC enabled now refuse launch to prevent accidental use of the machine login.
- Login checks time out even when the provider ignores cancellation. A late result cannot authorize another turn.

See [provider authentication](../provider-authentication.md) for credential handling and restrictions. Use the [live checks](../native-providers.md) on controlled profiles before rollout. Passing package tests does not establish live account isolation or a consumer's right to use a subscription.
