---
name: npm-publish
description: Publish the @harness-control protocol, sdk and runner packages to npm using browser authentication (no authenticator code or token). Use when asked to publish, release to npm, or finish a release after `npm run release:check`.
---

# Publish HCP packages to npm

The three packages are released together at one version (see `docs/maintainers/release-process.md`). Publishing is public and permanent: publish only when the person asked for it, from merged `main`.

## Why a helper is needed

npm offers browser authentication for sign-in and for publish 2FA only when it runs in a terminal. In an agent's non-interactive shell (piped or no stdin), it skips the browser and fails with `EOTP` ("requires a one-time password from your authenticator"). The person signs in with the browser, not an authenticator app, so never ask them for a code or token.

`scripts/publish-browser-auth.sh` runs each npm command inside a pseudo-terminal (`script`), reads the `https://www.npmjs.com/auth/...` or `/login/...` link npm prints, and opens it in the default browser. The person approves there, and the command finishes.

## Steps

1. Confirm the release is merged: the checkout is on `main`, clean, and equal to `origin/main`.
2. Build and validate the candidates if `dist/release/manifest.json` is missing or older than `HEAD`:
   ```bash
   npm run release:check
   ```
   Do not use `npm run release:publish` from an agent shell. It re-runs validation and then calls `npm publish` without a terminal, so it fails with `EOTP`.
3. Publish with browser approval. Run it in the background, because each package waits for the person to approve in their browser:
   ```bash
   .codex/skills/npm-publish/scripts/publish-browser-auth.sh
   ```
   - It signs in first if `npm whoami` fails (`--login-only` does just that).
   - It checks every tarball against the manifest hash, then publishes protocol, sdk and runner in order.
   - It skips a version that is already on the registry, so it can be re-run after an interruption. Never republish or replace a published version; use a new version if contents must change.
   - Tell the person a browser tab opened for each package and that they need to approve it there.
4. Verify each package: `npm view @harness-control/<name>@<version> version dist.integrity`.

## Notes

- macOS `script` takes `script -q <log> <command...>`; Linux takes `script -q -c "<command>" <log>`. The helper handles both.
- If no link appears, read the log path the helper prints. A 403 or 404 means the signed-in account lacks publish access to the `@harness-control` scope.
