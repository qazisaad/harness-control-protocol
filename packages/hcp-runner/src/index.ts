#!/usr/bin/env node

import { readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { AccountUsageReader } from "./accounts/index.js";
import { homedir, hostname } from "node:os";

import { HCP_VERSION } from "@harness-control/protocol";

import { JsonlAuditLogger, defaultAuditLogPath } from "./audit/index.js";
import { loadRunnerConfig } from "./config/index.js";
import { RunnerConnection } from "./connection/index.js";
import { HarnessSessionManager } from "./harnesses/index.js";
import { consoleLogger } from "./logs/index.js";
import {forwardDev, launchContainer} from "./team.js";
import { setupMachine } from "./setup.js";
import { connectMachine, parseConnectOptions } from "./connect.js";
import { runProvidersCommand } from "./provider-setup/cli.js";
import { runServiceCommand } from "./service/cli.js";
import { writeRunnerReady } from "./service/ready.js";
import { KeepAwake } from "./host/keep-awake.js";
import { RUNNER_DRAIN_TIMEOUT_MS, drainActiveWork } from "./host/drain.js";
import { checkControlPlane, httpTestHooks } from "./control-plane-check/index.js";
import { ALREADY_RUNNING, ConnectionOwnership, acquireStateOwnership, connectionKey, connectionDirectory, type StateOwnership } from "./ownership.js";
import { createDevelopmentHmacProofSigner } from "./mcp/McpAttachmentClient.js";
import { JsonRunnerStateStore, defaultRunnerStatePath } from "./state/index.js";
import {
  defaultCredentialsPath,
  loadRunnerCredential,
  normalizeControlPlaneUrl,
  pairWithReferenceControlPlane,
  requestConnectionAuthorization,
  writeRunnerCredentials,
  type RunnerCredential,
} from "./pairing/index.js";

const RUNNER_VERSION: string = (JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { version: string }).version;

type PairOptions = {
  controlPlaneUrl: string;
  runnerId: string;
  hostId: string;
  outPath?: string;
  credentialsPath?: string;
  offline: boolean;
};

export async function main(argv: string[] = process.argv.slice(2), home: string = homedir()): Promise<number> {
  const command: string | undefined = argv[0];

  if (command === "team") {
    try {
      const [, endpoint, flag, key, mode] = argv;
      if (!endpoint || flag !== "--connection" || !key || argv.length > 5 ||
          !["--docker","--isolated","--inside-container"].includes(mode ?? ""))
        throw new Error("Usage: hcp-runner team <url> --connection <key> --docker|--isolated");
      const options = parseConnectOptions([endpoint,flag,key,"--restricted-export","--no-browser"], home);
      if (mode === "--docker") return await launchContainer(options, RUNNER_VERSION);
      const url = new URL(options.controlPlaneUrl);
      const bridge = mode === "--inside-container" && ["localhost","127.0.0.1","[::1]"].includes(url.hostname)
        ? await forwardDev(url) : undefined;
      try {
        return await connectMachine({...options, team:true}, (path, directory) => runMachine(path, directory, home));
      } finally { bridge?.close(); }
    } catch (error) { console.error(error instanceof Error ? error.message : String(error)); return 1; }
  }

  if (command === "setup") {
    try { return await setupMachine(argv.slice(1), home, RUNNER_VERSION, (path, directory) => runMachine(path, directory, home)); }
    catch (error) { console.error(error instanceof Error ? error.message : String(error)); return 1; }
  }

  if (command === "connect") {
    try { return await connectMachine(parseConnectOptions(argv.slice(1), home), (path, directory) => {
      console.log("Connected in this terminal. Press Ctrl+C to disconnect; run the same command to reconnect.");
      return runMachine(path, directory, home);
    }); }
    catch (error) { console.error(error instanceof Error ? error.message : String(error)); return 1; }
  }

  if (command === "version") {
    console.log(`hcp-runner ${RUNNER_VERSION} (${HCP_VERSION})`);
    return 0;
  }

  if (command === "pair") {
    let pairOptions: PairOptions;
    let controlPlaneUrl: string;
    try {
      pairOptions = parsePairOptions(argv.slice(1));
      controlPlaneUrl = normalizeControlPlaneUrl(pairOptions.controlPlaneUrl);
    } catch (error: unknown) {
      console.error(error instanceof Error ? error.message : "Invalid pair arguments.");
      console.error(
        "Usage: hcp-runner pair <control-plane-url> [--runner-id id] [--host-id id] [--out path] [--credentials-out path] [--offline]",
      );
      return 1;
    }

    if (pairOptions.offline) {
      const config = {
        runner_id: pairOptions.runnerId,
        host_id: pairOptions.hostId,
        control_plane_url: controlPlaneUrl,
        workspaces: [],
        provider_instances: [],
      };
      const serializedConfig: string = `${JSON.stringify(config, null, 2)}\n`;

      if (pairOptions.outPath) {
        await writeFile(pairOptions.outPath, serializedConfig, { mode: 0o600 });
        console.log(`Wrote offline runner config to ${pairOptions.outPath}`);
      } else {
        console.log(serializedConfig.trimEnd());
      }
      return 0;
    }

    const credentialsPath: string = pairOptions.credentialsPath ?? defaultCredentialsPath();
    const pairing = await pairWithReferenceControlPlane({
      controlPlaneUrl,
      runnerId: pairOptions.runnerId,
      hostId: pairOptions.hostId,
      onPairingCode: (code) => { console.error(`Approve runner pairing at ${code.pairing_url} (code: ${code.pairing_code}). Waiting for approval…`); },
    });
    await writeRunnerCredentials(credentialsPath, pairing.credential);
    const config = {
      runner_id: pairOptions.runnerId,
      host_id: pairOptions.hostId,
      control_plane_url: pairing.controlPlaneUrl,
      credentials_path: credentialsPath,
      workspaces: [],
      provider_instances: [],
    };
    const serializedConfig: string = `${JSON.stringify(config, null, 2)}\n`;

    if (pairOptions.outPath) {
      await writeFile(pairOptions.outPath, serializedConfig, { mode: 0o600 });
      console.log(`Wrote paired runner config to ${pairOptions.outPath}`);
      console.log(`Stored runner credentials at ${credentialsPath}`);
    } else {
      console.log(serializedConfig.trimEnd());
    }
    return 0;
  }

  if (command === "accounts") {
    const configPath = parseConfigPath(argv.slice(1));
    if (!configPath) { console.error("Usage: hcp-runner accounts --config <path>"); return 1; }
    const reader = new AccountUsageReader(await loadRunnerConfig(configPath));
    try { console.log(JSON.stringify(await reader.read(randomUUID(), {}), null, 2)); }
    finally { await reader.close(); }
    return 0;
  }

  if (command === "run") {
    const configPath: string | undefined = parseConfigPath(argv.slice(1));
    if (!configPath) {
      console.error("Usage: hcp-runner run --config <path>");
      return 1;
    }

    try {
      const config = await loadRunnerConfig(configPath);
      const directory = connectionDirectory(config.control_plane_url, home, connectionKey(config.runner_id));
      const ownership = ConnectionOwnership.acquire(directory);
      if (ownership === "already_running") {
        console.error(ALREADY_RUNNING + " The requested config was not started.");
        return 1;
      }
      try { return await runMachine(configPath, directory, home); }
      finally { ownership.release(); }
    } catch (error) { console.error(error instanceof Error ? error.message : String(error)); return 1; }
  }

  if (command === "providers") {
    try { return await runProvidersCommand(argv.slice(1), home); }
    catch (error) { console.error(error instanceof Error ? error.message : String(error)); return 1; }
  }

  if (command === "service" || command === "update") {
    return runServiceCommand(command, argv.slice(1), home, RUNNER_VERSION);
  }

  if (command === "check-control-plane") {
    return runControlPlaneCheck(argv.slice(1));
  }

  console.log("Usage: hcp-runner <version|setup|team|connect|pair|run|service|update|providers|check-control-plane>");
  return command ? 1 : 0;
}

const CHECK_USAGE = "Usage: hcp-runner check-control-plane <control-plane-url> --hooks <test-hooks-url> [--hooks-token-env NAME] [--revoke-timeout-seconds N] [--json]";

/** Runs the black-box lifecycle checks against a control plane. Exit code 0 only when every check passes. */
async function runControlPlaneCheck(args: string[]): Promise<number> {
  let controlPlaneUrl: string | undefined;
  let hooksUrl: string | undefined;
  let hooksTokenEnv: string | undefined;
  let revokeTimeoutSeconds: number | undefined;
  let json = false;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index]!;
    const value = (): string => {
      const next = args[index + 1];
      if (next === undefined) throw new Error(`${argument} needs a value.`);
      index += 1;
      return next;
    };
    try {
      if (argument === "--hooks") hooksUrl = value();
      else if (argument === "--hooks-token-env") hooksTokenEnv = value();
      else if (argument === "--revoke-timeout-seconds") revokeTimeoutSeconds = Number(value());
      else if (argument === "--json") json = true;
      else if (!argument.startsWith("--") && controlPlaneUrl === undefined) controlPlaneUrl = argument;
      else throw new Error(`Unknown argument ${argument}.`);
    } catch (error) {
      console.error(error instanceof Error ? error.message : String(error));
      console.error(CHECK_USAGE);
      return 1;
    }
  }
  if (!controlPlaneUrl || !hooksUrl || (revokeTimeoutSeconds !== undefined && !(revokeTimeoutSeconds > 0))) {
    console.error(CHECK_USAGE);
    return 1;
  }
  const hooksToken = hooksTokenEnv === undefined ? undefined : process.env[hooksTokenEnv];
  if (hooksTokenEnv !== undefined && !hooksToken) {
    console.error(`Environment variable ${hooksTokenEnv} is empty.`);
    return 1;
  }
  const symbols = { pass: "PASS", fail: "FAIL", skip: "SKIP" } as const;
  const results = await checkControlPlane({
    controlPlaneUrl,
    hooks: httpTestHooks(hooksUrl, hooksToken),
    ...(revokeTimeoutSeconds === undefined ? {} : { revokeTimeoutMs: revokeTimeoutSeconds * 1000 }),
    ...(json ? {} : { onResult: (result) => console.log(`${symbols[result.outcome]}  ${result.id}  ${result.title}${result.detail ? ` (${result.detail})` : ""}`) }),
  });
  const failed = results.filter((result) => result.outcome !== "pass").length;
  if (json) console.log(JSON.stringify({ passed: failed === 0, results }, null, 2));
  else console.log(failed === 0 ? `All ${results.length} lifecycle checks passed.` : `${failed} of ${results.length} lifecycle checks did not pass.`);
  return failed === 0 ? 0 : 1;
}

/**
 * `connectionDir` is the directory whose ownership the caller holds; the ready marker goes there.
 * `home` is the runner home every other path already derives from, so the audit log follows it too.
 */
async function runMachine(configPath: string, connectionDir: string, home: string): Promise<number> {
  let connection: RunnerConnection | undefined;
  let stateOwnership: StateOwnership | undefined;
  let stateStore: JsonRunnerStateStore | undefined;
  let harnessSessions: HarnessSessionManager | undefined;
  let stopping = false;
  let forceStop: (() => void) | undefined;
  // One owner of the sleep inhibitor for this process; it follows the running-turn count.
  const keepAwake = new KeepAwake({ log: message => consoleLogger.info(message) });
  let stopKeepAwake: (() => void) | undefined;
  const stop = (): void => {
    // A second signal (Ctrl+C twice, or the service manager's final stop) skips the wait.
    if (stopping) { forceStop?.(); return; }
    stopping = true;
    if (!connection) process.exit(0);
    const open = connection;
    const forced = new Promise<void>(resolve => { forceStop = resolve; });
    void (async () => {
      // A restart must not cancel agent turns mid-flight: keep serving until they finish.
      if (open.hasActiveWork()) {
        consoleLogger.info(`Stopping after the running agent work finishes (up to ${RUNNER_DRAIN_TIMEOUT_MS / 60_000} minutes). Press Ctrl+C again to stop now.`);
        const outcome = await drainActiveWork({ hasActiveWork: () => open.hasActiveWork(), forced });
        if (outcome !== "idle") consoleLogger.info(outcome === "forced" ? "Stopping now; running agent work is cancelled." : "Agent work is still running after the wait; stopping it now.");
      }
      keepAwake.close();
      await open.close();
      stateStore?.close();
    })().then(() => process.exit(0), (error: unknown) => {
      console.error(error instanceof Error ? error.message : String(error));
      process.exit(1);
    });
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);
  try {
    const config = await loadRunnerConfig(configPath);
    const statePath = config.state_path ?? defaultRunnerStatePath(config.runner_id);
    stateOwnership = acquireStateOwnership(statePath);
    const credential: RunnerCredential | undefined = await loadRunnerCredential(config);
    stateStore = new JsonRunnerStateStore(stateOwnership.path);
    harnessSessions = new HarnessSessionManager(config, {
      auditLogger: new JsonlAuditLogger(defaultAuditLogPath(home)),
      stateStore,
      ...(credential ? { mcpProofSigner: createDevelopmentHmacProofSigner(credential.mcp_proof_secret) } : {}),
    });
    stopKeepAwake = harnessSessions.subscribeActiveTurns(count => keepAwake.update(count));
    connection = new RunnerConnection({
      config,
      runnerVersion: RUNNER_VERSION,
      configPath,
      harnessSessions,
      localServersDirectory: join(connectionDir, "local-servers"),
      ...(credential ? { connectionTokenProvider: () => requestConnectionAuthorization(config, credential), demandCredential: credential } : {}),
      onLog: (message: string) => consoleLogger.info(message),
    });
    await connection.connect();
    // The background service's health check: this version authenticated and connected.
    await writeRunnerReady(connectionDir, RUNNER_VERSION);
    consoleLogger.info(`Runner '${config.runner_id}' connected to ${config.control_plane_url}.`);
    return await new Promise<number>(() => undefined);
  } finally {
    try {
      if (connection && !stopping) {
        await connection.close();
        stateStore?.close();
      }
    } finally {
      process.removeListener("SIGINT", stop);
      process.removeListener("SIGTERM", stop);
      stopKeepAwake?.();
      keepAwake.close();
      stateOwnership?.release();
    }
  }
}

function parseConfigPath(args: string[]): string | undefined {
  const configFlagIndex: number = args.indexOf("--config");
  if (configFlagIndex === -1) {
    return undefined;
  }

  return args[configFlagIndex + 1];
}

function parsePairOptions(args: string[]): PairOptions {
  const controlPlaneUrl: string | undefined = args[0];
  if (!controlPlaneUrl) {
    throw new Error("Missing control plane URL.");
  }

  const defaultHostId: string = hostname().replace(/[^a-zA-Z0-9_-]/g, "-").toLowerCase();
  let runnerId = `runner-${defaultHostId}`;
  let hostId = defaultHostId;
  let outPath: string | undefined;
  let credentialsPath: string | undefined;
  let offline = false;

  for (let index = 1; index < args.length; index += 1) {
    const arg: string = args[index] ?? "";
    if (arg === "--runner-id") {
      const value: string | undefined = args[index + 1];
      if (!value) {
        throw new Error("--runner-id requires a value.");
      }
      runnerId = value;
      index += 1;
      continue;
    }
    if (arg === "--host-id") {
      const value: string | undefined = args[index + 1];
      if (!value) {
        throw new Error("--host-id requires a value.");
      }
      hostId = value;
      index += 1;
      continue;
    }
    if (arg === "--out") {
      const value: string | undefined = args[index + 1];
      if (!value) {
        throw new Error("--out requires a value.");
      }
      outPath = value;
      index += 1;
      continue;
    }
    if (arg === "--credentials-out") {
      const value: string | undefined = args[index + 1];
      if (!value) {
        throw new Error("--credentials-out requires a value.");
      }
      credentialsPath = value;
      index += 1;
      continue;
    }
    if (arg === "--offline") {
      offline = true;
      continue;
    }
    throw new Error(`Unknown pair argument: ${arg}`);
  }

  return {
    controlPlaneUrl,
    runnerId,
    hostId,
    offline,
    ...(outPath ? { outPath } : {}),
    ...(credentialsPath ? { credentialsPath } : {}),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  main().then((exitCode: number) => {
    process.exitCode = exitCode;
  });
}
