import { spawn as spawnProcess, type ChildProcess } from "node:child_process";

export type SleepInhibitorCommand = { command: string; args: string[] };

/**
 * A command that blocks idle sleep until it is killed or `runnerPid` exits, so a crashed runner
 * can never leave the machine awake. Lid-close and user-requested sleep are not blocked.
 */
export function sleepInhibitorCommand(platform: NodeJS.Platform, runnerPid: number): SleepInhibitorCommand | undefined {
  if (platform === "darwin") return { command: "/usr/bin/caffeinate", args: ["-i", "-w", String(runnerPid)] };
  if (platform === "linux") {
    // logind grants the idle inhibitor only while this child lives; `tail --pid` ends with the runner.
    return { command: "systemd-inhibit", args: ["--what=idle", "--who=HCP runner", "--why=Coding agents are working", "--mode=block",
      "tail", `--pid=${runnerPid}`, "-f", "/dev/null"] };
  }
  return undefined;
}

export type KeepAwakeOptions = {
  platform?: NodeJS.Platform;
  pid?: number;
  spawn?: (command: string, args: string[]) => ChildProcess;
  log: (message: string) => void;
};

/**
 * The one owner of the runner's sleep inhibitor. Holds it while at least one turn is active and
 * releases it as soon as none is. `update` is driven by the harness manager's running-turn count.
 */
export class KeepAwake {
  readonly #command: SleepInhibitorCommand | undefined;
  readonly #spawn: (command: string, args: string[]) => ChildProcess;
  readonly #log: (message: string) => void;
  #child: ChildProcess | undefined;
  /** Set when the platform cannot inhibit (for example, no systemd-inhibit); stops repeated attempts. */
  #unavailable = false;
  #closed = false;

  constructor(options: KeepAwakeOptions) {
    this.#command = sleepInhibitorCommand(options.platform ?? process.platform, options.pid ?? process.pid);
    this.#spawn = options.spawn ?? ((command, args) => spawnProcess(command, args, { stdio: "ignore", detached: false }));
    this.#log = options.log;
    // Backstop for process.exit paths that skip `close`; the inhibitor also watches the runner's PID.
    process.once("exit", this.close);
  }

  get holding(): boolean { return this.#child !== undefined; }

  update(activeTurns: number): void {
    if (this.#closed) return;
    if (activeTurns > 0) this.#acquire();
    else this.#release();
  }

  close = (): void => {
    if (this.#closed) return;
    this.#closed = true;
    process.removeListener("exit", this.close);
    this.#release();
  };

  #acquire(): void {
    if (this.#child || this.#unavailable || !this.#command) return;
    const child = this.#spawn(this.#command.command, this.#command.args);
    this.#child = child;
    child.once("error", (error: NodeJS.ErrnoException) => {
      if (this.#child === child) this.#child = undefined;
      this.#unavailable = true;
      this.#log(`Keep-awake is unavailable on this machine (${this.#command!.command}: ${error.message}). The computer may sleep while agents work.`);
    });
    child.once("exit", (code, signal) => {
      if (this.#child !== child) return;
      // Exited on its own while wanted (for example, logind refused). Retry on the next turn start.
      this.#child = undefined;
      this.#log(`Keep-awake stopped unexpectedly (${signal ?? `exit ${code}`}). The computer may sleep until the next turn starts.`);
    });
    this.#log("Keeping this computer awake while agents work.");
  }

  #release(): void {
    const child = this.#child;
    if (!child) return;
    this.#child = undefined;
    child.kill("SIGTERM");
    this.#log("Released keep-awake; no agent turns are active.");
  }
}
