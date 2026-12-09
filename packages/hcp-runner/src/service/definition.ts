import { basename, join } from "node:path";

import { SERVICE_STOP_TIMEOUT_SECONDS } from "../host/drain.js";
import { HCP_RUNNER_SERVICE_NAME_ENV } from "../ownership.js";

/** Everything a background service definition contains. All paths are absolute. */
export type ServiceSpec = {
  /** launchd label or systemd unit name (without `.service`). */
  name: string;
  nodePath: string;
  /** The runner entry inside the stable `runtime/current` link, so an update never rewrites the definition. */
  entryPath: string;
  configPath: string;
  logPath: string;
  workingDirectory: string;
  /** The installing shell's PATH: services start with a minimal PATH that lacks npm, git and agent CLIs. */
  path: string;
};

/** One background service per saved connection, named after the connection directory's key. */
export function serviceName(platform: "darwin" | "linux", connectionDirectory: string): string {
  const key = basename(connectionDirectory);
  return platform === "darwin" ? `dev.harness-control.runner.${key}` : `hcp-runner-${key}`;
}

/** The connection key encoded in a service name, or `undefined` for an unrelated definition. */
export function connectionKeyOf(platform: "darwin" | "linux", fileName: string): string | undefined {
  const match = platform === "darwin" ? /^dev\.harness-control\.runner\.([a-f0-9]{16})\.plist$/.exec(fileName) : /^hcp-runner-([a-f0-9]{16})\.service$/.exec(fileName);
  return match?.[1];
}

export function runnerLogPath(home: string, connectionDirectory: string): string {
  return join(home, ".hcp-runner", "logs", `runner-${basename(connectionDirectory)}.log`);
}

function programArguments(spec: ServiceSpec): string[] {
  return [spec.nodePath, spec.entryPath, "run", "--config", spec.configPath];
}

function xml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

/**
 * A per-user LaunchAgent. It starts at login and restarts the runner only after a crash
 * (non-zero exit); a clean stop, such as `hcp-runner service uninstall`, stays stopped.
 * ExitTimeOut lets a stopping runner finish its running agent turns before launchd kills it.
 * Use Standard scheduling because the runner starts latency-sensitive CLI probes
 * and turns in response to user requests, including after an idle wake.
 */
export function launchdPlist(spec: ServiceSpec): string {
  const string = (value: string): string => `<string>${xml(value)}</string>`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  ${string(spec.name)}
  <key>ProgramArguments</key>
  <array>
${programArguments(spec).map(argument => `    ${string(argument)}`).join("\n")}
  </array>
  <key>WorkingDirectory</key>
  ${string(spec.workingDirectory)}
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    ${string(spec.path)}
    <key>${HCP_RUNNER_SERVICE_NAME_ENV}</key>
    ${string(spec.name)}
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <dict>
    <key>SuccessfulExit</key>
    <false/>
  </dict>
  <key>ExitTimeOut</key>
  <integer>${SERVICE_STOP_TIMEOUT_SECONDS}</integer>
  <key>ThrottleInterval</key>
  <integer>10</integer>
  <key>ProcessType</key>
  <string>Standard</string>
  <key>StandardOutPath</key>
  ${string(spec.logPath)}
  <key>StandardErrorPath</key>
  ${string(spec.logPath)}
</dict>
</plist>
`;
}

/**
 * systemd quoting: one double-quoted word with C-style escapes and `%` specifiers escaped.
 * Only ExecStart expands `$VAR`, so only its words escape `$`.
 */
function systemdWord(value: string, expandsVariables = true): string {
  if (/[\n\r]/.test(value)) throw new Error("Service paths cannot contain line breaks.");
  const quoted = value.replace(/\\/g, "\\\\").replace(/"/g, "\\\"").replace(/%/g, "%%");
  return `"${expandsVariables ? quoted.replace(/\$/g, "$$$$") : quoted}"`;
}

/** Path-valued settings take the rest of the line unquoted; only specifiers need escaping. */
function systemdPath(value: string): string {
  if (/[\n\r]/.test(value)) throw new Error("Service paths cannot contain line breaks.");
  return value.replace(/%/g, "%%");
}

/** A systemd user unit with the same restart rule as the LaunchAgent. */
export function systemdUnit(spec: ServiceSpec): string {
  return `[Unit]
Description=HCP runner (${spec.name})
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
ExecStart=${programArguments(spec).map(word => systemdWord(word)).join(" ")}
WorkingDirectory=${systemdPath(spec.workingDirectory)}
Environment=${systemdWord(`PATH=${spec.path}`, false)}
Environment=${systemdWord(`${HCP_RUNNER_SERVICE_NAME_ENV}=${spec.name}`, false)}
Restart=on-failure
RestartSec=10
TimeoutStopSec=${SERVICE_STOP_TIMEOUT_SECONDS}
StandardOutput=append:${systemdPath(spec.logPath)}
StandardError=append:${systemdPath(spec.logPath)}

[Install]
WantedBy=default.target
`;
}
