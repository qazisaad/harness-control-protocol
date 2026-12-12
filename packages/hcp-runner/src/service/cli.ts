import { join } from "node:path";
import { parseConnection, acquireStateOwnership } from "../ownership.js";
import { ProviderInstallError, npmPackageInstaller, type ProviderPackageInstaller } from "../provider-setup/index.js";
import { RunnerServiceError, installService, serviceStatus, uninstallService, updateRunner, type RunnerServiceContext } from "./index.js";
import { ServiceCommandError, ServiceUnsupportedPlatformError, execServiceCommand, serviceManager, type ServiceCommandRunner } from "./manager.js";
import { RunnerRuntimeError } from "./runtime.js";

export const SERVICE_USAGE = [
  "Usage: hcp-runner service install <control-plane-url> [--replace]",
  "       hcp-runner service uninstall <control-plane-url>",
  "       hcp-runner service status <control-plane-url>",
  "       hcp-runner update [--version x.y.z]",
].join("\n");

type ServiceCommand =
  | { kind: "install"; controlPlaneUrl: string; replace?: boolean }
  | { kind: "uninstall" | "status"; controlPlaneUrl: string }
  | { kind: "update"; version?: string };

export function parseServiceCommand(command: "service" | "update", args: string[]): ServiceCommand {
  if (command === "update") {
    if (args.length === 0) return { kind: "update" };
    if (args.length === 2 && args[0] === "--version" && args[1] && !args[1].startsWith("--")) return { kind: "update", version: args[1] };
    throw new Error("Unknown update arguments.");
  }
  const [subcommand, url, ...rest] = args;
  if (subcommand === "install" && url && !url.startsWith("--")) {
    if (rest.length === 0) return { kind: "install", controlPlaneUrl: url };
    if (rest.length === 1 && rest[0] === "--replace") return { kind: "install", controlPlaneUrl: url, replace: true };
  }
  if ((subcommand === "uninstall" || subcommand === "status") && url && !url.startsWith("--") && rest.length === 0) {
    return { kind: subcommand, controlPlaneUrl: url };
  }
  throw new Error("Unknown service command.");
}

export type ServiceCliDependencies = {
  platform?: NodeJS.Platform;
  exec?: ServiceCommandRunner;
  installer?: ProviderPackageInstaller;
};

/** `hcp-runner service …` and `hcp-runner update`. Expected failures print their message and exit 1. */
export async function runServiceCommand(command: "service" | "update", args: string[], home: string, runnerVersion: string, dependencies: ServiceCliDependencies = {}): Promise<number> {
  let parsed: ServiceCommand;
  let connection: string | undefined;
  try {
    const input = command === "service" ? parseConnection(args) : { args };
    connection = input.connection;
    parsed = parseServiceCommand(command, input.args);
  }
  catch (error: unknown) {
    if (!(error instanceof Error)) throw error;
    console.error(error.message);
    console.error(SERVICE_USAGE);
    return 1;
  }
  try {
    const context = createServiceContext(home, runnerVersion, dependencies);
    if (parsed.kind === "status") await serviceStatus(context, parsed.controlPlaneUrl, { connection });
    else await withServiceOperation(home, async () => {
      if (parsed.kind === "install") await installService(context, parsed.controlPlaneUrl, { connection, replace: parsed.replace });
      else if (parsed.kind === "uninstall") await uninstallService(context, parsed.controlPlaneUrl, { connection });
      else if (parsed.kind === "update") await updateRunner(context, parsed.version);
    });
    return 0;
  } catch (error: unknown) {
    if (!(error instanceof RunnerServiceError || error instanceof ServiceUnsupportedPlatformError || error instanceof ServiceCommandError || error instanceof RunnerRuntimeError || error instanceof ProviderInstallError)) throw error;
    console.error(error.message);
    return 1;
  }
}

export function createServiceContext(home: string, runnerVersion: string, dependencies: ServiceCliDependencies = {}): RunnerServiceContext {
  const exec = dependencies.exec ?? execServiceCommand;
  return {
      home, exec, runnerVersion,
      manager: serviceManager({ platform: dependencies.platform ?? process.platform, home, exec, uid: process.getuid?.() ?? 0, env: process.env }),
      installer: dependencies.installer ?? npmPackageInstaller,
      nodePath: process.execPath,
      path: process.env.PATH ?? "/usr/bin:/bin",
      log: message => console.log(message),
  };
}

/** All service mutations share one runtime pointer; serialize their entire lifecycle across processes. */
export async function withServiceOperation<T>(home: string, operation: () => Promise<T>): Promise<T> {
  const ownership = acquireStateOwnership(join(home, ".hcp-runner", "service-operation"));
  try { return await operation(); }
  finally { ownership.release(); }
}
