# HCP 0.15.2

Use the team command supplied by your control plane. It contains the endpoint and connection ID, never an API key.

- Choose `--docker` for a second installation on a computer with a private runner. Docker runs as a non-root user with a persistent named volume. No host folders or Docker socket are mounted. The initial download includes the runner and tested Codex and Claude Code binaries. For local development the container forwards the selected loopback port to host.docker.internal. The host must allow that connection.
- Choose `--isolated` only inside a dedicated environment with its own OS user, no private credentials and the coding agents installed. This mode does not create an OS sandbox.
- Enter an absolute path inside the environment or a credential-free HTTPS Git URL. For private projects, prepare a checkout in that environment first. In Docker use a second terminal and the printed container name, for example `docker exec -it NAME bash`. Persist team projects under /home/node. Never copy personal credentials.
- Choose installed agents and enter organization keys at the hidden prompts. Codex also needs a project ID. Secrets are stored locally in the runner's private configuration or agent home. Anyone with access to that user or volume may be able to access those keys. Use scoped credentials and trusted repositories only.
- Follow the pairing link. The deployment operator must verify isolation independently. Keep this terminal open. To edit, stop the idle runner, repeat the same command and decline keeping the current configuration. A different OS user or Docker host has different storage. Removed folders and provider homes remain on disk. Rotate revoked keys at the provider and remove old local data separately.

This command uses the existing restricted API export. No new protocol fields or automatic authorization are introduced.
