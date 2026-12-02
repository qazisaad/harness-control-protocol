import { createHash } from "node:crypto";
import WebSocket from "ws";
import { z } from "zod";
import type { RunnerCredential } from "../pairing/index.js";

export type RunnerDemandState = { generation: number; pending: boolean };
export interface RunnerDemandSource {
  subscribe(update: (state: RunnerDemandState) => void, unavailable: () => void): () => void;
}
const stateSchema = z.object({ generation: z.number().finite().nonnegative(), pending: z.boolean() }).strict();

const INITIAL_RECONNECT_MS = 1_000;
const MAX_RECONNECT_MS = 30_000;

/**
 * Generic push-based WebSocket demand source (zero polling, zero app-specific SDKs).
 * Authenticates the upgrade with the non-minting SHA-256 hash of `credential_secret`
 * (never the raw secret, never in query parameters) so a hibernating edge wake relay
 * can push `{ generation, pending }` frames with zero idle database reads.
 */
export function websocketRunnerDemandSource(url: string, credential: RunnerCredential): RunnerDemandSource {
  const credentialHash = createHash("sha256").update(credential.credential_secret).digest("hex");
  return {
    subscribe(update, unavailable) {
      let stopped = false;
      let socket: WebSocket | undefined;
      let reconnectTimer: NodeJS.Timeout | undefined;
      let backoffMs = INITIAL_RECONNECT_MS;

      const scheduleReconnect = () => {
        if (stopped || reconnectTimer) return;
        const delay = backoffMs;
        backoffMs = Math.min(MAX_RECONNECT_MS, backoffMs * 2);
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          connect();
        }, delay);
      };

      const connect = () => {
        if (stopped) return;
        const ws = new WebSocket(url, {
          headers: {
            "x-hcp-credential-id": credential.credential_id,
            "x-hcp-credential-hash": credentialHash,
            "x-hcp-runner-id": credential.runner_id,
            "x-hcp-host-id": credential.host_id,
          },
        });
        socket = ws;

        ws.on("open", () => {
          if (stopped || socket !== ws) return;
          backoffMs = INITIAL_RECONNECT_MS;
        });

        ws.on("message", (data: WebSocket.RawData) => {
          if (stopped || socket !== ws) return;
          try {
            const parsed = stateSchema.safeParse(JSON.parse(data.toString()));
            if (parsed.success) update(parsed.data);
            else unavailable();
          } catch {
            unavailable();
          }
        });

        ws.on("error", () => {
          if (stopped || socket !== ws) return;
          unavailable();
        });

        ws.on("close", () => {
          if (socket === ws) socket = undefined;
          if (stopped) return;
          unavailable();
          scheduleReconnect();
        });
      };

      connect();
      return () => {
        stopped = true;
        if (reconnectTimer) {
          clearTimeout(reconnectTimer);
          reconnectTimer = undefined;
        }
        const active = socket;
        socket = undefined;
        if (active && (active.readyState === WebSocket.OPEN || active.readyState === WebSocket.CONNECTING)) {
          active.close();
        }
      };
    },
  };
}
