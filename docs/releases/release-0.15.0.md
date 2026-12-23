# HCP 0.15.0

Upgrade the protocol, SDK and runner together. The wire version stays at `hcp.v0`. Existing private runner configurations keep their current behavior.

## Restricted exports

Use [restricted API export](../../README.md#restricted-api-export) for an operator-isolated runner. The new capability `restricted_api_export_v1` requires locally configured workspaces and profiles. The runner disables automatic profile discovery and requires an API key binding to start a session. Consumers that require this capability must upgrade their shared runners first.

Operators remain responsible for isolating files, credentials and system access. The capability cannot certify host isolation, account ownership or billing arrangements.

## Maintenance

The runner tolerates a Claude Code startup redraw notice and requires ws 8.23.4 or later within version 8. The development lockfile also updates Convex, cross-spawn and Hono.
