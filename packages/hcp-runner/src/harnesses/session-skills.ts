import {mkdirSync, realpathSync, rmSync} from "node:fs";
import {mkdir, mkdtemp, rm, writeFile} from "node:fs/promises";
import {basename, dirname, extname, join, relative, resolve, sep} from "node:path";
import type {HarnessSessionSkills} from "@harness-control/protocol";

/** Plugin name under which session skills appear to Claude, e.g. `hcp-session-skills:<skill>`. */
export const SESSION_SKILLS_PLUGIN_NAME = "hcp-session-skills";

/**
 * One root per runner state file. The state file is held by one runner process at a time, so this root
 * is exclusive to that process and safe to clear at start (unlike the shared worktree root).
 */
export function defaultSessionSkillsRoot(statePath: string): string {
  return join(dirname(statePath), "session-skills", basename(statePath, extname(statePath)));
}

/**
 * Owns the runner's session-skill installs. Each session gets a fresh plugin directory under one
 * runner-exclusive root; nothing outside that root is ever written or removed.
 */
export class SessionSkillsStore {
  readonly #root: string;

  constructor(root: string) {
    const requested = resolve(root);
    // The root belongs to this runner only, so anything left in it came from a run that crashed.
    rmSync(requested, {recursive: true, force: true});
    mkdirSync(requested, {recursive: true, mode: 0o700});
    // Claude reports plugin paths as given; a canonical root keeps that readback exact.
    this.#root = realpathSync(requested);
  }

  /** Writes the skills as a local Claude plugin and returns its directory. Removes partial writes on failure. */
  async materialize(sessionId: string, skills: HarnessSessionSkills): Promise<string> {
    const prefix = sessionId.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 48);
    const directory = await mkdtemp(join(this.#root, `${prefix}-`));
    try {
      await writeOwned(directory, ".claude-plugin/plugin.json", JSON.stringify({
        name: SESSION_SKILLS_PLUGIN_NAME,
        description: "Skills installed by the harness runner for one session.",
      }));
      for (const skill of skills)
        for (const file of skill.files)
          await writeOwned(directory, `skills/${skill.name}/${file.path}`, Buffer.from(file.content_base64, "base64"));
      return directory;
    } catch (error) {
      await rm(directory, {recursive: true, force: true});
      throw error;
    }
  }

  async remove(directory: string): Promise<void> {
    const target = resolve(directory);
    if (dirname(target) !== this.#root) throw new Error("Session skills directory is outside the runner-owned root.");
    await rm(target, {recursive: true, force: true});
  }
}

async function writeOwned(directory: string, path: string, content: string | Buffer): Promise<void> {
  const target = resolve(directory, path);
  // The protocol already rejects absolute and dot-segment paths; this keeps the store safe on its own.
  const inside = relative(directory, target);
  if (!inside || inside.startsWith(`..${sep}`) || inside === "..") throw new Error(`Unsafe session skill path: ${path}`);
  await mkdir(dirname(target), {recursive: true, mode: 0o700});
  // `wx` refuses to follow or replace anything already present in the fresh directory.
  await writeFile(target, content, {flag: "wx", mode: 0o600});
}
