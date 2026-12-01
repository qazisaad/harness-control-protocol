# Background service, updates, keep-awake and machine health

By default `hcp-runner connect <url>` runs in the terminal that started it. Close the terminal and the machine goes offline. Once a connection is approved, the runner can run as a per-user background service instead.

## One-command setup

With Node.js 22 or newer installed, run the exact version supplied by your app:

```sh
npx --yes @harness-control/runner@0.8.2 setup https://your-app.example/hcp/runner
```

This downloads the runner without a global installation, discovers coding agents, reuses saved setup, opens browser approval when necessary, and installs a verified background service on macOS/Linux. The command exits after that service connects; the terminal may then close. Running the same app-provided command again updates the shared background runtime to that exact version and reconnects the selected endpoint. Updates restart all installed HCP services, so finish active turns first. A failed update rolls back to the previous version. Pairing failure restores an existing service.

Windows uses a foreground connection because background services are not supported there. To choose a terminal connection explicitly, append `--foreground` and keep that terminal open. An existing terminal runner must be stopped with Ctrl+C first; setup will not kill it. Use the following command to stop/remove a background service while keeping its saved setup:

```sh
npx --yes @harness-control/runner@0.8.2 service uninstall https://your-app.example/hcp/runner
```

Node.js itself and coding-agent sign-in are prerequisites, not installed or bypassed by setup. A website cannot install the runner directly; setup still requires this one terminal command.

## Run in the background

```sh
hcp-runner connect https://your-app.example/hcp/runner   # first time: approve in the browser
# press Ctrl+C once it is connected, then:
hcp-runner service install https://your-app.example/hcp/runner
hcp-runner service status  https://your-app.example/hcp/runner
hcp-runner service uninstall https://your-app.example/hcp/runner
```

`service install` uses the configuration `connect` saved for that URL (`~/.hcp-runner/connections/<key>/runner.json`) and its credentials. It refuses when the connection is not approved yet, or when a terminal runner still owns the connection (one runner per connection; see [runner ownership](runner-ownership.md)).

| | macOS | Linux |
| --- | --- | --- |
| Service | LaunchAgent `dev.harness-control.runner.<key>` in `~/Library/LaunchAgents` | systemd user unit `hcp-runner-<key>.service` in `~/.config/systemd/user` |
| Starts | at login | at login (`default.target`) |
| Restarts | after a crash (non-zero exit), at most every 10 s | `Restart=on-failure`, every 10 s |
| Logs | `~/.hcp-runner/logs/runner-<key>.log` | same |

Windows is not supported; `service` exits with a clear message and the terminal runner keeps working. On Linux, systemd stops user services at logout unless you run `loginctl enable-linger "$USER"`. The install copies your shell's `PATH` into the service so it finds `npm`, `git` and agent CLIs; reinstall after moving them. The service uses the Node that ran `service install`.

The install is kept only if the runner connects. The runner writes `runner-ready.json` in the connection folder after it authenticates and opens its control-plane connection. If that does not happen within 90 seconds, the service is removed again and the log path is printed.

## Safe updates

Background services run a pinned copy of the runner, not your global install or the npx cache:

```text
~/.hcp-runner/runtime/<version>/        one npm prefix per exact version
~/.hcp-runner/runtime/current -> <version>
```

`hcp-runner update [--version x.y.z]` (default: npm's latest):

1. installs the version beside the current one in a private folder, then renames it into place;
2. runs `node <new runner> version` with the service's Node: a broken install stops here, and nothing else changes;
3. points `current` at the new version in one atomic rename and restarts every installed runner service;
4. keeps it only if every service writes a fresh `runner-ready.json` with the new version within 90 seconds;
5. otherwise points `current` back, restarts the services and reports both results.

After a successful update only the new and previous versions are kept. A restart stops in-flight turns the same way Ctrl+C does. `update` only changes background services; for a terminal runner, update the global package with npm.

The connection check in step 4 also catches a version the control plane refuses, for example one whose protocol schema digest it does not accept.

## Keep-awake

While at least one agent turn is running, the runner blocks idle sleep and lets it go as soon as none is:

- macOS: `caffeinate -i -w <runner pid>`
- Linux: `systemd-inhibit --what=idle … tail --pid=<runner pid>` (skipped with one log line when unavailable)

Only idle sleep is blocked: closing the lid or choosing Sleep still sleeps. The inhibitor watches the runner's PID, so it ends even when the runner crashes or is killed. `src/host/keep-awake.ts` owns it; it follows the running-turn count from `HarnessSessionManager.subscribeActiveTurns`.

## Machine health

The runner advertises the `machine_health` capability in `host.hello`. A control plane opts in by sending `machine_health_interval_seconds` (60 or more) in `host.accepted`. The runner then attaches `machine_health` to a heartbeat at most that often. It also sends one extra heartbeat with a fresh sample soon after a turn fails, at most once every 10 seconds. There is no extra timer or message type.

```json
{
  "sampled_at": "2026-11-29T00:00:00.000Z",
  "cpu": { "load_average_1m": 2.35, "logical_cores": 8 },
  "memory": { "total_bytes": 17179869184, "available_bytes": 536870912, "pressure": "critical" },
  "disks": [{ "workspace_ids": ["repo"], "includes_runner_home": true, "total_bytes": 499963174912, "free_bytes": 1073741824 }],
  "conditions": ["memory_low", "disk_low"]
}
```

- `memory`: on macOS from the kernel memory status (the figure `memory_pressure` prints), because `freemem` excludes reclaimable cache; on Linux from `MemAvailable`. `memory_low` means critical pressure (Linux: less than 5% available).
- `disks`: one entry per volume that holds a registered workspace or the runner's own state. `disk_low` means less than 2 GiB free.
- `cpu` is absent on Windows, which has no load average.
- While the latest sample has a condition, heartbeats report `status: "degraded"`.

The runner owns the thresholds, so control planes show `conditions` as the cause instead of re-deriving them. Without the opt-in, heartbeats are unchanged.
