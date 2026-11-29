import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";

/**
 * Written by `run` after the runner authenticated and opened its control-plane connection.
 * Service install and update read it as the health check: a version that cannot reach this point
 * (bad install, refused schema, crash on start) is never kept.
 */
const runnerReadySchema = z.object({
  version: z.string().min(1),
  pid: z.number().int().positive(),
  connected_at: z.string().datetime({ offset: true }),
}).strict();

export type RunnerReady = z.infer<typeof runnerReadySchema>;

export function runnerReadyPath(connectionDirectory: string): string {
  return join(connectionDirectory, "runner-ready.json");
}

export async function writeRunnerReady(connectionDirectory: string, version: string, pid: number = process.pid): Promise<void> {
  const path = runnerReadyPath(connectionDirectory);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, JSON.stringify({ version, pid, connected_at: new Date().toISOString() } satisfies RunnerReady), { mode: 0o600, flag: "wx" });
    await rename(temporary, path);
  } finally { await rm(temporary, { force: true }); }
}

export async function readRunnerReady(connectionDirectory: string): Promise<RunnerReady | undefined> {
  let raw: string;
  try { raw = await readFile(runnerReadyPath(connectionDirectory), "utf8"); }
  catch (error: unknown) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    throw error;
  }
  return runnerReadySchema.parse(JSON.parse(raw));
}
