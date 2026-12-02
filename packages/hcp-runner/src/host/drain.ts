/**
 * How long a stopping runner waits for in-flight agent work to finish before it stops that work.
 * A restart (service update, `launchctl kickstart -k`, `systemctl restart`, Ctrl+C) otherwise
 * cancels running turns mid-flight. The service managers' stop timeouts derive from it.
 */
export const RUNNER_DRAIN_TIMEOUT_MS = 30 * 60_000;

/** launchd ExitTimeOut / systemd TimeoutStopSec: the drain plus time for the connection to close. */
export const SERVICE_STOP_TIMEOUT_SECONDS = RUNNER_DRAIN_TIMEOUT_MS / 1000 + 60;

export type DrainOutcome = "idle" | "timeout" | "forced";

/**
 * Resolves once `hasActiveWork` reports false, the timeout passes, or `forced` settles.
 * Polls in-process state only, so it costs no network or backend calls.
 */
export async function drainActiveWork(options: {
  hasActiveWork: () => boolean;
  forced: Promise<void>;
  timeoutMs?: number;
  pollMs?: number;
}): Promise<DrainOutcome> {
  const deadline = Date.now() + (options.timeoutMs ?? RUNNER_DRAIN_TIMEOUT_MS);
  let forced = false;
  void options.forced.then(() => { forced = true; });
  for (;;) {
    if (forced) return "forced";
    if (!options.hasActiveWork()) return "idle";
    if (Date.now() >= deadline) return "timeout";
    await Promise.race([options.forced, new Promise(resolve => setTimeout(resolve, options.pollMs ?? 500))]);
  }
}
