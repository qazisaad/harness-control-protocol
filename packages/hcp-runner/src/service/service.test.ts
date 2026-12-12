import assert from "node:assert/strict";
import { execFile, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, readdir, readlink, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { describe, it, mock } from "node:test";

import { ConnectionOwnership, connectionDirectory, type ConnectionOwnerOptions } from "../ownership.js";
import { writeRunnerCredentials } from "../pairing/index.js";
import type { ProviderPackageInstaller } from "../provider-setup/index.js";
import { launchdPlist, serviceName, systemdUnit, type ServiceSpec } from "./definition.js";
import { SERVICE_STOP_TIMEOUT_SECONDS } from "../host/drain.js";
import { RunnerServiceError, inspectProcessWithPs, installService, serviceStatus, setupService, uninstallService, updateRunner, type ProcessInspection, type RunnerServiceContext } from "./index.js";
import { ServiceUnsupportedPlatformError, parseLaunchdState, parseSystemdState, serviceManager, type ServiceCommandRunner } from "./manager.js";
import { parseServiceCommand, runServiceCommand, withServiceOperation } from "./cli.js";
import { writeRunnerReady } from "./ready.js";

const URL = "wss://app.example.test/hcp/runner";
const spec: ServiceSpec = {
  name: "dev.harness-control.runner.0123456789abcdef",
  nodePath: "/opt/node 22/bin/node",
  entryPath: "/Users/a&b/.hcp-runner/runtime/current/node_modules/@harness-control/runner/dist/index.js",
  configPath: "/Users/a&b/.hcp-runner/connections/0123456789abcdef/runner.json",
  logPath: "/Users/a&b/.hcp-runner/logs/runner-0123456789abcdef.log",
  workingDirectory: "/Users/a&b",
  path: "/opt/homebrew/bin:/usr/bin:/bin",
};

describe("service definitions", () => {
  it("renders a LaunchAgent that restarts only after a crash and logs to the runner logs folder", () => {
    const plist = launchdPlist(spec);
    assert.match(plist, /<key>Label<\/key>\s*<string>dev\.harness-control\.runner\.0123456789abcdef<\/string>/);
    assert.match(plist, /<array>\s*<string>\/opt\/node 22\/bin\/node<\/string>\s*<string>\/Users\/a&amp;b\/\.hcp-runner\/runtime\/current\/[^<]+<\/string>\s*<string>run<\/string>\s*<string>--config<\/string>\s*<string>\/Users\/a&amp;b\/\.hcp-runner\/connections\/0123456789abcdef\/runner\.json<\/string>\s*<\/array>/);
    assert.match(plist, /<key>KeepAlive<\/key>\s*<dict>\s*<key>SuccessfulExit<\/key>\s*<false\/>/);
    assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
    assert.match(plist, /<key>ProcessType<\/key>\s*<string>Standard<\/string>/);
    assert.match(plist, /<key>StandardErrorPath<\/key>\s*<string>\/Users\/a&amp;b\/\.hcp-runner\/logs\/runner-0123456789abcdef\.log<\/string>/);
    assert.match(plist, /<key>PATH<\/key>\s*<string>\/opt\/homebrew\/bin:\/usr\/bin:\/bin<\/string>/);
    assert.match(plist, /<key>HCP_RUNNER_SERVICE_NAME<\/key>\s*<string>dev\.harness-control\.runner\.0123456789abcdef<\/string>/);
    // launchd must not kill a runner that is still finishing its agent turns.
    assert.match(plist, new RegExp(`<key>ExitTimeOut</key>\\s*<integer>${SERVICE_STOP_TIMEOUT_SECONDS}</integer>`));
  });

  it("validates as a property list where plutil exists", { skip: process.platform !== "darwin" }, async () => {
    const directory = await mkdtemp(join(tmpdir(), "hcp-plist-"));
    try {
      const path = join(directory, "runner.plist");
      await writeFile(path, launchdPlist(spec));
      await new Promise<void>((resolve, reject) => execFile("/usr/bin/plutil", ["-lint", path], error => error ? reject(error) : resolve()));
    } finally { await rm(directory, { recursive: true, force: true }); }
  });

  it("renders a systemd user unit with quoted, escaped ExecStart words", () => {
    const unit = systemdUnit({ ...spec, name: "hcp-runner-0123456789abcdef", configPath: "/home/u/100%/$HOME/runner.json" });
    assert.match(unit, /^ExecStart="\/opt\/node 22\/bin\/node" "[^"]+index\.js" "run" "--config" "\/home\/u\/100%%\/\$\$HOME\/runner\.json"$/m);
    assert.match(unit, /^Restart=on-failure$/m);
    assert.match(unit, new RegExp(`^TimeoutStopSec=${SERVICE_STOP_TIMEOUT_SECONDS}$`, "m"));
    assert.match(unit, /^StandardOutput=append:\/Users\/a&b\/\.hcp-runner\/logs\/runner-0123456789abcdef\.log$/m);
    assert.match(unit, /^Environment="PATH=\/opt\/homebrew\/bin:\/usr\/bin:\/bin"$/m);
    assert.match(unit, /^Environment="HCP_RUNNER_SERVICE_NAME=hcp-runner-0123456789abcdef"$/m);
    assert.match(unit, /^WantedBy=default\.target$/m);
    assert.throws(() => systemdUnit({ ...spec, configPath: "/a\nExecStartPre=/bin/evil" }), /line breaks/);
  });

  it("parses service manager state and refuses unsupported platforms with a typed error", () => {
    assert.deepEqual(parseLaunchdState({ code: 0, stdout: "\tstate = running\n\tpid = 812\n", stderr: "" }), { kind: "running", pid: 812 });
    assert.deepEqual(parseLaunchdState({ code: 0, stdout: "\tstate = not running\n", stderr: "" }), { kind: "stopped" });
    assert.deepEqual(parseLaunchdState({ code: 113, stdout: "", stderr: "Could not find service" }), { kind: "not_loaded" });
    assert.deepEqual(parseSystemdState({ code: 0, stdout: "LoadState=loaded\nActiveState=active\nMainPID=9\n", stderr: "" }), { kind: "running", pid: 9 });
    assert.deepEqual(parseSystemdState({ code: 0, stdout: "LoadState=not-found\nActiveState=inactive\nMainPID=0\n", stderr: "" }), { kind: "not_loaded" });
    assert.throws(() => serviceManager({ platform: "win32", home: "/h", exec: async () => ({ code: 0, stdout: "", stderr: "" }), uid: 1, env: {} }), ServiceUnsupportedPlatformError);
  });

  it("parses only the documented commands", () => {
    assert.deepEqual(parseServiceCommand("service", ["install", URL]), { kind: "install", controlPlaneUrl: URL });
    assert.deepEqual(parseServiceCommand("service", ["install", URL, "--replace"]), { kind: "install", controlPlaneUrl: URL, replace: true });
    assert.deepEqual(parseServiceCommand("update", ["--version", "0.7.0"]), { kind: "update", version: "0.7.0" });
    assert.deepEqual(parseServiceCommand("update", []), { kind: "update" });
    for (const [command, args] of [["service", ["install"]], ["service", ["start", URL]], ["service", ["install", URL, "--x"]], ["update", ["0.7.0"]]] as const) {
      assert.throws(() => parseServiceCommand(command, [...args]));
    }
  });
});

/**
 * A fake launchd: loading or restarting "starts" the runner from `runtime/current`, which writes its
 * ready marker only for versions in `healthy`. The runtime install, link swap and marker files are real.
 */
async function fixture(options: { healthy: string[]; paired?: boolean; drainMs?: number }) {
  const home = await realpath(await mkdtemp(join(tmpdir(), "hcp-service-")));
  const directory = connectionDirectory(URL, home);
  await mkdir(directory, { recursive: true });
  const configPath = join(directory, "runner.json");
  const config = { runner_id: "runner-1", host_id: "host-1", control_plane_url: URL, credentials_path: join(directory, "credentials.json") };
  await writeFile(configPath, JSON.stringify(config));
  if (options.paired !== false) await writeRunnerCredentials(config.credentials_path, { credential_id: "c", credential_secret: "s", runner_id: "runner-1", host_id: "host-1", control_plane_url: URL, issued_at: new Date().toISOString(), mcp_proof_secret: "m" });

  const commands: string[] = [];
  const loaded = new Set<string>();
  // A restarted runner first finishes its agent turns: the old pid keeps running for `drainMs`.
  let pid = 99;
  const installs: string[] = [];
  const runtimeRoot = join(home, ".hcp-runner", "runtime");
  // Like launchd, start what the loaded definition names; `current` resolves through its link.
  const definitions = new Map<string, string>();
  const start = async (name: string) => {
    const folder = /runtime\/([^/]+)\/node_modules/.exec(definitions.get(name)!)![1]!;
    const version = folder === "current" ? await readlink(join(runtimeRoot, "current")) : folder;
    const key = name.split(".").at(-1)!;
    if (options.healthy.includes(version)) await writeRunnerReady(join(home, ".hcp-runner", "connections", key), version, process.pid);
  };
  const exec: ServiceCommandRunner = async (command, args) => {
    commands.push([basename(command), ...args.map(arg => arg.startsWith(home) ? arg.replace(home, "~") : arg)].join(" "));
    if (command === process.execPath) {
      const version = /runtime\/([^/]+)\//.exec(args[0]!)?.[1]?.replace(/\.[0-9a-f-]+\.partial$/, "");
      return { code: 0, stdout: `hcp-runner ${version} (hcp.v0)\n`, stderr: "" };
    }
    const name = args.at(-1)!.split("/").at(-1)!.replace(/\.plist$/, "");
    if (args[0] === "print") return loaded.has(name) ? { code: 0, stdout: `\tstate = running\n\tpid = ${pid}\n`, stderr: "" } : { code: 113, stdout: "", stderr: "Could not find service" };
    if (args[0] === "bootstrap") { loaded.add(name); definitions.set(name, await readFile(args[2]!, "utf8")); await start(name); }
    if (args[0] === "bootout") loaded.delete(name);
    if (args[0] === "kickstart") {
      if (options.drainMs) setTimeout(() => { pid += 1; void start(name); }, options.drainMs);
      else await start(name);
    }
    if (command === "npm") return { code: 0, stdout: "0.7.0\n", stderr: "" };
    return { code: 0, stdout: "", stderr: "" };
  };
  const installer: ProviderPackageInstaller = async ({ packageSpec, prefix }) => {
    installs.push(packageSpec);
    await mkdir(join(prefix, "node_modules", "@harness-control", "runner", "dist"), { recursive: true });
    await writeFile(join(prefix, "node_modules", "@harness-control", "runner", "dist", "index.js"), "");
  };
  const logs: string[] = [];
  const context: RunnerServiceContext = {
    home, exec, installer, runnerVersion: "0.6.0", nodePath: process.execPath, path: "/usr/bin:/bin", readyTimeoutMs: 300, stopTimeoutMs: 300,
    manager: serviceManager({ platform: "darwin", home, exec, uid: 501, env: {} }),
    log: message => logs.push(message),
  };
  const name = serviceName("darwin", directory);
  const plistPath = join(home, "Library", "LaunchAgents", `${name}.plist`);
  return { home, directory, configPath, context, commands, loaded, installs, logs, name, plistPath, runtimeRoot,
    cleanup: () => rm(home, { recursive: true, force: true }) };
}

describe("background service", () => {
  it("serializes setup and update across the shared runtime and releases on failure", async () => {
    const f = await fixture({ healthy: [] });
    try {
      await assert.rejects(withServiceOperation(f.home, async () => {
        await assert.rejects(withServiceOperation(f.home, async () => assert.fail("must not enter")), /already in use/);
        throw new Error("setup failed");
      }), /setup failed/);
      assert.equal(await withServiceOperation(f.home, async () => 42), 42);
    } finally { await f.cleanup(); }
  });

  it("sets up a new background service and upgrades it on the next setup command", async () => {
    const f = await fixture({ healthy: ["0.6.0", "0.7.0"] });
    try {
      let prepared = 0;
      const prepare = async () => {
        assert.equal(f.loaded.has(f.name), false, "pairing runs without the previous service owning the connection");
        const owner = ConnectionOwnership.acquire(f.directory);
        assert.notEqual(owner, "already_running");
        if (owner !== "already_running") owner.release();
        prepared++;
        return 0;
      };
      await setupService(f.context, URL, prepare);
      await setupService({ ...f.context, runnerVersion: "0.7.0" }, URL, prepare);
      assert.equal(prepared, 2);
      assert.equal(await readlink(join(f.runtimeRoot, "current")), "0.7.0");
      assert.ok(f.loaded.has(f.name));
      assert.deepEqual(f.installs, ["@harness-control/runner@0.6.0", "@harness-control/runner@0.7.0"]);
    } finally { await f.cleanup(); }
  });

  it("restores the running service if pairing fails without changing its runtime", async () => {
    const f = await fixture({ healthy: ["0.6.0"] });
    try {
      await installService(f.context, URL);
      const failure = new Error("Pairing server unavailable");
      await assert.rejects(setupService({ ...f.context, runnerVersion: "0.7.0" }, URL, async () => { throw failure; }), error => error === failure);
      assert.ok(f.loaded.has(f.name));
      assert.equal(await readlink(join(f.runtimeRoot, "current")), "0.6.0");
      assert.deepEqual(f.installs, ["@harness-control/runner@0.6.0"]);
    } finally { await f.cleanup(); }
  });

  it("does not take over a terminal runner or pair while it owns the connection", async () => {
    const f = await fixture({ healthy: ["0.6.0"] });
    const owner = ConnectionOwnership.acquire(f.directory, { mode: "terminal", hasTty: true });
    try {
      await assert.rejects(setupService(f.context, URL, async () => { assert.fail("must not pair"); }), /running in a terminal/);
      assert.deepEqual(f.installs, []);
    } finally { if (owner !== "already_running") owner.release(); await f.cleanup(); }
  });

  it("rolls back a setup upgrade that cannot reconnect", async () => {
    const f = await fixture({ healthy: ["0.6.0"] });
    try {
      await installService(f.context, URL);
      await assert.rejects(setupService({ ...f.context, runnerVersion: "0.7.0" }, URL, async () => 0), /rolled back/);
      assert.equal(await readlink(join(f.runtimeRoot, "current")), "0.6.0");
      assert.ok(f.loaded.has(f.name));
    } finally { await f.cleanup(); }
  });

  it("installs the paired connection, pins the runtime and keeps it only after it connects", async () => {
    const f = await fixture({ healthy: ["0.6.0"] });
    try {
      await installService(f.context, URL);
      assert.deepEqual(f.installs, ["@harness-control/runner@0.6.0"]);
      assert.equal(await readlink(join(f.runtimeRoot, "current")), "0.6.0");
      const plist = await readFile(f.plistPath, "utf8");
      assert.ok(plist.includes(join(f.runtimeRoot, "current", "node_modules", "@harness-control", "runner", "dist", "index.js")));
      assert.ok(plist.includes(`<string>${f.configPath}</string>`));
      assert.ok(f.commands.includes(`launchctl bootstrap gui/501 ~/Library/LaunchAgents/${f.name}.plist`));
      assert.ok(f.loaded.has(f.name));
      assert.equal(await serviceStatus(f.context, URL).then(state => state.kind), "running");

      await uninstallService(f.context, URL);
      assert.equal(f.loaded.has(f.name), false);
      assert.equal(existsSync(f.plistPath), false);
    } finally { await f.cleanup(); }
  });

  it("removes a service that never connects instead of leaving it restarting", async () => {
    const f = await fixture({ healthy: [] });
    try {
      await assert.rejects(installService(f.context, URL), (error: Error) => error instanceof RunnerServiceError && /did not connect/.test(error.message) && error.message.includes("runner-"));
      assert.equal(f.loaded.has(f.name), false);
      assert.equal(existsSync(f.plistPath), false);
    } finally { await f.cleanup(); }
  });

  it("refuses an unpaired connection and a connection running in a terminal", async () => {
    const unpaired = await fixture({ healthy: ["0.6.0"], paired: false });
    try { await assert.rejects(installService(unpaired.context, URL), /not approved yet/); }
    finally { await unpaired.cleanup(); }

    const busy = await fixture({ healthy: ["0.6.0"] });
    const owner = ConnectionOwnership.acquire(busy.directory, { mode: "terminal", hasTty: true });
    try {
      assert.notEqual(owner, "already_running");
      await assert.rejects(installService(busy.context, URL), /running in a terminal/);
      assert.equal(existsSync(busy.plistPath), false);
    } finally { if (owner !== "already_running") owner.release(); await busy.cleanup(); }
  });

  it("updates side by side, switches after the health check and prunes old runtimes", async () => {
    const f = await fixture({ healthy: ["0.6.0", "0.7.0"] });
    try {
      await installService(f.context, URL);
      await mkdir(join(f.runtimeRoot, "0.5.0"));
      await updateRunner(f.context);
      assert.ok(f.commands.includes("npm view @harness-control/runner version"));
      assert.equal(await readlink(join(f.runtimeRoot, "current")), "0.7.0");
      assert.ok(f.commands.includes(`launchctl kickstart -k gui/501/${f.name}`));
      assert.deepEqual((await readdir(f.runtimeRoot)).sort(), ["0.6.0", "0.7.0", "current"]);
      assert.match(f.logs.join("\n"), /Updated 1 background service\(s\) to HCP 0\.7\.0/);
    } finally { await f.cleanup(); }
  });

  it("waits for the previous runner to finish its agent turns instead of rolling the update back", async () => {
    // The drain outlasts the connect window; only the new process's connect time counts against it.
    const f = await fixture({ healthy: ["0.6.0", "0.7.0"], drainMs: 900 });
    try {
      await installService(f.context, URL);
      await updateRunner({ ...f.context, stopTimeoutMs: 5_000 }, "0.7.0");
      assert.equal(await readlink(join(f.runtimeRoot, "current")), "0.7.0");
      assert.match(f.logs.join("\n"), /Waiting for running agent turns to finish/);
      assert.match(f.logs.join("\n"), /Updated 1 background service\(s\) to HCP 0\.7\.0/);
    } finally { await f.cleanup(); }
  });

  it("repairs a service definition that does not start the managed runtime before the health check", async () => {
    const f = await fixture({ healthy: ["0.6.0", "0.7.0"] });
    try {
      await installService(f.context, URL);
      // A hand-edited definition pinned to one runtime folder ignores every `current` switch.
      const managedEntry = join(f.runtimeRoot, "current", "node_modules");
      const pinned = (await readFile(f.plistPath, "utf8")).replace(managedEntry, join(f.runtimeRoot, "0.6.0", "node_modules"));
      await writeFile(f.plistPath, pinned);
      await uninstallService(f.context, URL);
      await writeFile(f.plistPath, pinned);
      await f.context.manager.load(f.name);

      await updateRunner(f.context, "0.7.0");
      assert.equal(await readlink(join(f.runtimeRoot, "current")), "0.7.0");
      assert.ok((await readFile(f.plistPath, "utf8")).includes(managedEntry));
      assert.ok(f.loaded.has(f.name));
      assert.match(f.logs.join("\n"), /Updated 1 background service\(s\) to HCP 0\.7\.0/);
    } finally { await f.cleanup(); }
  });

  it("rolls back to the previous runtime when the new version does not reconnect", async () => {
    const f = await fixture({ healthy: ["0.6.0"] });
    try {
      await installService(f.context, URL);
      await assert.rejects(updateRunner(f.context, "0.7.0"), (error: Error) =>
        error instanceof RunnerServiceError && /Update to HCP 0\.7\.0 was rolled back/.test(error.message) && /HCP 0\.6\.0 is running again/.test(error.message));
      assert.equal(await readlink(join(f.runtimeRoot, "current")), "0.6.0");
      assert.equal(f.commands.filter(command => command === `launchctl kickstart -k gui/501/${f.name}`).length, 2, "restarted onto the new version, then back");
      assert.ok(existsSync(join(f.runtimeRoot, "0.7.0")), "the failed version stays installed for diagnosis; nothing points at it");
    } finally { await f.cleanup(); }
  });

  it("rolls back when the new install does not start, before touching services", async () => {
    const f = await fixture({ healthy: ["0.6.0"] });
    try {
      await installService(f.context, URL);
      const exec = f.context.exec;
      const context = { ...f.context, exec: (async (command, args) => command === process.execPath && args[0]?.includes("0.7.0")
        ? { code: 1, stdout: "", stderr: "SyntaxError: Unexpected token" } : exec(command, args)) as ServiceCommandRunner };
      await assert.rejects(updateRunner(context, "0.7.0"), /did not start: SyntaxError/);
      assert.equal(await readlink(join(f.runtimeRoot, "current")), "0.6.0");
      assert.equal(existsSync(join(f.runtimeRoot, "0.7.0")), false);
      assert.equal(f.commands.some(command => command.startsWith("launchctl kickstart")), false);
    } finally { await f.cleanup(); }
  });

  it("explains that update needs an installed service, and Windows has none", async () => {
    const f = await fixture({ healthy: [] });
    try {
      await assert.rejects(updateRunner(f.context), /No background service is installed/);
      const error = mock.method(console, "error", () => undefined);
      try { assert.equal(await runServiceCommand("service", ["install", URL], f.home, "0.6.0", { platform: "win32" }), 1); }
      finally { error.mock.restore(); }
      assert.match(error.mock.calls.map(call => call.arguments.join(" ")).join("\n"), /not win32/);
    } finally { await f.cleanup(); }
  });

  async function spawnLockedChild(directory: string, ownerOptions?: ConnectionOwnerOptions, removeProvenance = false) {
    const source = `
      import { unlinkSync } from "node:fs";
      import { join } from "node:path";
      import { ConnectionOwnership } from ${JSON.stringify(new globalThis.URL("../ownership.ts", import.meta.url).href)};
      const owner = ConnectionOwnership.acquire(process.argv[1], ${JSON.stringify(ownerOptions ?? {})});
      if (owner === "already_running") process.exit(2);
      if (${JSON.stringify(removeProvenance)}) unlinkSync(join(process.argv[1], "runner.owner.json"));
      process.send?.({ pid: process.pid });
      const timer = setInterval(() => {}, 1000);
      process.once("SIGTERM", () => {
        owner.release();
        clearInterval(timer);
        process.exit(0);
      });
    `;
    const child = spawn(process.execPath, ["--import", "tsx", "--input-type=module", "-e", source, directory], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
    let stderr = "";
    child.stderr!.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    const exited = once(child, "exit");
    const [message] = await Promise.race([
      once(child, "message"),
      exited.then(() => { throw new Error(`Locked child exited early: ${stderr}`); }),
    ]) as [{ pid: number }];
    return {
      pid: message.pid,
      child,
      exited,
      stop: async () => {
        if (child.exitCode === null && child.signalCode === null) {
          child.kill("SIGKILL");
          await exited;
        }
      },
    };
  }

  it("auto-recovers an orphaned service or detached background runner during setup", async () => {
    for (const mode of ["service", "detached"] as const) {
      const f = await fixture({ healthy: ["0.6.0"] });
      const orphan = await spawnLockedChild(f.directory, { mode, ...(mode === "service" ? { serviceName: f.name } : {}), hasTty: false });
      try {
        const inspectProcess = async (targetPid: number): Promise<ProcessInspection> => ({
          alive: targetPid === orphan.pid && orphan.child.exitCode === null,
          isHcpRunner: targetPid === orphan.pid,
        });
        await setupService({ ...f.context, stopTimeoutMs: 2_000, inspectProcess }, URL, async () => 0);
        await orphan.exited;
        assert.ok(f.loaded.has(f.name));
        assert.match(f.logs.join("\n"), new RegExp(`Found unmanaged background HCP runner \\(pid ${orphan.pid}\\); stopping it`));
      } finally {
        await orphan.stop();
        await f.cleanup();
      }
    }
  });

  it("auto-recovers a pre-upgrade headless runner that has only v1 runner.json.lock", async () => {
    const f = await fixture({ healthy: ["0.6.0"] });
    const orphan = await spawnLockedChild(f.directory, { mode: "detached", hasTty: false }, true);
    try {
      const inspectProcess = async (targetPid: number): Promise<ProcessInspection> => ({
        alive: targetPid === orphan.pid && orphan.child.exitCode === null,
        isHcpRunner: targetPid === orphan.pid,
      });
      await setupService({ ...f.context, stopTimeoutMs: 2_000, inspectProcess }, URL, async () => 0);
      await orphan.exited;
      assert.ok(f.loaded.has(f.name));
    } finally {
      await orphan.stop();
      await f.cleanup();
    }
  });

  it("reports PID and TTY for an interactive terminal runner and replaces it only with --replace", async () => {
    const f = await fixture({ healthy: ["0.6.0"] });
    const terminal = await spawnLockedChild(f.directory, { mode: "terminal", hasTty: true });
    try {
      const inspectProcess = async (targetPid: number): Promise<ProcessInspection> => ({
        alive: targetPid === terminal.pid && terminal.child.exitCode === null,
        isHcpRunner: targetPid === terminal.pid,
        tty: "ttys004",
      });
      const context = { ...f.context, stopTimeoutMs: 2_000, inspectProcess };
      await assert.rejects(
        setupService(context, URL, async () => { assert.fail("must not pair"); }),
        new RegExp(`running in a terminal.*pid ${terminal.pid} on ttys004.*--replace`),
      );
      assert.equal(terminal.child.exitCode, null, "terminal runner must stay alive without --replace");

      await setupService(context, URL, async () => 0, { replace: true });
      await terminal.exited;
      assert.ok(f.loaded.has(f.name));
      assert.match(f.logs.join("\n"), new RegExp(`Stopping terminal HCP runner \\(pid ${terminal.pid} on ttys004\\)`));
    } finally {
      await terminal.stop();
      await f.cleanup();
    }
  });

  it("never signals an unrelated process whose PID is recorded in the lock", async () => {
    const f = await fixture({ healthy: ["0.6.0"] });
    const holder = await spawnLockedChild(f.directory, { mode: "detached", hasTty: false });
    const signals: Array<{ pid: number; signal: NodeJS.Signals }> = [];
    try {
      const context: RunnerServiceContext = {
        ...f.context,
        inspectProcess: async () => ({ alive: true, isHcpRunner: false }),
        signalProcess: (targetPid, signal) => { signals.push({ pid: targetPid, signal }); },
      };
      await assert.rejects(setupService(context, URL, async () => 0), /does not look like an HCP runner/);
      assert.deepEqual(signals, []);
    } finally {
      await holder.stop();
      await f.cleanup();
    }
  });

  it("surfaces split-brain unmanaged runners in service status", async () => {
    const f = await fixture({ healthy: ["0.6.0"] });
    const orphan = await spawnLockedChild(f.directory, { mode: "detached", hasTty: false });
    try {
      const state = await serviceStatus(f.context, URL);
      assert.equal(state.kind, "not_loaded");
      assert.match(f.logs.join("\n"), new RegExp(`Warning: An unmanaged HCP runner \\(pid ${orphan.pid}, detached\\) is holding this connection`));
    } finally {
      await orphan.stop();
      await f.cleanup();
    }
  });

  it("parses ps output for detached and terminal HCP runners", async () => {
    const detached = await inspectProcessWithPs(async () => ({
      code: 0,
      stdout: "??       /usr/local/bin/node /Users/u/.hcp-runner/runtime/current/node_modules/@harness-control/runner/dist/index.js run --config /x/runner.json\n",
      stderr: "",
    }), 87471);
    assert.deepEqual(detached, { alive: true, isHcpRunner: true });

    const terminal = await inspectProcessWithPs(async () => ({
      code: 0,
      stdout: "ttys004  hcp-runner connect ws://127.0.0.1:8000/hcp/runner\n",
      stderr: "",
    }), 12345);
    assert.deepEqual(terminal, { alive: true, isHcpRunner: true, tty: "ttys004" });

    const unrelated = await inspectProcessWithPs(async () => ({
      code: 0,
      stdout: "??       /usr/sbin/syslogd\n",
      stderr: "",
    }), 130);
    assert.deepEqual(unrelated, { alive: true, isHcpRunner: false });
  });
});

it("one runtime keeps independent services for two grants on the same server", async () => {
  const f = await fixture({ healthy: ["0.6.0"] });
  try {
    await installService(f.context, URL);
    const connection = "a".repeat(32);
    const directory = connectionDirectory(URL, f.home, connection);
    await mkdir(directory, { recursive: true });
    const identity = {runner_id: "runner-1.hcp-" + connection, host_id: "host-1", control_plane_url: URL};
    const credentials_path = join(directory, "credentials.json");
    await writeFile(join(directory, "runner.json"), JSON.stringify({...identity, credentials_path}));
    await writeRunnerCredentials(credentials_path, {...identity, credential_id:"second", credential_secret:"s", issued_at:new Date().toISOString(), mcp_proof_secret:"m"});
    await setupService(f.context, URL, async () => 0, {connection});
    assert.equal(f.loaded.size, 2);
    assert.equal(f.installs.length, 1);
    await uninstallService(f.context, URL, {connection});
    assert.deepEqual([...f.loaded], [f.name]);
  } finally { await f.cleanup(); }
});
