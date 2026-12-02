import { createHash } from "node:crypto";
import { z } from "zod";
import type { RunnerCredential } from "../pairing/index.js";

export type RunnerDemandState = { generation: number; pending: boolean };
export interface RunnerDemandSource {
  subscribe(update: (state: RunnerDemandState) => void, unavailable: () => void): () => void;
}
const stateSchema = z.object({ generation: z.number().finite().nonnegative(), pending: z.boolean() }).strict();

const DEFAULT_POLL_INTERVAL_SECONDS = 15;

/**
 * Generic HTTP polling demand source. Sends only the non-minting SHA-256 hash of
 * `credential_secret` (never the raw secret) so a stateless control-plane endpoint can
 * wake sleeping runners without holding open connections or importing app-specific SDKs.
 */
export function httpPollRunnerDemandSource(
  url: string,
  credential: RunnerCredential,
  pollIntervalSeconds: number = DEFAULT_POLL_INTERVAL_SECONDS,
  fetchImpl: typeof fetch = fetch,
): RunnerDemandSource {
  const intervalMs = Math.max(5, Math.min(300, pollIntervalSeconds)) * 1000;
  const credentialHash = createHash("sha256").update(credential.credential_secret).digest("hex");
  return {
    subscribe(update, unavailable) {
      let stopped = false;
      let timer: NodeJS.Timeout | undefined;
      let controller: AbortController | undefined;
      let lastGeneration: number | undefined;

      const scheduleNext = () => {
        if (stopped) return;
        timer = setTimeout(() => {
          void pollOnce();
        }, intervalMs);
      };

      const pollOnce = async () => {
        if (stopped) return;
        controller = new AbortController();
        try {
          const response = await fetchImpl(url, {
            method: "POST",
            headers: { "content-type": "application/json", accept: "application/json" },
            body: JSON.stringify({
              credential_id: credential.credential_id,
              credential_hash: credentialHash,
              runner_id: credential.runner_id,
              host_id: credential.host_id,
              ...(lastGeneration !== undefined ? { since_generation: lastGeneration } : {}),
            }),
            signal: controller.signal,
          });
          if (!response.ok) {
            if (!stopped) unavailable();
          } else {
            const parsed = stateSchema.safeParse(await response.json());
            if (parsed.success) {
              lastGeneration = parsed.data.generation;
              if (!stopped) update(parsed.data);
            } else if (!stopped) {
              unavailable();
            }
          }
        } catch {
          if (!stopped) unavailable();
        } finally {
          controller = undefined;
          scheduleNext();
        }
      };

      void pollOnce();
      return () => {
        stopped = true;
        if (timer) clearTimeout(timer);
        controller?.abort();
      };
    },
  };
}
