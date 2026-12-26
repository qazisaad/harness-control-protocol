import {websocketRunnerDemandSource, type RunnerDemandSource} from "./runner-demand.js";
import type {RunnerCredential} from "../pairing/index.js";
import { AccountUsageReader } from "../accounts/index.js";
import { WorkspaceManager } from "../workspaces/index.js";
import { ProviderSetup, RemoteProviderSetup, defaultProviderInstallRoot, npmPackageInstaller, type ProviderPackageInstaller } from "../provider-setup/index.js";
import { createHash } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";

import {
  HCP_MESSAGE_MAX_ENCODED_BYTES,
  HCP_VERSION,
  HCP_COMMITTED_EVENT_CURSOR_CAPABILITY,
  HCP_PROVIDER_AUTHENTICATION_CAPABILITY,
  HCP_LOCAL_SERVERS_CAPABILITY,
  HCP_LOCAL_SERVER_EVENTS_CAPABILITY,
  createHcpEnvelope,
  parseHcpEnvelope,
  parseJsonHcpMessage,
  type HcpError,
  type HcpHarnessEventPayload,
  type HcpHostAcceptedMessage,
  type HcpHostCapabilitiesUpdatedPayload,
  type HcpHostHeartbeatPayload,
  type HcpHostHelloPayload,
  type HcpMachineHealth,
  type HcpMessage,
  type HcpSessionSnapshotPayload,
  type HcpConversationResultPayload,
  type HcpAckPayload,
  type HcpNackPayload,
  type RunnerDemandChannel,
  type ControlPlaneCommandMessageType,
  type LocalActionErrorPayload,
  type LocalActionResponsePayload,
} from "@harness-control/protocol";
import WebSocket from "ws";

import type { RunnerConfig } from "../config/index.js";
import { HarnessAdapterError } from "../harnesses/adapters.js";
import { HarnessSessionError, isCommandNotApplied, HarnessSessionManager, type HarnessReplayResult } from "../harnesses/index.js";
import { ProviderInstanceRegistry, type ProviderDriverStatus } from "../host/provider-registry.js";
import { MachineHealthReporter, MachineHealthSampler } from "../host/machine-health.js";
import { withWorkspaceGit } from "../workspaces/git.js";
import { LocalActionDispatcher, localActionHasEffect, type LocalActionDispatchOutcome } from "../local-actions/dispatcher.js";
import { LocalCapabilityExecutor } from "../local-actions/executors.js";
import { wireText } from "./wire-text.js";
import { LocalCallMismatchError, LocalServers, LocalSubscriptionMismatchError } from "../local-servers/index.js";
import type {
  PersistedCommandReceipt,
  PersistedLocalActionReceipt,
  RunnerStateStore,
} from "../state/index.js";

type CommandRecord =
  | {
      payloadHash: string;
      outcome: "pending";
      completion: Promise<SettledCommandRecord>;
    }
  | {
      payloadHash: string;
      outcome: "ack";
      snapshotPayload?: HcpSessionSnapshotPayload;
      conversationPayload?: HcpConversationResultPayload;
    }
  | {
      payloadHash: string;
      outcome: "nack";
      nackPayload: HcpNackPayload;
    };

type SettledCommandRecord = Exclude<CommandRecord, { outcome: "pending" }>;

type CommandExecutionResult = {
  events: HcpHarnessEventPayload[];
  snapshotPayload?: HcpSessionSnapshotPayload;
  conversationPayload?: HcpConversationResultPayload;
};

type LocalActionRecord =
  | {
      payloadHash: string;
      requestPayload: Extract<HcpMessage, { type: "local.action.request" }>["payload"];
      outcome: "pending";
      completion: Promise<SettledLocalActionRecord>;
    }
  | {
      payloadHash: string;
      requestPayload: Extract<HcpMessage, { type: "local.action.request" }>["payload"];
      outcome: "response";
      payload: LocalActionResponsePayload;
    }
  | {
      payloadHash: string;
      requestPayload: Extract<HcpMessage, { type: "local.action.request" }>["payload"];
      outcome: "error";
      payload: LocalActionErrorPayload;
    };

type SettledLocalActionRecord = Exclude<LocalActionRecord, { outcome: "pending" }>;

export type RunnerReconnectOptions = {
  initialDelayMs?: number;
  maxDelayMs?: number;
};

type RunnerAuthorization = {connection_token: string; demand?: RunnerDemandChannel | undefined};

export type RunnerConnectionOptions = {
  demandCredential?: RunnerCredential;
  demandSource?: RunnerDemandSource;
  idleMs?: number;
  config: RunnerConfig;
  configPath?: string;
  runnerVersion: string;
  connectionTokenProvider?: () => Promise<string | RunnerAuthorization | undefined>;
  onLog?: (message: string) => void;
  harnessSessions?: HarnessSessionManager;
  reconnect?: RunnerReconnectOptions;
  accountUsage?: AccountUsageReader;
  /** Where remote setup installs agents and how it fetches packages; defaults to npm into ~/.hcp-runner/providers. */
  providerSetup?: { installRoot?: string; installer?: ProviderPackageInstaller };
  /** Holds a private folder for each configured local server; defaults to one below ~/.hcp-runner. */
  localServersDirectory?: string;
  /** Samples host resources for heartbeats when the control plane opts in; defaults to the OS sampler. */
  machineHealth?: () => Promise<HcpMachineHealth>;
};

/** As long as one pairing or token request may take. */
const HANDSHAKE_TIMEOUT_MS = 15_000;
/** Events and status changes that come close together wake a sleeping connection once and travel together. */
const LOCAL_WAKE_DELAY_MS = 1_000;

export class RunnerConnection {
  readonly #config: RunnerConfig;
  readonly #workspaces: WorkspaceManager;
  readonly #providerSetup: RemoteProviderSetup;
  readonly #runnerVersion: string;
  readonly #connectionTokenProvider: (() => Promise<string | RunnerAuthorization | undefined>) | undefined;
  readonly #onLog: (message: string) => void;
  readonly #harnessSessions: HarnessSessionManager;
  readonly #stateStore: RunnerStateStore;
  readonly #localActionDispatcher: LocalActionDispatcher;
  readonly #reconnectInitialDelayMs: number;
  readonly #reconnectMaxDelayMs: number;
  readonly #accountUsage: AccountUsageReader;
  #providerStatuses: ProviderDriverStatus[] | undefined;
  readonly #demandCredential: RunnerCredential | undefined;
  #demandSource: RunnerDemandSource | undefined;
  #stopDemand: (() => void) | undefined;
  #demandReady = false;
  #demandPending = false;
  #demandGeneration: number | undefined;
  #idle = false;
  #idleTimer: NodeJS.Timeout | undefined;
  #idleMs: number;
  #lastActivity = Date.now();
  #opening: Promise<void> | undefined;
  #messageTasks = 0;
  #accepted = false;
  #socket: WebSocket | undefined;
  #heartbeatTimer: NodeJS.Timeout | undefined;
  #bytesRead: () => number = () => 0;
  readonly #machineHealth: () => Promise<HcpMachineHealth>;
  /** Present only while an accepted connection asked for machine health. */
  #healthReporter: MachineHealthReporter | undefined;
  #reconnectTimer: NodeJS.Timeout | undefined;
  #reconnectAttempt = 0;
  #closing = false;
  readonly #commandRecords = new Map<string, CommandRecord>();
  readonly #localActionRecords = new Map<string, LocalActionRecord>();
  readonly #localActionMismatchRecords = new Map<string, SettledLocalActionRecord>();
  readonly #lastSentEvent = new Map<string, number>();
  #unsubscribeEvents: (() => void) | undefined;
  #unsubscribeAuthentication: (() => void) | undefined;
  /** The host asked for login observations on this connection. */
  #publishAuthentication = false;
  #capabilityObservations = 0;
  readonly #localServers: LocalServers;
  #unsubscribeLocalServers: (() => void) | undefined;
  /** What the host was last told on this connection; absent when it did not ask for local servers. */
  #publishedLocalServers: { json: string; events: boolean } | undefined;
  #unsubscribeLocalEvents: (() => void) | undefined;
  /** The last sequence of the one events message the host has not confirmed on this connection. */
  #unconfirmedEvents: number | undefined;
  /** What the host asked for when it was last connected, so news about it may wake a sleeping connection. */
  #hostTakes = { localServers: false, events: false };
  #localWakeTimer: NodeJS.Timeout | undefined;

  constructor(options: RunnerConnectionOptions) {
    this.#config = options.config;
    this.#demandCredential = options.demandCredential;
    this.#demandSource = options.demandSource;
    this.#idleMs = options.idleMs ?? 300_000;
    this.#accountUsage = options.accountUsage ?? new AccountUsageReader(options.config);
    this.#runnerVersion = options.runnerVersion;
    const sampler = new MachineHealthSampler(options.config);
    this.#machineHealth = options.machineHealth ?? (() => sampler.sample());
    this.#connectionTokenProvider = options.connectionTokenProvider;
    this.#onLog = options.onLog ?? (() => undefined);
    this.#harnessSessions = options.harnessSessions ?? new HarnessSessionManager(options.config);
    this.#stateStore = this.#harnessSessions.stateStore();
    this.#workspaces = new WorkspaceManager(options.config, options.configPath, this.#harnessSessions);
    const harnessSessions = this.#harnessSessions;
    this.#providerSetup = new RemoteProviderSetup(options.config, options.configPath === undefined ? undefined : new ProviderSetup({
      config: options.config,
      configPath: options.configPath,
      installRoot: options.providerSetup?.installRoot ?? defaultProviderInstallRoot(),
      installer: options.providerSetup?.installer ?? npmPackageInstaller,
      probe: providers => harnessSessions.probeProviders(providers),
      commitConfiguration: change => harnessSessions.updateProviderConfiguration(change),
    }), this.#stateStore);
    this.#localServers = new LocalServers({
      servers: options.config.local_servers,
      store: this.#stateStore,
      credentialId: options.demandCredential?.credential_id,
      directory: options.localServersDirectory ?? join(homedir(), ".hcp-runner", "local-servers", options.config.runner_id.replace(/[^A-Za-z0-9_-]/g, "-")),
      runnerVersion: options.runnerVersion,
      onLog: this.#onLog,
    });
    this.#localActionDispatcher = new LocalActionDispatcher({
      executor: new LocalCapabilityExecutor(this.#harnessSessions.localCapabilityEngine()),
      resolveContext: (payload) => this.#harnessSessions.resolveLocalActionContext(payload),
      emitEvents: (sessionId, turnId, events) =>
        this.#harnessSessions.recordLocalActionEvents(sessionId, turnId, events),
    });
    this.#reconnectInitialDelayMs = options.reconnect?.initialDelayMs ?? 1_000;
    this.#reconnectMaxDelayMs = options.reconnect?.maxDelayMs ?? 30_000;
  }

  async connect(): Promise<void> {
    this.#closing = false;
    this.#unsubscribeEvents ??= this.#harnessSessions.subscribeEvents(event => {
      if (!this.#accepted) return;
      this.#sendEventIfConnected(event);
      // A failed turn gets a prompt health sample so "out of memory / disk full" is visible beside it.
      if (event.event_type === "turn.failed") this.#sendHeartbeat(true);
    },
      error => this.#onLog(error instanceof Error ? error.message : "Session event publication failed."));
    this.#unsubscribeAuthentication ??= this.#harnessSessions.subscribeAuthenticationChanges(providerInstanceId => {
      this.#accountUsage.invalidate(providerInstanceId);
      // A capability read in progress publishes this change itself.
      if (!this.#accepted || !this.#publishAuthentication || !this.#providerStatuses || this.#capabilityObservations) return;
      // The observation is recorded after its listeners run.
      setImmediate(() => {this.#publishCapabilities().catch((error: unknown) =>
        this.#onLog(error instanceof Error ? error.message : "Could not publish the provider login change."));});
    });
    this.#unsubscribeLocalServers ??= this.#localServers.subscribe(() => this.#publishOrWake());
    this.#unsubscribeLocalEvents ??= this.#localServers.onEvent(() => this.#deliverOrWake());
    this.#localServers.start();
    this.#subscribeDemand();
    await this.#openSocket();
  }

  /** Work that a planned stop should wait for. */
  hasActiveWork(): boolean {return this.#harnessSessions.hasActiveWork() || this.#localServers.hasRunningCalls();}

  async #openSocket(): Promise<void> {
    this.#stopReconnect();
    const authorization = this.#connectionTokenProvider
      ? await this.#connectionTokenProvider()
      : undefined;
    if (this.#closing || this.#idle) return;
    const connectionToken = typeof authorization === "string" ? authorization : authorization?.connection_token;
    if (typeof authorization === "object" && authorization.demand && this.#demandCredential && !this.#demandSource) {
      this.#idleMs = authorization.demand.idle_seconds * 1000;
      this.#demandSource = websocketRunnerDemandSource(authorization.demand.url, this.#demandCredential);
      this.#subscribeDemand();
    }
    const socket = new WebSocket(this.#config.control_plane_url, {
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
      ...(connectionToken ? { headers: { authorization: `Bearer ${connectionToken}` } } : {}),
    });
    this.#socket = socket;
    this.#accepted = false;
    this.#lastSentEvent.clear();

    socket.once("upgrade", response => {this.#bytesRead = () => response.socket.bytesRead;});
    socket.on("message", (data: WebSocket.RawData) => {
      if (this.#socket !== socket) return;
      this.#messageTasks++;
      this.#handleMessage(data.toString()).catch((error: unknown) => {
        this.#onLog(error instanceof Error ? error.message : "Failed to handle control plane message.");
      }).finally(() => {this.#messageTasks--; this.#lastActivity = Date.now();});
    });

    socket.on("close", () => {
      if (this.#socket !== socket) return;
      if (this.#socket === socket) {
        this.#socket = undefined;
        this.#accepted = false;
        this.#publishedLocalServers = undefined;
        this.#unconfirmedEvents = undefined;
      }
      this.#stopHeartbeat();
      this.#onLog("Runner disconnected from control plane.");
      if (!this.#closing && !this.#idle) {
        this.#scheduleReconnect();
      }
    });

    socket.on("error", (error: Error) => {
      if (this.#socket === socket) {
        this.#onLog(`Runner connection error: ${error.message}`);
      }
    });

    await new Promise<void>((resolve, reject) => {
      socket.once("open", () => {
        this.#reconnectAttempt = 0;
        this.#sendHello();
        resolve();
      });
      socket.once("error", reject);
    });
  }

  async close(): Promise<void> {
    this.#closing = true;
    this.#stopDemand?.(); this.#stopDemand = undefined;
    if (this.#idleTimer) clearInterval(this.#idleTimer); this.#idleTimer = undefined;
    this.#accepted = false;
    this.#unsubscribeEvents?.(); this.#unsubscribeEvents = undefined;
    this.#unsubscribeAuthentication?.(); this.#unsubscribeAuthentication = undefined;
    this.#unsubscribeLocalServers?.(); this.#unsubscribeLocalServers = undefined;
    this.#unsubscribeLocalEvents?.(); this.#unsubscribeLocalEvents = undefined;
    clearTimeout(this.#localWakeTimer); this.#localWakeTimer = undefined;
    try {
      const closed = await Promise.allSettled([this.#localServers.close(),
        this.#accountUsage.close().then(() => this.#harnessSessions.close())]);
      for (const result of closed) if (result.status === "rejected") throw result.reason;
    } finally {
      // Transport disposal cannot be held open by an honest unknown native closure.
      // The shutdown error and durable execution fence remain intact.
      this.#stopHeartbeat();
      this.#stopReconnect();
      await new Promise<void>((resolve) => {
      if (!this.#socket || this.#socket.readyState === WebSocket.CLOSED) {
        resolve();
        return;
      }

      this.#socket.once("close", () => {
        resolve();
      });
      this.#socket.close();
      });
    }
  }

  #sendHello(): void {
    const retainedEvents = this.#harnessSessions.retainedEventRanges();
    const payload: HcpHostHelloPayload = {
      runner_id: this.#config.runner_id,
      host_id: this.#config.host_id ?? this.#config.runner_id,
      runner_version: this.#runnerVersion,
      supported_protocol_versions: [HCP_VERSION],
      capabilities: [
        "providers",
        "account_usage",
        "workspaces",
        "workspace_isolation_git_worktree",
        "worktree_cleanup_v1",
        "mcp_streamable_http",
        ...(this.#config.restricted_export ? ["restricted_api_export_v1"] :
          ["local_filesystem", "local_git", "local_shell", "local_dev_server", HCP_LOCAL_SERVERS_CAPABILITY, HCP_LOCAL_SERVER_EVENTS_CAPABILITY]),
        "durable_at_least_once",
        "session_snapshots",
        "machine_health",
        HCP_COMMITTED_EVENT_CURSOR_CAPABILITY,
        HCP_PROVIDER_AUTHENTICATION_CAPABILITY,
      ],
      ...(retainedEvents ? { retained_events: retainedEvents } : {}),
    };

    this.#send(createHcpEnvelope("host.hello", payload));
  }

  async #handleMessage(raw: string): Promise<void> {
    if (Buffer.byteLength(raw, "utf8") > HCP_MESSAGE_MAX_ENCODED_BYTES) {
      this.#sendNack("unknown", {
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
      this.#sendParseNack(raw, error);
      return;
    }

    if (envelope.type !== "host.accepted") this.#lastActivity = Date.now();
    switch (envelope.type) {
      case "host.accepted":
        await this.#handleAccepted(envelope);
        return;
      case "host.rejected":
        this.#onLog(`Control plane rejected runner: ${envelope.payload.reason}`);
        await this.close();
        return;
      case "host.accounts.read": {
        const socket = this.#socket;
        if (!this.#accepted) {
          this.#sendNack(envelope.id, { code: "host_not_accepted", message: "Accept the host before reading account usage.", retryable: false });
          return;
        }
        try {
          const payload = await this.#accountUsage.read(envelope.id, envelope.payload);
          if (socket === this.#socket && this.#accepted) this.#send(createHcpEnvelope("host.accounts.snapshot", payload));
        } catch (error) {
          if (!(error instanceof Error)) throw error;
          if (socket === this.#socket && this.#accepted) this.#sendNack(envelope.id, { code: "account_read_failed", message: "Cannot read the requested provider accounts.", retryable: false });
        }
        return;
      }
      case "host.accounts.snapshot":
        return;
      case "host.workspaces.request": {
        const socket = this.#socket;
        if (!this.#accepted) return;
        const started = performance.now();
        if (envelope.payload.operation.kind !== "browse" && envelope.payload.operation.kind !== "list") {
          const evicted = await this.#harnessSessions.evictIdleSessions("Workspace configuration updated");
          for (const event of evicted) this.#sendEventIfConnected(event);
        }
        const result = await this.#workspaces.execute(envelope.id, envelope.payload);
        // Directory reads must not probe every provider or republish the catalog.
        if (envelope.metadata?.interactive_refresh === true) await this.#sendCapabilities();
        if (socket === this.#socket && this.#accepted) this.#send(createHcpEnvelope("host.workspaces.result", result, {duration_ms: performance.now() - started}));
        if (envelope.payload.operation.kind !== "browse" && envelope.metadata?.interactive_refresh !== true) await this.#sendCapabilities();
        return;
      }
      case "host.workspaces.result":
        return;
      case "host.worktree.cleanup.request": {
        const socket = this.#socket;
        if (!this.#accepted) return;
        const started = performance.now();
        const { result, events } = await this.#harnessSessions.cleanupWorktree(envelope.id, envelope.payload);
        for (const event of events) this.#sendEventIfConnected(event);
        if (socket === this.#socket && this.#accepted) {
          this.#send(createHcpEnvelope("host.worktree.cleanup.result", result, { duration_ms: performance.now() - started }));
        }
        return;
      }
      case "host.worktree.cleanup.result":
        return;
      case "host.providers.setup.request": {
        const socket = this.#socket;
        if (!this.#accepted) return;
        const started = performance.now();
        const {result, replayed} = await this.#providerSetup.execute(envelope.id, envelope.payload);
        if (socket === this.#socket && this.#accepted) this.#send(createHcpEnvelope("host.providers.setup.result", result, {duration_ms: performance.now() - started}));
        // Publish on whichever connection is current so a reconnected app still learns the new executable.
        if (!replayed && result.outcome.kind === "installed" && result.outcome.changed) await this.#sendCapabilities();
        return;
      }
      case "host.providers.setup.result":
        return;
      case "host.local_servers.call":
      case "host.local_servers.cancel":
        await this.#handleLocalCall(envelope);
        return;
      case "host.local_servers.subscribe":
      case "host.local_servers.events_committed":
        this.#handleLocalEvents(envelope);
        return;
      case "harness.session.start":
        await this.#handleCommand(envelope, (message) => this.#handleSessionStart(message));
        return;
      case "harness.conversation.request":
        await this.#handleCommand(envelope, async message => ({events: [],
          conversationPayload: await this.#harnessSessions.conversationOperation(message.id, message.payload)}));
        return;
      case "harness.session.snapshot.request":
        await this.#handleCommand(envelope, (message) => ({
          events: [],
          snapshotPayload: this.#harnessSessions.sessionSnapshot(message.id, message.payload.session_id),
        }));
        return;
      case "harness.turn.send":
        await this.#handleCommand(envelope, (message) => this.#handleTurnSend(message));
        return;
      case "harness.turn.cancel":
        await this.#handleCommand(envelope, (message) => this.#handleTurnCancel(message));
        return;
      case "harness.session.stop":
        await this.#handleCommand(envelope, (message) => this.#handleSessionStop(message));
        return;
      case "harness.approval.respond":
        await this.#handleCommand(envelope, async message => {
          const resolution = await this.#harnessSessions.respondToMcpReview(message.payload, event => this.#sendEventIfConnected(event));
          if (resolution.kind === "resumed") this.#watchTurn(resolution.completion, message.payload.session_id, message.payload.turn_id);
          return [];
        });
        return;
      case "harness.input.respond":
        await this.#handleCommand(envelope, async message => {
          const resolution = await this.#harnessSessions.respondToMcpInput(message.payload, event => this.#sendEventIfConnected(event));
          if (resolution.kind === "resumed" && message.payload.request_scope !== "session") this.#watchTurn(resolution.completion, message.payload.session_id, message.payload.turn_id);
          return [];
        });
        return;
      case "tool_servers.detach":
        await this.#handleCommand(envelope, message => this.#harnessSessions.detachToolServers(message.payload));
        return;
      case "local.action.request":
        await this.#handleLocalAction(envelope);
        return;
      case "host.events.committed":
        this.#harnessSessions.commitEvents(envelope.payload, "committed");
        return;
      case "hcp.command.ack":
      case "hcp.command.nack":
      case "host.hello":
      case "host.heartbeat":
      case "host.capabilities.updated":
      case "host.replay.unavailable":
      case "host.local_servers.updated":
      case "host.local_servers.call_result":
      case "host.local_servers.events":
      case "harness.session.snapshot":
      case "harness.conversation.result":
      case "local.action.response":
      case "local.action.error":
      case "harness.event":
        this.#onLog(`Ignoring inbound ${envelope.type}; it is not a runner command.`);
        return;
      default:
        const unsupportedEnvelope = envelope as { id: string; type: string; payload: unknown };
        this.#sendNack(commandIdFor(unsupportedEnvelope), {
          code: "unsupported_message_type",
          message: `${unsupportedEnvelope.type} is not supported as an inbound runner command.`,
          retryable: false,
        });
    }
  }

  async #handleAccepted(envelope: HcpHostAcceptedMessage): Promise<void> {
    this.#accepted = true;
    this.#lastActivity = Date.now();
    this.#onLog(`Control plane accepted ${envelope.payload.protocol_version}.`);
    const socket = this.#socket;
    // A process that kept running while its transport slept or dropped reports what it last observed,
    // as it would on a connection that never closed. Probing every agent takes seconds, and the work
    // that woke this runner waits for this message.
    const known = this.#providerStatuses;
    const allowed = !this.#config.restricted_export;
    this.#hostTakes = { localServers: allowed && envelope.payload.local_servers === true, events: allowed && envelope.payload.local_server_events === true };
    if (this.#hostTakes.localServers) {
      this.#publishedLocalServers = { json: "", events: this.#hostTakes.events };
      this.#publishLocalServers();
      this.#sendLocalEvents();
    }
    this.#publishAuthentication = envelope.payload.provider_authentication === true;
    if (known) await this.#publishCapabilities();
    else await this.#sendCapabilities();
    // Capability observation can outlast the connection; never start its timers after close or reconnect.
    if (this.#closing || !this.#accepted || socket !== this.#socket) return;
    this.#replayRequestedEvents(envelope.payload.resume);
    this.#startHeartbeat(envelope.payload.heartbeat_interval_seconds);
    // After #startHeartbeat, which clears the previous connection's reporter.
    const healthInterval = envelope.payload.machine_health_interval_seconds;
    if (healthInterval !== undefined) this.#healthReporter = new MachineHealthReporter(this.#machineHealth, healthInterval);
    if (this.#demandSource && !this.#idleTimer) this.#idleTimer = setInterval(() => this.#checkIdle(), Math.min(5000, this.#idleMs));
    await this.#harnessSessions.recoverMcpReviews(event => this.#sendEventIfConnected(event),
      (completion, sessionId, turnId) => this.#watchTurn(completion, sessionId, turnId));
    if (known) await this.#refreshCapabilities(known);
  }

  #replayRequestedEvents(cursor: HcpHostAcceptedMessage["payload"]["resume"]): void {
    if (!cursor) {
      return;
    }
    // The control plane durably applied everything up to its resume cursor.
    this.#harnessSessions.commitEvents(cursor, "resume");
    const replay: HarnessReplayResult = this.#harnessSessions.replayEventsAfter(cursor);
    for (const unavailable of replay.unavailable) {
      this.#send(createHcpEnvelope("host.replay.unavailable", unavailable));
    }
    for (const event of replay.events) {
      this.#sendEventIfConnected(event);
    }
  }

  async #handleCommand<TMessage extends Extract<HcpMessage, { type: ControlPlaneCommandMessageType }>>(
    envelope: TMessage,
    handler: (
      message: TMessage,
    ) => HcpHarnessEventPayload[] | CommandExecutionResult | Promise<HcpHarnessEventPayload[] | CommandExecutionResult>,
  ): Promise<void> {
    const commandId: string = commandIdFor(envelope);
    const commandHash: string = hashCommandPayload(envelope);
    const persistedReceipt: PersistedCommandReceipt | undefined = this.#stateStore.getCommandReceipt(commandId);
    const existingRecord: CommandRecord | undefined =
      this.#commandRecords.get(commandId) ?? (persistedReceipt ? commandRecordFromReceipt(persistedReceipt) : undefined);

    if (existingRecord !== undefined) {
      if (existingRecord.payloadHash === commandHash) {
        if (existingRecord.outcome === "pending") {
          const settledRecord: SettledCommandRecord = await existingRecord.completion;
          if (settledRecord.outcome === "ack") {
            this.#sendAck(commandId, true);
            if (settledRecord.snapshotPayload) {
              this.#send(createHcpEnvelope("harness.session.snapshot", settledRecord.snapshotPayload));
            }
            if (settledRecord.conversationPayload) this.#send(createHcpEnvelope("harness.conversation.result", settledRecord.conversationPayload));
          } else {
            this.#sendNackPayload(settledRecord.nackPayload);
          }
          return;
        }
        if (existingRecord.outcome === "ack") {
          this.#sendAck(commandId, true);
          if (existingRecord.snapshotPayload) {
            this.#send(createHcpEnvelope("harness.session.snapshot", existingRecord.snapshotPayload));
          }
          if (existingRecord.conversationPayload) this.#send(createHcpEnvelope("harness.conversation.result", existingRecord.conversationPayload));
        } else {
          this.#sendNackPayload(existingRecord.nackPayload);
        }
        return;
      }

      this.#sendNack(commandId, {
        code: "duplicate_command_payload_mismatch",
        message: `Command '${commandId}' was already seen with a different payload.`,
        retryable: false,
      });
      return;
    }

    let settleCommand: (record: SettledCommandRecord) => void;
    const completion: Promise<SettledCommandRecord> = new Promise<SettledCommandRecord>((resolve) => {
      settleCommand = resolve;
    });
    this.#commandRecords.set(commandId, {
      payloadHash: commandHash,
      outcome: "pending",
      completion,
    });

    try {
      const execution: HcpHarnessEventPayload[] | CommandExecutionResult = await handler(envelope);
      const result: CommandExecutionResult = Array.isArray(execution) ? { events: execution } : execution;
      const settledAt: string = new Date().toISOString();
      const record: SettledCommandRecord = {
        payloadHash: commandHash,
        outcome: "ack",
        ...(result.snapshotPayload ? { snapshotPayload: result.snapshotPayload } : {}),
        ...(result.conversationPayload ? {conversationPayload: result.conversationPayload} : {}),
      };
      this.#commandRecords.set(commandId, record);
      this.#stateStore.setCommandReceipt(commandId, {
        payloadHash: commandHash,
        outcome: "ack",
        settledAt,
        ...(result.snapshotPayload ? { snapshotPayload: result.snapshotPayload } : {}),
        ...(result.conversationPayload ? {conversationPayload: result.conversationPayload} : {}),
      });
      settleCommand!(record);
      this.#sendAck(commandId, false);
      if (result.snapshotPayload) {
        this.#send(createHcpEnvelope("harness.session.snapshot", result.snapshotPayload));
      }
      if (result.conversationPayload) this.#send(createHcpEnvelope("harness.conversation.result", result.conversationPayload));
      for (const event of result.events) {
        this.#sendEventIfConnected(event);
      }
    } catch (error: unknown) {
      const nackPayload: HcpNackPayload = isCommandNotApplied(error)
        ? {...createNackPayload(commandId, toHcpError(error)), not_applied: true}
        : createNackPayload(commandId, toHcpError(error));
      const record: SettledCommandRecord = {
        payloadHash: commandHash,
        outcome: "nack",
        nackPayload,
      };
      this.#commandRecords.set(commandId, record);
      this.#stateStore.setCommandReceipt(commandId, {
        payloadHash: commandHash,
        outcome: "nack",
        settledAt: new Date().toISOString(),
        nackPayload,
      });
      settleCommand!(record);
      this.#sendNackPayload(nackPayload);
    }
  }

  async #handleSessionStart(envelope: Extract<HcpMessage, { type: "harness.session.start" }>): Promise<HcpHarnessEventPayload[]> {
    const admittedSocket = this.#socket;
    this.#localActionDispatcher.markSessionActive(envelope.payload.session_id);
    try {
      const events = await this.#harnessSessions.startSession(envelope.payload);
      if (envelope.payload.first_turn) {
        if (admittedSocket !== this.#socket || !this.#accepted || this.#socket?.readyState !== WebSocket.OPEN) {
          await this.#harnessSessions.cancelTurn(envelope.payload.session_id, envelope.payload.first_turn.turn_id);
        }
        for (const event of events) this.#sendEventIfConnected(event);
        this.#watchTurn(this.#harnessSessions.sendFirstTurn(envelope.payload, event => this.#sendEventIfConnected(event)),
          envelope.payload.session_id, envelope.payload.first_turn.turn_id);
        return [];
      }
      return events;
    } catch (error: unknown) {
      const replay = this.#harnessSessions.replayEventsAfter({sessions: [
        {session_id: envelope.payload.session_id, last_event_sequence: 0},
      ]});
      for (const event of replay.events) this.#sendEventIfConnected(event);
      throw error;
    }
  }

  #handleTurnSend(envelope: Extract<HcpMessage, { type: "harness.turn.send" }>): HcpHarnessEventPayload[] {
    const completion: Promise<HcpHarnessEventPayload[]> = this.#harnessSessions.sendTurn(
      envelope.payload,
      (event: HcpHarnessEventPayload): void => this.#sendEventIfConnected(event),
    );
    this.#watchTurn(completion, envelope.payload.session_id, envelope.payload.turn_id);
    return [];
  }

  #watchTurn(completion: Promise<HcpHarnessEventPayload[]>, sessionId: string, turnId: string): void {
    completion
      .then((events: HcpHarnessEventPayload[]): void => {
        for (const event of events) {
          this.#sendEventIfConnected(event);
        }
      })
      .catch((error: unknown): void => {
        const failedEvent: HcpHarnessEventPayload = this.#harnessSessions.recordTurnFailure(
          sessionId,
          turnId,
          error,
        );
        this.#sendEventIfConnected(failedEvent);
      });
  }

  #handleTurnCancel(envelope: Extract<HcpMessage, { type: "harness.turn.cancel" }>): Promise<HcpHarnessEventPayload[]> {
    return this.#harnessSessions.cancelTurn(envelope.payload.session_id, envelope.payload.turn_id);
  }

  async #handleSessionStop(envelope: Extract<HcpMessage, { type: "harness.session.stop" }>): Promise<HcpHarnessEventPayload[]> {
    const events: HcpHarnessEventPayload[] = await this.#harnessSessions.stopSession(
      envelope.payload.session_id,
      envelope.payload.reason,
      envelope.payload.cleanup_worktree === undefined
        ? undefined
        : { cleanupWorktree: envelope.payload.cleanup_worktree },
    );
    await this.#localActionDispatcher.stopDevServersForSession(envelope.payload.session_id);
    return events;
  }

  async #handleLocalAction(envelope: Extract<HcpMessage, { type: "local.action.request" }>): Promise<void> {
    const requestId: string = envelope.payload.request_id;
    const payloadHash: string = hashCommandPayload(envelope);
    const persistedReceipt: PersistedLocalActionReceipt | undefined = this.#stateStore.getLocalActionReceipt(requestId);
    const existingRecord: LocalActionRecord | undefined =
      this.#localActionRecords.get(requestId) ??
      (persistedReceipt ? localActionRecordFromReceipt(persistedReceipt) : undefined);

    if (existingRecord !== undefined) {
      if (existingRecord.payloadHash === payloadHash) {
        if (existingRecord.outcome === "pending") {
          const settledRecord: SettledLocalActionRecord = await existingRecord.completion;
          this.#sendLocalActionRecord(settledRecord);
          return;
        }
        this.#sendLocalActionRecord(existingRecord);
        return;
      }

      const mismatchKey: string = `${requestId}:${payloadHash}`;
      const existingMismatchRecord: SettledLocalActionRecord | undefined = this.#localActionMismatchRecords.get(mismatchKey);
      if (existingMismatchRecord) {
        this.#sendLocalActionRecord(existingMismatchRecord);
        return;
      }

      const mismatchOutcome: LocalActionDispatchOutcome = this.#localActionDispatcher.duplicatePayloadMismatch(envelope.payload);
      const mismatchRecord: SettledLocalActionRecord =
        mismatchOutcome.type === "response"
          ? {
              payloadHash,
              requestPayload: envelope.payload,
              outcome: "response",
              payload: mismatchOutcome.payload,
            }
          : {
              payloadHash,
              requestPayload: envelope.payload,
              outcome: "error",
              payload: mismatchOutcome.payload,
            };
      this.#localActionMismatchRecords.set(mismatchKey, mismatchRecord);
      for (const event of mismatchOutcome.events) {
        this.#sendEventIfConnected(event);
      }
      this.#sendLocalActionRecord(mismatchRecord);
      return;
    }

    if (localActionHasEffect(envelope.payload.action)) {
      // Saved first and replaced by the real result below; only a crash in between leaves it as the answer.
      this.#stateStore.setLocalActionReceipt(requestId, {
        payloadHash,
        requestPayload: envelope.payload,
        outcome: "error",
        settledAt: new Date().toISOString(),
        payload: this.#localActionDispatcher.interruptedOutcome(envelope.payload).payload,
      });
    }

    let settleLocalAction: (record: SettledLocalActionRecord) => void;
    const completion: Promise<SettledLocalActionRecord> = new Promise<SettledLocalActionRecord>((resolve) => {
      settleLocalAction = resolve;
    });
    this.#localActionRecords.set(requestId, {
      payloadHash,
      requestPayload: envelope.payload,
      outcome: "pending",
      completion,
    });

    const outcome: LocalActionDispatchOutcome = await this.#localActionDispatcher.dispatch(envelope.payload);
    const record: SettledLocalActionRecord =
      outcome.type === "response"
        ? {
            payloadHash,
            requestPayload: envelope.payload,
            outcome: "response",
            payload: outcome.payload,
          }
        : {
            payloadHash,
            requestPayload: envelope.payload,
            outcome: "error",
            payload: outcome.payload,
          };
    this.#localActionRecords.set(requestId, record);
    const persistedRecord: PersistedLocalActionReceipt =
      record.outcome === "response"
        ? {
            payloadHash,
            requestPayload: envelope.payload,
            outcome: "response",
            settledAt: new Date().toISOString(),
            payload: record.payload,
          }
        : {
            payloadHash,
            requestPayload: envelope.payload,
            outcome: "error",
            settledAt: new Date().toISOString(),
            payload: record.payload,
          };
    this.#stateStore.setLocalActionReceipt(requestId, persistedRecord);
    settleLocalAction!(record);
    for (const event of outcome.events) {
      this.#sendEventIfConnected(event);
    }
    this.#sendLocalActionRecord(record);
  }

  async #handleLocalCall(envelope: Extract<HcpMessage, { type: "host.local_servers.call" | "host.local_servers.cancel" }>): Promise<void> {
    const socket = this.#socket;
    if (!this.#publishedLocalServers) {
      this.#sendNack(envelope.id, { code: "local_servers_not_enabled", message: "Accept the host with local_servers before calling a local server.", retryable: false });
      return;
    }
    try {
      const outcome = envelope.type === "host.local_servers.call"
        ? await this.#localServers.call(envelope.payload) : await this.#localServers.cancel(envelope.payload.call_id);
      // On a newer connection the app asks again and receives the saved outcome.
      if (socket === this.#socket && this.#accepted)
        this.#send(createHcpEnvelope("host.local_servers.call_result", { call_id: envelope.payload.call_id, outcome }));
    } catch (error: unknown) {
      if (socket !== this.#socket || !this.#accepted) throw error;
      this.#sendNack(envelope.id, error instanceof LocalCallMismatchError
        ? { code: "duplicate_call_payload_mismatch", message: error.message, retryable: false } : toHcpError(error));
    }
  }

  #handleLocalEvents(envelope: Extract<HcpMessage, { type: "host.local_servers.subscribe" | "host.local_servers.events_committed" }>): void {
    if (!this.#publishedLocalServers?.events) {
      this.#sendNack(envelope.id, { code: "local_server_events_not_enabled", message: "Accept the host with local_server_events before subscribing to events.", retryable: false });
      return;
    }
    if (envelope.type === "host.local_servers.subscribe") {
      try {this.#localServers.subscribeEvents(envelope.payload);} catch (error: unknown) {
        this.#sendNack(envelope.id, error instanceof LocalSubscriptionMismatchError
          ? { code: "duplicate_subscription_payload_mismatch", message: error.message, retryable: false } : toHcpError(error));
        return;
      }
      this.#sendAck(envelope.id, false);
      return;
    }
    const sent = this.#unconfirmedEvents;
    if (sent === undefined) return;
    // Never past what this connection was sent, so no confirmation can drop an event the host has not seen.
    this.#localServers.commitEvents(Math.min(envelope.payload.through_sequence, sent));
    if (envelope.payload.through_sequence < sent) return;
    this.#unconfirmedEvents = undefined;
    this.#sendLocalEvents();
  }

  /** One message at a time; the confirmation of it sends the next. */
  #sendLocalEvents(): void {
    if (!this.#publishedLocalServers?.events || this.#unconfirmedEvents !== undefined || !this.#accepted || this.#socket?.readyState !== WebSocket.OPEN) return;
    const items = this.#localServers.nextEvents(), last = items.at(-1);
    if (!last) return;
    this.#unconfirmedEvents = last.sequence;
    this.#send(createHcpEnvelope("host.local_servers.events", { items }));
  }

  /** A connection that is lost or still opening sends what is saved once the host accepts it. */
  #deliverOrWake(): void {
    if (!this.#idle) this.#sendLocalEvents();
    else if (this.#hostTakes.events) this.#wakeSoon();
  }

  /** Somebody may be looking at "Sign in needed" while they sign in, so a change is not kept until the next work. */
  #publishOrWake(): void {
    if (!this.#idle) this.#publishLocalServers();
    else if (this.#hostTakes.localServers) this.#wakeSoon();
  }

  #wakeSoon(): void {
    this.#localWakeTimer ??= setTimeout(() => {
      this.#localWakeTimer = undefined;
      this.#wakeFromIdle();
    }, LOCAL_WAKE_DELAY_MS);
  }

  #publishLocalServers(): void {
    const published = this.#publishedLocalServers;
    if (!published || !this.#accepted || this.#socket?.readyState !== WebSocket.OPEN) return;
    const report = this.#localServers.report({ events: published.events });
    const json = JSON.stringify(report);
    if (json === published.json) return;
    published.json = json;
    this.#send(createHcpEnvelope("host.local_servers.updated", report));
    // The host often answers a change, for example with the events it wants. Falling asleep now would lose the answer.
    this.#lastActivity = Date.now();
  }

  /** Reports an agent that was installed, updated, signed out or removed since `known` was observed. */
  async #refreshCapabilities(known: ProviderDriverStatus[]): Promise<void> {
    const observed = await this.#harnessSessions.providerDriverStatuses();
    if (this.#publishAuthentication || !isDeepStrictEqual(observed, known)) await this.#sendCapabilities(observed);
  }

  async #sendCapabilities(statuses?: ProviderDriverStatus[]): Promise<void> {
    const socket = this.#socket;
    this.#capabilityObservations++;
    try {
      const authentication = this.#publishAuthentication ? this.#harnessSessions.observeProviderAuthentications() : undefined;
      const [observed] = await Promise.all([statuses ?? this.#harnessSessions.providerDriverStatuses(), authentication]);
      this.#providerStatuses = observed;
    } finally {this.#capabilityObservations--;}
    await this.#publishCapabilities(socket);
  }

  /** Sends what was last observed, without asking any provider again. */
  async #publishCapabilities(socket = this.#socket): Promise<void> {
    const registry = new ProviderInstanceRegistry(this.#config, this.#providerStatuses);
    const git = await withWorkspaceGit(registry.snapshot().workspaces);
    const snapshot = registry.snapshot(new Date(), this.#publishAuthentication
      ? id => this.#harnessSessions.latestProviderAuthentication(id) : undefined);
    const payload: HcpHostCapabilitiesUpdatedPayload = { ...snapshot, workspaces: git, workspace_management: this.#workspaces.snapshot(), provider_setup: this.#providerSetup.snapshot() };
    if (socket === this.#socket && this.#accepted) this.#send(createHcpEnvelope("host.capabilities.updated", payload));
  }

  #subscribeDemand(): void {
    if (!this.#demandSource || this.#stopDemand) return;
    this.#stopDemand = this.#demandSource.subscribe(state => {
      const changed = this.#demandGeneration !== undefined && state.generation > this.#demandGeneration;
      this.#demandGeneration = state.generation;
      this.#demandReady = true;
      this.#demandPending = state.pending;
      if (changed || state.pending) {this.#lastActivity = Date.now(); this.#wakeFromIdle();}
    }, () => {
      // Never deliberately disconnect without a working wake path.
      this.#demandReady = false;
      this.#wakeFromIdle();
    });
  }

  #wakeFromIdle(): void {
    if (!this.#idle || this.#closing) return;
    this.#idle = false;
    this.#lastActivity = Date.now();
    // Wait for the old close before replacing it; stale close handlers must not
    // stop a new socket's heartbeat or schedule a duplicate reconnect.
    const old = this.#socket;
    const open = () => {
      if (this.#opening || this.#closing) return;
      this.#opening = this.#openSocket().catch(() => this.#scheduleReconnect()).finally(() => {this.#opening = undefined;});
    };
    if (old && old.readyState !== WebSocket.CLOSED) old.once("close", open); else open();
  }

  #checkIdle(): void {
    const pending = [...this.#commandRecords.values(), ...this.#localActionRecords.values()].some(record => record.outcome === "pending");
    if (!this.#accepted || !this.#demandReady || this.#demandPending || this.#messageTasks || this.#unconfirmedEvents !== undefined || (this.#hostTakes.localServers && this.#localServers.starting) || pending || this.#harnessSessions.hasActiveWork()) {this.#lastActivity = Date.now(); return;}
    if (Date.now() - this.#lastActivity < this.#idleMs) return;
    this.#idle = true;
    this.#stopReconnect(); this.#stopHeartbeat();
    this.#socket?.close(4001, "hcp-idle");
    this.#onLog("Runner transport sleeping; workflow or settings activity will reconnect it.");
  }

  #startHeartbeat(intervalSeconds: number): void {
    this.#stopHeartbeat();
    const intervalMs: number = Math.max(1, intervalSeconds) * 1000;
    const linkIsDead = this.#watchLink();
    this.#heartbeatTimer = setInterval(() => {
      // terminate() emits close, which reconnects.
      if (linkIsDead()) this.#socket?.terminate(); else this.#sendHeartbeat(false);
    }, intervalMs);
  }

  /**
   * After sleep or a network change a connection can stay open without carrying anything, for many minutes.
   * A live peer answers every ping, so the link is dead once nothing at all arrived for two intervals.
   * Counted in ticks, not time: a computer that wakes up first gets the chance to hear an answer.
   */
  #watchLink(): () => boolean {
    const socket = this.#socket, bytesRead = this.#bytesRead;
    let heard = bytesRead(), silentTicks = -1;
    return () => {
      const now = bytesRead();
      // Behind a large message that is still being sent, a ping has not left yet.
      silentTicks = now !== heard || (socket?.bufferedAmount ?? 0) > 0 ? 0 : silentTicks + 1;
      heard = now;
      if (silentTicks >= 2) return true;
      if (socket?.readyState === WebSocket.OPEN) socket.ping();
      return false;
    };
  }

  /** Health rides on the existing heartbeat: no extra timer or message type. */
  #sendHeartbeat(afterFailure: boolean): void {
    const socket = this.#socket;
    const reporter = this.#healthReporter;
    const health = reporter ? reporter.take(afterFailure).catch((error: unknown) => {
      // The heartbeat itself must still go out; the missing sample is reported, not hidden.
      this.#onLog(`Machine health sample failed: ${error instanceof Error ? error.message : String(error)}`);
      return undefined;
    }) : Promise.resolve(undefined);
    void health.then(machineHealth => {
      if (afterFailure && !machineHealth) return;
      // Sampling is async; the socket may have closed or been replaced meanwhile.
      if (!this.#accepted || socket !== this.#socket || socket?.readyState !== WebSocket.OPEN) return;
      const payload: HcpHostHeartbeatPayload = {
        host_id: this.#config.host_id ?? this.#config.runner_id,
        status: reporter?.conditions.length ? "degraded" : "online",
        active_sessions: this.#harnessSessions.activeSessionCount(),
        ...(machineHealth ? { machine_health: machineHealth } : {}),
      };
      this.#send(createHcpEnvelope("host.heartbeat", payload));
    });
  }

  #stopHeartbeat(): void {
    this.#healthReporter = undefined;
    if (this.#heartbeatTimer) {
      clearInterval(this.#heartbeatTimer);
      this.#heartbeatTimer = undefined;
    }
  }

  #scheduleReconnect(): void {
    if (this.#reconnectTimer) {
      return;
    }

    const delayMs: number = Math.min(
      this.#reconnectMaxDelayMs,
      this.#reconnectInitialDelayMs * 2 ** this.#reconnectAttempt,
    );
    this.#reconnectAttempt += 1;
    this.#reconnectTimer = setTimeout(() => {
      this.#reconnectTimer = undefined;
      if (this.#closing || this.#idle) {
        return;
      }
      this.#openSocket().catch((error: unknown) => {
        this.#onLog(error instanceof Error ? error.message : "Runner reconnect failed.");
        if (!this.#closing) {
          this.#scheduleReconnect();
        }
      });
    }, delayMs);
  }

  #stopReconnect(): void {
    if (this.#reconnectTimer) {
      clearTimeout(this.#reconnectTimer);
      this.#reconnectTimer = undefined;
    }
  }

  #send(envelope: unknown): void {
    if (!this.#socket || this.#socket.readyState !== WebSocket.OPEN) {
      throw new Error("Runner is not connected to the control plane.");
    }

    this.#socket.send(wireText(envelope));
  }

  #sendEventIfConnected(event: HcpHarnessEventPayload): void {
    this.#lastActivity = Date.now();
    if (!this.#socket || this.#socket.readyState !== WebSocket.OPEN) {
      return;
    }
    if (event.sequence <= (this.#lastSentEvent.get(event.session_id) ?? 0)) return;
    this.#socket.send(wireText(createHcpEnvelope("harness.event", event)));
    this.#lastSentEvent.set(event.session_id, event.sequence);
  }

  #sendNack(commandId: string, error: HcpError): void {
    this.#sendNackPayload(createNackPayload(commandId, error));
  }

  #sendNackPayload(payload: HcpNackPayload): void {
    this.#send(createHcpEnvelope("hcp.command.nack", payload));
  }

  #sendAck(commandId: string, duplicate: boolean): void {
    const payload: HcpAckPayload = {
      command_id: commandId,
      accepted_at: new Date().toISOString(),
      duplicate,
    };

    this.#send(createHcpEnvelope("hcp.command.ack", payload));
  }

  #sendLocalActionRecord(record: SettledLocalActionRecord): void {
    if (record.outcome === "response") {
      this.#send(createHcpEnvelope("local.action.response", record.payload));
      return;
    }
    this.#send(createHcpEnvelope("local.action.error", record.payload));
  }

  #sendParseNack(raw: string, error: unknown): void {
    let receivedMessageId = "unknown";
    let payloadHash: string | undefined;
    try {
      const envelope = parseHcpEnvelope(JSON.parse(raw));
      receivedMessageId = envelope.id;
      payloadHash = createHash("sha256").update(stableStringify(envelope.payload)).digest("hex");
    } catch (parseError: unknown) {
      if (!(parseError instanceof Error)) {
        throw parseError;
      }
      receivedMessageId = "unknown";
    }

    const nackPayload: HcpNackPayload = createNackPayload(receivedMessageId, {
      code: "invalid_message",
      message: error instanceof Error ? error.message : "Control plane message failed validation.",
      retryable: false,
    });
    if (payloadHash !== undefined) {
      const record: SettledCommandRecord = {
        payloadHash,
        outcome: "nack",
        nackPayload,
      };
      this.#commandRecords.set(receivedMessageId, record);
      this.#stateStore.setCommandReceipt(receivedMessageId, {
        payloadHash,
        outcome: "nack",
        settledAt: new Date().toISOString(),
        nackPayload,
      });
    }
    this.#sendNackPayload(nackPayload);
  }
}

function toHcpError(error: unknown): HcpError {
  if (error instanceof HarnessSessionError) {
    return {
      code: error.code,
      message: error.message,
      retryable: false,
    };
  }

  if (error instanceof HarnessAdapterError) {
    return {
      code: error.code,
      message: error.message,
      retryable: false,
    };
  }

  if (error instanceof Error) {
    return {
      code: "runner_error",
      message: error.message,
      retryable: false,
    };
  }

  return {
    code: "runner_error",
    message: "Runner command failed.",
    retryable: false,
  };
}

function commandRecordFromReceipt(receipt: PersistedCommandReceipt): SettledCommandRecord {
  return receipt.outcome === "ack"
    ? {
        payloadHash: receipt.payloadHash,
        outcome: "ack",
        ...(receipt.snapshotPayload ? { snapshotPayload: receipt.snapshotPayload } : {}),
        ...(receipt.conversationPayload ? {conversationPayload: receipt.conversationPayload} : {}),
      }
    : {
        payloadHash: receipt.payloadHash,
        outcome: "nack",
        nackPayload: receipt.nackPayload,
      };
}

function localActionRecordFromReceipt(receipt: PersistedLocalActionReceipt): SettledLocalActionRecord {
  return receipt.outcome === "response"
    ? {
        payloadHash: receipt.payloadHash,
        requestPayload: receipt.requestPayload,
        outcome: "response",
        payload: receipt.payload,
      }
    : {
        payloadHash: receipt.payloadHash,
        requestPayload: receipt.requestPayload,
        outcome: "error",
        payload: receipt.payload,
      };
}

function createNackPayload(commandId: string, error: HcpError): HcpNackPayload {
  return {
    command_id: commandId,
    rejected_at: new Date().toISOString(),
    error,
  };
}

function commandIdFor(envelope: HcpMessage | { id: string; payload: unknown }): string {
  if (typeof envelope.payload === "object" && envelope.payload !== null && "command_id" in envelope.payload) {
    const commandId: unknown = envelope.payload.command_id;
    if (typeof commandId === "string" && commandId.length > 0) {
      return commandId;
    }
  }

  return envelope.id;
}

function hashCommandPayload(envelope: HcpMessage): string {
  return createHash("sha256").update(stableStringify(envelope.payload)).digest("hex");
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }

  if (Array.isArray(value)) {
    return `[${value.map((item: unknown): string => stableStringify(item)).join(",")}]`;
  }

  const entries: Array<[string, unknown]> = Object.entries(value).sort(([left], [right]) => left.localeCompare(right));
  return `{${entries.map(([key, entryValue]): string => `${JSON.stringify(key)}:${stableStringify(entryValue)}`).join(",")}}`;
}
