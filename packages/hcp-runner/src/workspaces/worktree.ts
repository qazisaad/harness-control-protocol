import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, realpath, rm, stat } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import type { HarnessWorkspaceIsolation, HarnessWorkspaceIsolationResult } from "@harness-control/protocol";

const GIT_TIMEOUT_MS = 30_000;
const GIT_MAX_BUFFER_BYTES = 1024 * 1024;
const COMMIT_HASH_PATTERN = /^[0-9a-f]{40,64}$/;

export type PreparedWorktree = {
  workspaceId: string;
  worktreeKey: string;
  sourceWorkspacePath: string;
  sourceCwd: string;
  worktreePath: string;
  effectiveCwd: string;
  baseCommit?: string;
  cleanup: "retain" | "delete_on_exit";
  created: boolean;
};

export class WorktreeIsolationError extends Error {
  constructor(
    readonly code: "workspace_isolation_unsupported" | "workspace_isolation_failed",
    message: string,
  ) {
    super(message);
    this.name = "WorktreeIsolationError";
  }
}

function runGit(cwd: string, args: string[]): Promise<{ stdout: string; stderr: string }> {
  return new Promise((resolvePromise, rejectPromise) => {
    execFile(
      "git",
      args,
      {
        cwd,
        timeout: GIT_TIMEOUT_MS,
        maxBuffer: GIT_MAX_BUFFER_BYTES,
        windowsHide: true,
        env: {
          PATH: process.env.PATH ?? "",
          HOME: process.env.HOME ?? "",
          GIT_TERMINAL_PROMPT: "0",
          LC_ALL: "C",
        },
      },
      (error, stdout, stderr) => {
        if (error) {
          const detail = (stderr || stdout || error.message).trim();
          rejectPromise(new Error(detail || `git ${args[0] ?? ""} failed`));
          return;
        }
        resolvePromise({ stdout, stderr });
      },
    );
  });
}

async function tryGit(cwd: string, args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await runGit(cwd, args);
    return stdout.trim();
  } catch {
    return undefined;
  }
}

async function canonicalGitCommonDir(cwd: string): Promise<string | undefined> {
  const raw = await tryGit(cwd, ["rev-parse", "--git-common-dir"]);
  if (!raw) return undefined;
  const resolved = isAbsolute(raw) ? raw : resolve(cwd, raw);
  try {
    return await realpath(resolved);
  } catch {
    return resolved;
  }
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * Owns runner-managed ephemeral git worktrees. Worktree paths are deterministic
 * from `(workspaceId, worktreeKey)` so retained conversations resume at the
 * exact same canonical `cwd` across idle restarts without losing edits.
 */
export class WorktreeManager {
  readonly #root: string;
  readonly #repoQueues = new Map<string, Promise<unknown>>();

  constructor(root: string) {
    this.#root = root;
  }

  get root(): string {
    return this.#root;
  }

  worktreePathFor(workspaceId: string, worktreeKey: string): string {
    const digest = createHash("sha256").update(`${workspaceId}\0${worktreeKey}`).digest("hex").slice(0, 24);
    return join(this.#root, digest);
  }

  async prepareWorktree(input: {
    workspaceId: string;
    sourceWorkspacePath: string;
    sourceCwd: string;
    isolation: HarnessWorkspaceIsolation;
  }): Promise<PreparedWorktree> {
    const sourceWorkspace = await realpath(input.sourceWorkspacePath);
    const sourceCwd = await realpath(input.sourceCwd);
    const relativeSubpath = relative(sourceWorkspace, sourceCwd);
    if (relativeSubpath.startsWith("..") || isAbsolute(relativeSubpath)) {
      throw new WorktreeIsolationError(
        "workspace_isolation_failed",
        "Session cwd must reside inside the configured workspace before creating a git worktree.",
      );
    }

    const insideWorkTree = await tryGit(sourceWorkspace, ["rev-parse", "--is-inside-work-tree"]);
    if (insideWorkTree !== "true") {
      throw new WorktreeIsolationError(
        "workspace_isolation_unsupported",
        "Isolated git worktrees require a git repository workspace.",
      );
    }
    const sourceCommonDir = await canonicalGitCommonDir(sourceWorkspace);
    if (!sourceCommonDir) {
      throw new WorktreeIsolationError(
        "workspace_isolation_unsupported",
        "Could not resolve git metadata for the configured workspace.",
      );
    }

    const cleanup = input.isolation.cleanup ?? "retain";
    const targetPath = this.worktreePathFor(input.workspaceId, input.isolation.worktree_key);

    return this.#serializeRepo(sourceCommonDir, async () => {
      await mkdir(this.#root, { recursive: true });
      let created = false;
      if (await pathExists(targetPath)) {
        const existingCommonDir = await canonicalGitCommonDir(targetPath);
        if (existingCommonDir === sourceCommonDir) {
          // Re-attach the existing worktree for this (workspaceId, worktreeKey).
        } else {
          throw new WorktreeIsolationError(
            "workspace_isolation_failed",
            `Worktree path '${targetPath}' exists but is not linked to this workspace's git repository.`,
          );
        }
      } else {
        const baseRef = input.isolation.base_ref ?? "HEAD";
        try {
          await runGit(sourceWorkspace, ["worktree", "add", "--detach", targetPath, baseRef]);
        } catch (error: unknown) {
          throw new WorktreeIsolationError(
            "workspace_isolation_failed",
            `Failed to create isolated git worktree at '${baseRef}': ${error instanceof Error ? error.message : String(error)}`,
          );
        }
        created = true;
      }

      const canonicalWorktree = await realpath(targetPath);
      const effectiveCwdCandidate = relativeSubpath ? join(canonicalWorktree, relativeSubpath) : canonicalWorktree;
      if (!(await pathExists(effectiveCwdCandidate))) {
        throw new WorktreeIsolationError(
          "workspace_isolation_failed",
          `Subdirectory '${relativeSubpath}' does not exist in the isolated worktree.`,
        );
      }
      const effectiveCwd = await realpath(effectiveCwdCandidate);
      const head = await tryGit(canonicalWorktree, ["rev-parse", "--verify", "-q", "HEAD"]);
      const baseCommit = head && COMMIT_HASH_PATTERN.test(head) ? head : undefined;

      return {
        workspaceId: input.workspaceId,
        worktreeKey: input.isolation.worktree_key,
        sourceWorkspacePath: sourceWorkspace,
        sourceCwd,
        worktreePath: canonicalWorktree,
        effectiveCwd,
        ...(baseCommit ? { baseCommit } : {}),
        cleanup,
        created,
      };
    });
  }

  async removeWorktree(worktree: Pick<PreparedWorktree, "sourceWorkspacePath" | "worktreePath">): Promise<void> {
    const sourceCommonDir = (await canonicalGitCommonDir(worktree.sourceWorkspacePath)) ?? worktree.sourceWorkspacePath;
    await this.#serializeRepo(sourceCommonDir, async () => {
      try {
        await runGit(worktree.sourceWorkspacePath, ["worktree", "remove", "--force", worktree.worktreePath]);
      } catch {
        await rm(worktree.worktreePath, { recursive: true, force: true });
      }
      await tryGit(worktree.sourceWorkspacePath, ["worktree", "prune"]);
    });
  }

  #serializeRepo<T>(repoKey: string, task: () => Promise<T>): Promise<T> {
    const previous = this.#repoQueues.get(repoKey) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    const tracked = next.finally(() => {
      if (this.#repoQueues.get(repoKey) === tracked) {
        this.#repoQueues.delete(repoKey);
      }
    });
    this.#repoQueues.set(repoKey, tracked);
    return next;
  }
}

export function worktreeEventMetadata(worktree: PreparedWorktree): HarnessWorkspaceIsolationResult {
  return {
    mode: "git_worktree",
    worktree_key: worktree.worktreeKey,
    worktree_path: worktree.worktreePath,
    source_cwd: worktree.sourceCwd,
    ...(worktree.baseCommit ? { base_commit: worktree.baseCommit } : {}),
    cleanup: worktree.cleanup,
  };
}

export function defaultWorktreeRoot(statePath: string): string {
  return join(dirname(statePath), "worktrees");
}
