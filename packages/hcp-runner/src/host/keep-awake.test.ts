import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import { describe, it } from "node:test";

import { KeepAwake, sleepInhibitorCommand } from "./keep-awake.js";

class FakeChild extends EventEmitter {
  killed: NodeJS.Signals | undefined;
  kill(signal: NodeJS.Signals): boolean { this.killed = signal; return true; }
}

function harness(platform: NodeJS.Platform = "darwin") {
  const spawned: { command: string; args: string[]; child: FakeChild }[] = [];
  const logs: string[] = [];
  const keepAwake = new KeepAwake({ platform, pid: 4242, log: message => logs.push(message),
    spawn: (command, args) => { const child = new FakeChild(); spawned.push({ command, args, child }); return child as unknown as ChildProcess; } });
  return { keepAwake, spawned, logs };
}

describe("sleepInhibitorCommand", () => {
  it("blocks only idle sleep and ends with the runner process", () => {
    assert.deepEqual(sleepInhibitorCommand("darwin", 7), { command: "/usr/bin/caffeinate", args: ["-i", "-w", "7"] });
    const linux = sleepInhibitorCommand("linux", 7);
    assert.equal(linux?.command, "systemd-inhibit");
    assert.ok(linux?.args.includes("--what=idle") && linux.args.includes("--pid=7"));
    assert.equal(sleepInhibitorCommand("win32", 7), undefined);
  });
});

describe("KeepAwake", () => {
  it("holds one inhibitor while turns are active and releases it when none are", () => {
    const { keepAwake, spawned } = harness();
    try {
      keepAwake.update(0);
      assert.equal(spawned.length, 0);
      keepAwake.update(1);
      keepAwake.update(2);
      assert.equal(spawned.length, 1, "a second turn reuses the hold");
      assert.deepEqual(spawned[0]?.args, ["-i", "-w", "4242"]);
      keepAwake.update(1);
      assert.equal(spawned[0]?.child.killed, undefined);
      keepAwake.update(0);
      assert.equal(spawned[0]?.child.killed, "SIGTERM");
      assert.equal(keepAwake.holding, false);
      keepAwake.update(1);
      assert.equal(spawned.length, 2, "the next turn acquires again");
    } finally { keepAwake.close(); }
    assert.equal(spawned[1]?.child.killed, "SIGTERM", "close releases a held inhibitor");
    keepAwake.update(1);
    assert.equal(spawned.length, 2, "nothing is acquired after close");
  });

  it("stops trying where the inhibitor is missing, and re-acquires after an unexpected exit", () => {
    const missing = harness("linux");
    try {
      missing.keepAwake.update(1);
      missing.spawned[0]!.child.emit("error", Object.assign(new Error("spawn systemd-inhibit ENOENT"), { code: "ENOENT" }));
      missing.keepAwake.update(0);
      missing.keepAwake.update(1);
      assert.equal(missing.spawned.length, 1);
      assert.match(missing.logs.join("\n"), /Keep-awake is unavailable/);
    } finally { missing.keepAwake.close(); }

    const exited = harness();
    try {
      exited.keepAwake.update(1);
      exited.spawned[0]!.child.emit("exit", 1, null);
      assert.equal(exited.keepAwake.holding, false);
      exited.keepAwake.update(0);
      exited.keepAwake.update(1);
      assert.equal(exited.spawned.length, 2);
    } finally { exited.keepAwake.close(); }
  });

  it("does nothing on platforms without an inhibitor", () => {
    const { keepAwake, spawned } = harness("win32");
    keepAwake.update(3);
    keepAwake.close();
    assert.equal(spawned.length, 0);
  });

  it("the inhibitor process ends by itself when the runner process dies", { skip: process.platform !== "darwin" && process.platform !== "linux" }, async () => {
    // A stand-in runner; the real inhibitor command watches its PID. Uses `tail --pid` / `caffeinate -w` without holding sleep for long.
    const runner = spawn(process.execPath, ["-e", "setTimeout(() => {}, 60000)"], { stdio: "ignore" });
    const command = process.platform === "darwin" ? sleepInhibitorCommand("darwin", runner.pid!)! : { command: "tail", args: [`--pid=${runner.pid}`, "-f", "/dev/null"] };
    const inhibitor = spawn(command.command, command.args, { stdio: "ignore" });
    const exited = new Promise(resolve => inhibitor.once("exit", resolve));
    runner.kill("SIGKILL");
    const outcome = await Promise.race([exited.then(() => "exited"), new Promise(resolve => setTimeout(() => resolve("still running"), 5_000))]);
    if (outcome !== "exited") inhibitor.kill("SIGKILL");
    assert.equal(outcome, "exited");
  });
});
