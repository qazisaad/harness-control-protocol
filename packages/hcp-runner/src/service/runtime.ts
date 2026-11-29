import { randomUUID } from "node:crypto";
import { mkdir, readdir, readlink, rename, rm, stat, symlink } from "node:fs/promises";
import { join } from "node:path";

import type { ProviderPackageInstaller } from "../provider-setup/index.js";
import type { ServiceCommandRunner } from "./manager.js";

export const RUNNER_PACKAGE = "@harness-control/runner";
const VERSION_PATTERN = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;

/** A runner install that failed or did not report the requested version. Nothing was switched. */
export class RunnerRuntimeError extends Error {
  override name = "RunnerRuntimeError";
}

/**
 * Background services run a pinned copy of the runner, one folder per exact version:
 *   ~/.hcp-runner/runtime/<version>/   (npm prefix)
 *   ~/.hcp-runner/runtime/current -> <version>
 * Services start `current`, so switching or rolling back is one atomic link swap; restarts never
 * depend on an npx cache or a global install that npm may change underneath them.
 */
export class RunnerRuntime {
  readonly root: string;
  readonly #installer: ProviderPackageInstaller;
  readonly #exec: ServiceCommandRunner;
  readonly #nodePath: string;

  constructor(options: { home: string; installer: ProviderPackageInstaller; exec: ServiceCommandRunner; nodePath: string }) {
    this.root = join(options.home, ".hcp-runner", "runtime");
    this.#installer = options.installer;
    this.#exec = options.exec;
    this.#nodePath = options.nodePath;
  }

  /** The entry services run; it resolves through the `current` link at every start. */
  get currentEntry(): string { return entry(join(this.root, "current")); }

  async current(): Promise<string | undefined> {
    try { return await readlink(join(this.root, "current")); }
    catch (error: unknown) {
      if (errorCode(error) === "ENOENT") return undefined;
      throw error;
    }
  }

  /** Installs `version` beside the others unless present, and proves it starts and reports that version. */
  async ensure(version: string): Promise<void> {
    if (!VERSION_PATTERN.test(version)) throw new RunnerRuntimeError(`'${version}' is not an exact runner version.`);
    const directory = join(this.root, version);
    if (await exists(directory)) { await this.#verify(directory, version); return; }
    await mkdir(this.root, { recursive: true, mode: 0o700 });
    // Installed and verified in a private folder, then renamed, so a version folder is always whole.
    const staging = `${directory}.${randomUUID()}.partial`;
    try {
      await mkdir(staging, { mode: 0o700 });
      await this.#installer({ packageSpec: `${RUNNER_PACKAGE}@${version}`, prefix: staging });
      await this.#verify(staging, version);
      try { await rename(staging, directory); }
      catch (error: unknown) { if (!["EEXIST", "ENOTEMPTY"].includes(errorCode(error) ?? "")) throw error; }
    } finally { await rm(staging, { recursive: true, force: true }); }
  }

  /** Points `current` at an installed version in one rename. */
  async switchTo(version: string): Promise<void> {
    const temporary = join(this.root, `current.${randomUUID()}.tmp`);
    await symlink(version, temporary);
    try { await rename(temporary, join(this.root, "current")); }
    finally { await rm(temporary, { force: true }); }
  }

  /** Removes installed versions other than `keep` (the active one and the rollback target). */
  async prune(keep: string[]): Promise<void> {
    for (const name of await readdir(this.root)) {
      if (name === "current" || keep.includes(name) || !VERSION_PATTERN.test(name)) continue;
      await rm(join(this.root, name), { recursive: true, force: true });
    }
  }

  /** The trial start: the new code loads all of its modules and reports its version with the service's own Node. */
  async #verify(prefix: string, version: string): Promise<void> {
    const result = await this.#exec(this.#nodePath, [entry(prefix), "version"]);
    if (result.code !== 0 || !result.stdout.startsWith(`hcp-runner ${version} `)) {
      throw new RunnerRuntimeError(`The installed runner ${version} did not start: ${(result.stderr || result.stdout).trim().slice(-800) || `exit ${result.code}`}`);
    }
  }
}

function entry(prefix: string): string {
  return join(prefix, "node_modules", "@harness-control", "runner", "dist", "index.js");
}

async function exists(path: string): Promise<boolean> {
  try { await stat(path); return true; }
  catch (error: unknown) {
    if (errorCode(error) === "ENOENT") return false;
    throw error;
  }
}

function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}
