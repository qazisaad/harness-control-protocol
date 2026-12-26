import { wireText } from "./wire-text.js";
import { readFileSync } from "node:fs";
import {
  HCP_MESSAGE_MAX_ENCODED_BYTES,
  HCP_PROVIDER_AUTHENTICATION_CAPABILITY,
  HCP_VERSION,
  createHcpEnvelope,
  parseJsonHcpMessage,
  type HcpError,
  type HcpHarnessEventPayload,
  type HcpHostCapabilitiesUpdatedPayload,
  type HcpHostHelloPayload,
  type HcpMessage,
} from "@harness-control/protocol";
import type { RunnerConfig } from "../config/index.js";
import { HarnessAdapterError } from "../harnesses/adapters.js";
import { HarnessSessionError, isCommandNotApplied, HarnessSessionManager } from "../harnesses/index.js";
import { ProviderInstanceRegistry } from "../host/provider-registry.js";

export type LocalHcpTransportOptions = {
  config: RunnerConfig;
  harnessSessions: HarnessSessionManager;
  runnerVersion?: string;
  sendToHost: (raw: string) => void;
};

export type LocalHcpTransport = {
  /** Delivers a serialized HCP envelope from the local application/SDK to the in-process runner. */
  receiveFromHost(raw: string): Promise<void>;
  /** Emits `host.hello` to initiate the in-process HCP handshake (no WebSocket or pairing required). */
  start(): void;
  /** Unsubscribes live event listeners without opening or closing any network socket. */
  close(): Promise<void>;
};

function toHcpError(error: unknown): HcpError {
  if (error instanceof HarnessSessionError || error instanceof HarnessAdapterError) {
    return { code: error.code, message: error.message, retryable: false };
  }
  return {
    code: "provider_internal",
    message: error instanceof Error ? error.message : String(error),
    retryable: false,
  };
}

/**
 * Zero-hop in-process HCP transport for local-first applications (such as desktop IDEs).
 * Connects any `@harness-control/sdk` `HcpHostConnection` directly to a `HarnessSessionManager`
 * in memory while preserving exact HCP protocol validation, sequencing, and event semantics.
 */
const DEFAULT_RUNNER_VERSION: string = (
  JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as { version: string }
).version;

export function createLocalHcpConnection(options: LocalHcpTransportOptions): LocalHcpTransport {
  const { config, harnessSessions, sendToHost } = options;
  const runnerVersion = options.runnerVersion ?? DEFAULT_RUNNER_VERSION;
  let accepted = false;
  let publishAuthentication = false;
  let latestStatuses: Awaited<ReturnType<typeof harnessSessions.providerDriverStatuses>> | undefined;
  let closed = false;
  const sentSequences = new Map<string, number>();

  const emit = (message: HcpMessage): void => {
    if (closed) return;
    sendToHost(wireText(message));
  };

  const emitEvent = (event: HcpHarnessEventPayload): void => {
    if (!accepted || closed) return;
    const last = sentSequences.get(event.session_id) ?? 0;
    if (event.sequence <= last) return;
    sentSequences.set(event.session_id, event.sequence);
    emit(createHcpEnvelope("harness.event", event));
  };

  const unsubscribeEvents = harnessSessions.subscribeEvents(
    (event) => emitEvent(event),
    () => undefined,
  );

  const sendCapabilities = async (): Promise<void> => {
    if (!accepted || closed) return;
    const [statuses] = await Promise.all([harnessSessions.providerDriverStatuses(),
      publishAuthentication ? harnessSessions.observeProviderAuthentications() : undefined]);
    latestStatuses = statuses;
    publishCapabilities();
  };

  /** Sends what was last observed, without asking any provider again. */
  const publishCapabilities = (): void => {
    if (!latestStatuses) return;
    const payload: HcpHostCapabilitiesUpdatedPayload = new ProviderInstanceRegistry(config, latestStatuses)
      .snapshot(new Date(), publishAuthentication ? id => harnessSessions.latestProviderAuthentication(id) : undefined);
    emit(createHcpEnvelope("host.capabilities.updated", payload));
  };

  // The observation is recorded after its listeners run.
  const unsubscribeAuthentication = harnessSessions.subscribeAuthenticationChanges(() => {
    if (publishAuthentication) setImmediate(publishCapabilities);
  });

  const ack = (commandId: string, duplicate = false): void => {
    emit(createHcpEnvelope("hcp.command.ack", {
      command_id: commandId,
      accepted_at: new Date().toISOString(),
      duplicate,
    }));
  };

  const nack = (commandId: string, error: HcpError, notApplied = false): void => {
    emit(createHcpEnvelope("hcp.command.nack", {
      command_id: commandId,
      rejected_at: new Date().toISOString(),
      error,
      ...(notApplied ? {not_applied: true as const} : {}),
    }));
  };

  return {
    start(): void {
      if (closed) return;
      const retainedEvents = harnessSessions.retainedEventRanges();
      const hello: HcpHostHelloPayload = {
        runner_id: config.runner_id,
        host_id: config.host_id ?? config.runner_id,
        runner_version: runnerVersion,
        supported_protocol_versions: [HCP_VERSION],
        capabilities: [
          "providers",
          "workspaces",
          "workspace_isolation_git_worktree",
          "worktree_cleanup_v1",
          "mcp_streamable_http",
          "durable_at_least_once",
          "session_snapshots",
          "local_in_process_transport",
          HCP_PROVIDER_AUTHENTICATION_CAPABILITY,
        ],
        ...(retainedEvents ? { retained_events: retainedEvents } : {}),
      };
      emit(createHcpEnvelope("host.hello", hello));
    },

    async receiveFromHost(raw: string): Promise<void> {
      if (closed) return;
      if (Buffer.byteLength(raw, "utf8") > HCP_MESSAGE_MAX_ENCODED_BYTES) {
        nack("unknown", {
          code: "message_too_large",
          message: `Control plane message exceeds ${HCP_MESSAGE_MAX_ENCODED_BYTES} encoded bytes.`,
          retryable: false,
        });
        return;
      }
      let envelope: HcpMessage;
      try {
        envelope = parseJsonHcpMessage(raw);
      } catch (error: unknown) {
        nack("unknown", {
          code: "invalid_message",
          message: error instanceof Error ? error.message : String(error),
          retryable: false,
        });
        return;
      }

      try {
        switch (envelope.type) {
          case "host.accepted": {
            accepted = true;
            publishAuthentication = envelope.payload.provider_authentication === true;
            await sendCapabilities();
            return;
          }
          case "host.rejected": {
            closed = true;
            unsubscribeEvents();
            unsubscribeAuthentication();
            return;
          }
          case "host.events.committed": {
            harnessSessions.commitEvents(envelope.payload, "committed");
            return;
          }
          case "host.worktree.cleanup.request": {
            if (!accepted) return;
            const { result, events } = await harnessSessions.cleanupWorktree(envelope.id, envelope.payload);
            for (const event of events) emitEvent(event);
            emit(createHcpEnvelope("host.worktree.cleanup.result", result));
            return;
          }
          case "harness.session.start": {
            const events = await harnessSessions.startSession(envelope.payload);
            ack(envelope.id);
            for (const event of events) emitEvent(event);
            return;
          }
          case "harness.turn.send": {
            const events = await harnessSessions.sendTurn(envelope.payload);
            ack(envelope.id);
            for (const event of events) emitEvent(event);
            return;
          }
          case "harness.turn.cancel": {
            const events = await harnessSessions.cancelTurn(envelope.payload.session_id, envelope.payload.turn_id);
            ack(envelope.id);
            for (const event of events) emitEvent(event);
            return;
          }
          case "harness.session.stop": {
            const events = await harnessSessions.stopSession(
              envelope.payload.session_id,
              envelope.payload.reason,
              envelope.payload.cleanup_worktree !== undefined ? { cleanupWorktree: envelope.payload.cleanup_worktree } : undefined,
            );
            ack(envelope.id);
            for (const event of events) emitEvent(event);
            return;
          }
          case "harness.approval.respond": {
            const resolution = await harnessSessions.respondToMcpReview(envelope.payload, (event) => emitEvent(event));
            ack(envelope.id);
            if (resolution.kind === "resumed") {
              void resolution.completion.then((events) => {
                for (const event of events) emitEvent(event);
              }).catch(() => undefined);
            }
            return;
          }
          case "harness.input.respond": {
            const resolution = await harnessSessions.respondToMcpInput(envelope.payload, (event) => emitEvent(event));
            ack(envelope.id);
            if (resolution.kind === "resumed") {
              void resolution.completion.then((events) => {
                for (const event of events) emitEvent(event);
              }).catch(() => undefined);
            }
            return;
          }
          case "harness.conversation.request": {
            const payload = await harnessSessions.conversationOperation(envelope.id, envelope.payload);
            emit(createHcpEnvelope("harness.conversation.result", payload));
            return;
          }
          case "harness.session.snapshot.request": {
            const payload = harnessSessions.sessionSnapshot(envelope.id, envelope.payload.session_id);
            emit(createHcpEnvelope("harness.session.snapshot", payload));
            return;
          }
          default:
            return;
        }
      } catch (error: unknown) {
        nack(envelope.id, toHcpError(error), isCommandNotApplied(error));
      }
    },

    async close(): Promise<void> {
      if (closed) return;
      closed = true;
      accepted = false;
      unsubscribeEvents();
      unsubscribeAuthentication();
      await harnessSessions.close();
    },
  };
}
