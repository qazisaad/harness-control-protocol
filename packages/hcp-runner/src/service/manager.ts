import { execFile } from "node:child_process";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

import { SERVICE_STOP_TIMEOUT_SECONDS } from "../host/drain.js";
import { connectionKeyOf, launchdPlist, systemdUnit, type ServiceSpec } from "./definition.js";

export type ServiceCommandResult = { code: number; stdout: string; stderr: string };
/** Runs one command with an argument array (no shell). The only boundary that touches the OS service manager. */
export type ServiceCommandRunner = (command: string, args: string[]) => Promise<ServiceCommandResult>;

// `bootout`, `systemctl restart` and `disable --now` block while the stopping runner finishes its
// running agent turns, so the limit covers the service stop timeout rather than a quick command.
const SERVICE_COMMAND_TIMEOUT_MS = (SERVICE_STOP_TIMEOUT_SECONDS + 60) * 1000;

export const execServiceCommand: ServiceCommandRunner = (command, args) => new Promise((resolve, reject) => {
  execFile(command, args, { timeout: SERVICE_COMMAND_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
    if (error && typeof error.code !== "number") { reject(error); return; }
    resolve({ code: error ? Number(error.code) : 0, stdout, stderr });
  });
});

/** Background services exist only for macOS (launchd) and Linux (systemd --user). */
export class ServiceUnsupportedPlatformError extends Error {
  override name = "ServiceUnsupportedPlatformError";
  constructor(platform: NodeJS.Platform) {
    super(`Background service is available on macOS and Linux, not ${platform}. Keep \`hcp-runner connect\` running in a terminal instead.`);
  }
}

/** The OS service manager refused a command. */
export class ServiceCommandError extends Error {
  override name = "ServiceCommandError";
}

export type ServiceState = { kind: "running"; pid: number } | { kind: "stopped" } | { kind: "not_loaded" };

/** The platform half of a background service: where its definition lives and how the OS loads it. */
export type ServiceManager = {
  platform: "darwin" | "linux";
  definitionPath(name: string): string;
  render(spec: ServiceSpec): string;
  load(name: string): Promise<void>;
  unload(name: string): Promise<void>;
  restart(name: string): Promise<void>;
  state(name: string): Promise<ServiceState>;
  /** Connection keys of every runner service definition installed for this user. */
  installedConnectionKeys(): Promise<string[]>;
  /** Extra guidance printed after install. */
  installNote?: string;
};

export function serviceManager(options: { platform: NodeJS.Platform; home: string; exec: ServiceCommandRunner; uid: number; env: NodeJS.ProcessEnv }): ServiceManager {
  const { exec } = options;
  const run = async (command: string, args: string[]): Promise<ServiceCommandResult> => {
    const result = await exec(command, args);
    if (result.code !== 0) throw new ServiceCommandError(`${command} ${args.join(" ")} failed (exit ${result.code}): ${(result.stderr || result.stdout).trim().slice(-800)}`);
    return result;
  };
  const keysIn = async (directory: string, platform: "darwin" | "linux"): Promise<string[]> => {
    let names: string[];
    try { names = await readdir(directory); }
    catch (error: unknown) {
      if (error instanceof Error && "code" in error && error.code === "ENOENT") return [];
      throw error;
    }
    return names.map(name => connectionKeyOf(platform, name)).filter((key): key is string => key !== undefined);
  };

  if (options.platform === "darwin") {
    const directory = join(options.home, "Library", "LaunchAgents");
    const domain = `gui/${options.uid}`;
    const print = (name: string) => exec("launchctl", ["print", `${domain}/${name}`]);
    return {
      platform: "darwin",
      definitionPath: name => join(directory, `${name}.plist`),
      render: launchdPlist,
      load: async name => { await run("launchctl", ["bootstrap", domain, join(directory, `${name}.plist`)]); },
      unload: async name => { if ((await print(name)).code === 0) await run("launchctl", ["bootout", `${domain}/${name}`]); },
      restart: async name => { await run("launchctl", ["kickstart", "-k", `${domain}/${name}`]); },
      state: async name => parseLaunchdState(await print(name)),
      installedConnectionKeys: () => keysIn(directory, "darwin"),
    };
  }
  if (options.platform === "linux") {
    const directory = join(options.env.XDG_CONFIG_HOME || join(options.home, ".config"), "systemd", "user");
    const unit = (name: string): string => `${name}.service`;
    return {
      platform: "linux",
      definitionPath: name => join(directory, unit(name)),
      render: systemdUnit,
      load: async name => {
        await run("systemctl", ["--user", "daemon-reload"]);
        await run("systemctl", ["--user", "enable", "--now", unit(name)]);
      },
      unload: async name => {
        const state = parseSystemdState(await exec("systemctl", ["--user", "show", unit(name), "-p", "LoadState", "-p", "ActiveState", "-p", "MainPID"]));
        if (state.kind !== "not_loaded") await run("systemctl", ["--user", "disable", "--now", unit(name)]);
      },
      restart: async name => { await run("systemctl", ["--user", "restart", unit(name)]); },
      state: async name => parseSystemdState(await exec("systemctl", ["--user", "show", unit(name), "-p", "LoadState", "-p", "ActiveState", "-p", "MainPID"])),
      installedConnectionKeys: () => keysIn(directory, "linux"),
      installNote: "systemd stops user services when you log out. To keep HCP running while logged out, run: loginctl enable-linger \"$USER\"",
    };
  }
  throw new ServiceUnsupportedPlatformError(options.platform);
}

export function parseLaunchdState(result: ServiceCommandResult): ServiceState {
  if (result.code !== 0) return { kind: "not_loaded" };
  const running = /^\s*state = running\s*$/m.test(result.stdout);
  const pid = /^\s*pid = (\d+)\s*$/m.exec(result.stdout)?.[1];
  return running && pid ? { kind: "running", pid: Number(pid) } : { kind: "stopped" };
}

export function parseSystemdState(result: ServiceCommandResult): ServiceState {
  if (result.code !== 0) return { kind: "not_loaded" };
  const values = Object.fromEntries(result.stdout.split("\n").map(line => line.split("=", 2) as [string, string | undefined]).filter(([key]) => key));
  if (values.LoadState !== "loaded") return { kind: "not_loaded" };
  const pid = Number(values.MainPID);
  return values.ActiveState === "active" && pid > 0 ? { kind: "running", pid } : { kind: "stopped" };
}
