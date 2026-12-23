import type { HarnessMcpToolset, HarnessMcpContinuation, HarnessNativeInteractions, HarnessActiveTurnControls } from "./adapters/types.js";
import {
  harnessSandboxOptionsSchema,
  normalizeGitRemote,
  type HcpWorktreeCleanupRequestPayload,
  type HcpWorktreeCleanupResultPayload,
  type WorkspacePreflightCompleted,
} from "@harness-control/protocol";
import {detectWorkspaceGit, observeGitHead} from "../workspaces/git.js";
import {WorktreeIsolationError, WorktreeManager, defaultWorktreeRoot, worktreeEventMetadata, type PreparedWorktree} from "../workspaces/worktree.js";
import { harnessOutputSchemaSchema, harnessPromptContextSchema, harnessNativePolicyReadbackSchema, harnessNativeMcpCatalogReadbackSchema, nativeConversationHistorySchema, hcpConversationResultPayloadSchema, hcpHarnessEventPayloadSchema, type HcpConversationRequestPayload, type HcpConversationResultPayload } from "@harness-control/protocol";
import {harnessNativeFeedbackCapabilitiesSchema, harnessNativeFeedbackOperationSchema, harnessNativeFeedbackResultSchema} from "@harness-control/protocol";
import {hcpSessionStartPayloadSchema, harnessNativePolicyControlOperationSchema, nativePolicySelectionKey} from "@harness-control/protocol";
import {harnessNativeGoalRequestSchema, harnessNativeGoalObservationSchema, harnessNativeGoalRecordSchema, harnessNativeGoalResultSchema} from "@harness-control/protocol";
import {harnessNativeWorkObservationSchema, harnessNativeWorkRecordSchema, isNativeWorkTerminal,
  type HarnessNativeWorkRecord} from "@harness-control/protocol";
import type {NativeWorkState} from "../state/index.js";
function unresolvedNativeAdmissions(state: NativeWorkState | undefined): boolean {
  return Boolean(state?.root_executions?.some(execution => !execution.native_execution_reference
      || execution.requires_terminal_proof && !execution.phase_status)
    || state?.goals?.some(goal => goal.phase === "pending" || goal.snapshot?.status === "active"));
}
import {nativeWorkCustodySchema, nativeHistoryReplacementSpent, type NativeWorkCustody} from "../state/index.js";
import {harnessNativeConversationReplacementSchema} from "@harness-control/protocol";
import type {NativeHistoryUnusableError, OpenNativeConversation, ReplaceNativeHistory} from "./adapters/providers/native-history.js";
import {nativeWorkPage} from "./native-work-page.js";
import {awaitNativeControl} from "./native-control.js";
import { HarnessMcpReview } from "./mcp-review.js";
import {HarnessMcpDispatchQueue} from "./mcp-dispatch.js";
import {BoundedHarnessContentStore, type HarnessContentStore, type HarnessContentScope} from "./content-store.js";
import {OwnedHarnessInputFileStore, type HarnessInputFileScope} from "./input-files.js";
import {SessionSkillsStore, defaultSessionSkillsRoot} from "./session-skills.js";
export {OwnedHarnessInputFileStore, type HarnessInputFileScope} from "./input-files.js";
export {BoundedHarnessContentStore, type HarnessContentStore, type HarnessContentScope} from "./content-store.js";
import type { PersistedMcpReview } from "../state/mcp-review.js";
import type { McpInputReply } from "../mcp/input-required.js";
import { realpath, stat } from "node:fs/promises";
import {realpathSync} from "node:fs";
import { createHash, randomUUID } from "node:crypto";
import {isDeepStrictEqual} from "node:util";
import {z} from "zod";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import {PROVIDER_AUTHENTICATION_ERROR_CODES, sameProviderAuthentication, type ProviderAuthentication, type ProviderAuthenticationBinding} from "@harness-control/protocol";
import {ProviderAuthenticationAuthority} from "./provider-authentication.js";
import {ProviderAuthenticationError} from "./adapters/types.js";
import {promptWithContext, validateConfigurationInheritance, validateInstructionPlacement} from "./adapters/providers/shared.js";

import type {
  HcpHarnessEventPayload,
  HcpApprovalResponsePayload,
  HcpInputResponsePayload,
  HcpHostReplayUnavailablePayload,
  HcpSessionSnapshotPayload,
  HostResumeCursor,
  HostRetainedEventRanges,
  HcpSessionStartPayload,
  HcpTurnSendPayload,
  LocalActionRequestPayload,
  LocalCapabilityLease,
  McpServerAttachment,
  ToolServersDetachPayload,
  StreamableHttpMcpServerAttachment,
} from "@harness-control/protocol";

import type { AuditLogger } from "../audit/index.js";
import type { McpStdioProfileConfig, ProviderInstanceConfig, RunnerConfig } from "../config/index.js";
import type { ProviderDriverStatus } from "../host/provider-registry.js";
import {
  LocalCapabilityEngine,
  LocalCapabilityLeaseManager,
  LocalCapabilityPolicyError,
} from "../local-actions/index.js";
import type {
  LocalCapabilityExecutionContext,
  LocalCapabilityExecutionEvent,
} from "../local-actions/executors.js";
import { McpAttachmentClient, mcpReviewActionSchema, mcpToolCallResultSchema, type McpProofSigner, type McpToolDescriptor, type McpToolCallArguments, type McpToolCallResult, type McpReviewGrant } from "../mcp/McpAttachmentClient.js";
import { McpProxyServer } from "../mcp/McpProxyServer.js";
import { McpStdioProfileClient } from "../mcp/McpStdioProfileClient.js";
import { MemoryRunnerStateStore, defaultRunnerStatePath, type RunnerStateStore } from "../state/index.js";
import {
  HarnessAdapterError,
  HarnessAdapterRegistry,
  createDefaultHarnessAdapterRegistry,
  type HarnessAdapter,
  type HarnessAdapterEvent,
  type HarnessAdapterMcpServer,
  type HarnessAdapterSession,
} from "./adapters.js";

export type HarnessLaunchRequest = {
  sessionId: string;
  providerInstanceId: string;
  cwd: string;
};

export type HarnessDriver = {
  kind: string;
  launch(request: HarnessLaunchRequest): Promise<void>;
};

export type HarnessSession = {
  inputFileScope: HarnessInputFileScope;
  /** Runner-owned directory holding this session's installed skills, removed when the session stops. */
  sessionSkillsDirectory?: string;
  sessionId: string;
  cancelRequested: boolean;
  nativeWorkOwnerAvailable?: boolean;
  nativeWorkClosureUnconfirmed?: true;
  /** A live owner is being closed: journal its already-admitted goal phases, without reopening controls. */
  nativeWorkStopping?: true;
  nativeWorkCancellation?: AbortController;
  workspaceId: string;
  providerInstanceId: string;
  driverKind: string;
  cwd: string;
  worktree?: PreparedWorktree;
  startPayload: HcpSessionStartPayload;
  adapter: HarnessAdapter;
  adapterSession: HarnessAdapterSession;
  localCapabilityLease?: LocalCapabilityLease;
  mcpClients: HarnessMcpClient[];
  mcpServers: HarnessAdapterMcpServer[];
  mcpToolsets: HarnessMcpToolset[];
  mcpDetachState?: "pending" | "unknown";
  policyControlState?: "pending" | "unknown";
  detachedMcpNames?: Set<string>;
  mcpClientsByName?: Map<string, HarnessMcpClient>;
  nativeBindingHash?: string;
  /** The turn whose login is being proved. Whoever clears it reports how the turn ended or lets it start. */
  authenticatingTurnId?: string;
  /** The login this session is bound to ended: nothing more may reach the provider while the session stops. */
  authenticationRevoked?: true;
};

export type HarnessMcpClient = {
  readonly adapterAttachment?: HarnessAdapterMcpServer | undefined;
  connect(): Promise<void>;
  listTools?(): Promise<McpToolDescriptor[]>;
  callTool?(name: string, arguments_: McpToolCallArguments, grant?: McpReviewGrant, continuation?: McpInputReply): Promise<McpToolCallResult>;
  close(): Promise<void>;
};

export type HarnessMcpClientRequest = {
  attachment: StreamableHttpMcpServerAttachment;
  sessionId: string;
  hostId: string;
  providerInstanceId: string;
  workspaceId: string;
  driverKind: string;
  proofSigner?: McpProofSigner;
};

export type HarnessMcpClientFactory = (request: HarnessMcpClientRequest) => HarnessMcpClient;

export type HarnessMcpAttachmentResult = {
  clients: HarnessMcpClient[];
  adapterAttachments: HarnessAdapterMcpServer[];
  discoveredTools: HarnessMcpToolDiscovery[];
  toolsets: HarnessMcpToolset[];
};

export type HarnessMcpToolDiscovery = {
  attachmentName: string;
  tools: McpToolDescriptor[];
};

export type HarnessSessionManagerOptions = {
  hostId?: string;
  mcpProofSigner?: McpProofSigner;
  mcpClientFactory?: HarnessMcpClientFactory;
  auditLogger?: AuditLogger;
  replayRetentionEventsPerSession?: number;
  stateStore?: RunnerStateStore;
  adapterRegistry?: HarnessAdapterRegistry;
  contentStore?: HarnessContentStore;
  inputFileStore?: OwnedHarnessInputFileStore;
  /** Exclusive directory for session-only skill installs; cleared when the runner starts. */
  sessionSkillsRoot?: string;
  worktreeRoot?: string;
};

export type HarnessReplayResult = {
  events: HcpHarnessEventPayload[];
  unavailable: HcpHostReplayUnavailablePayload[];
};

const notAppliedErrors = new WeakSet<object>();

/**
 * Tags a refusal raised before the command had any effect, so the connection can tell the host that
 * nothing needs cleanup. The error keeps its own type and code.
 */
function notApplied(error: unknown): unknown {
  if (typeof error === "object" && error !== null) notAppliedErrors.add(error);
  return error;
}

export function isCommandNotApplied(error: unknown): boolean {
  return typeof error === "object" && error !== null && notAppliedErrors.has(error);
}

export class HarnessSessionError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HarnessSessionError";
  }
}

/** Whether a session start has acquired resources that a failure must release. */
type StartupProgress = {resourcesAcquired: boolean};

class SessionStartCleanedError extends Error {
  constructor(readonly originalError: unknown, readonly reason: "mcp_start_failed" | "adapter_start_failed") {
    super("Session startup cleanup completed.");
  }
}

const terminalTurnEvents = new Set(["turn.completed", "turn.failed", "turn.cancelled", "turn.aborted"]);
const memoryInputFiles = new WeakMap<RunnerStateStore, OwnedHarnessInputFileStore>();

/**
 * Admitted root turns by session id. Observers hear each change in count; host-level owners such as
 * keep-awake follow it without reaching into turn handling.
 */
class RunningTurns extends Map<string, string> {
  readonly #listeners = new Set<(count: number) => void>();
  subscribe(listener: (count: number) => void): () => void {
    this.#listeners.add(listener);
    listener(this.size);
    return () => {this.#listeners.delete(listener);};
  }
  override set(sessionId: string, turnId: string): this {
    const before = this.size;
    super.set(sessionId, turnId);
    if (this.size !== before) this.#notify();
    return this;
  }
  override delete(sessionId: string): boolean {
    const deleted = super.delete(sessionId);
    if (deleted) this.#notify();
    return deleted;
  }
  #notify(): void { for (const listener of this.#listeners) listener(this.size); }
}

/** The stop reason `close()` gives every session; turns it cancels report `runner_shutdown`. */
const RUNNER_SHUTDOWN_REASON = "Runner shutdown";
/** The stop reason of sessions whose bound login ended. */
const AUTHENTICATION_CHANGED_REASON = "Provider login changed";

export class HarnessSessionManager {
  #closed = false;
  #closing: Promise<void> | undefined;
  async close(): Promise<void> {
    if (this.#closing) return this.#closing;
    this.#closed = true;
    this.#authentication.close();
    for (const startup of this.#startingSessions.values()) startup.cancelled = true;
    this.#closing = this.#serializeWorkspace(async () => {
      try {
        await Promise.all([...this.#sessions.keys()].map(id => this.#stopSession(id, RUNNER_SHUTDOWN_REASON)));
      } finally {await this.#adapterRegistry.close();}
    });
    return this.#closing;
  }
  readonly #nativeInteractions = new Map<string, HarnessNativeInteractions>();
  readonly #sessionInteractions = new Map<string, HarnessNativeInteractions>();
  readonly #activeTurnControls = new Map<string, {turnId: string; controls: HarnessActiveTurnControls}>();
  readonly #liveNativeWork = new Map<string, Set<string>>();
  readonly #config: RunnerConfig;
  readonly #hostId: string;
  readonly #localCapabilities: LocalCapabilityLeaseManager;
  readonly #localCapabilityEngine: LocalCapabilityEngine;
  readonly #mcpProofSigner: McpProofSigner | undefined;
  readonly #mcpClientFactory: HarnessMcpClientFactory;
  readonly #auditLogger: AuditLogger | undefined;
  readonly #stateStore: RunnerStateStore;
  readonly #contentStore: HarnessContentStore;
  #inputFiles: OwnedHarnessInputFileStore | undefined;
  readonly #sessionSkills: SessionSkillsStore;
  readonly #adapterRegistry: HarnessAdapterRegistry;
  readonly #sessions = new Map<string, HarnessSession>();
  readonly #eventListeners = new Map<(event: HcpHarnessEventPayload) => void, ((error: unknown) => void) | undefined>();
  readonly #publicationQueue: HcpHarnessEventPayload[] = [];
  #publishing = false;
  #publicationAdmissions = 0;
  readonly #mcpReviews = new Map<string, HarnessMcpReview>();
  readonly #mcpWorkReviews = new Map<string, Map<string, HarnessMcpReview>>();
  readonly #runningTurns = new RunningTurns();
  readonly #mcpDispatch = new Map<string, HarnessMcpDispatchQueue>();
  readonly #mcpResumes = new Set<string>();
  #restoredMcpReviews = false;
  // Sessions an earlier runner process left open. Their agents ended with that process.
  readonly #inheritedOpenSessions: Set<string>;
  readonly #turnIdsBySession = new Map<string, Set<string>>();
  readonly #startingSessions = new Map<string, { cancelled: boolean; firstTurnId?: string }>();
  readonly #worktrees: WorktreeManager;
  readonly #authentication: ProviderAuthenticationAuthority;
  readonly #authenticationListeners = new Set<(providerInstanceId: string) => void>();

  constructor(config: RunnerConfig, options: string | HarnessSessionManagerOptions = {}) {
    const resolvedOptions: HarnessSessionManagerOptions = typeof options === "string" ? { hostId: options } : options;
    this.#config = config;
    this.#hostId = resolvedOptions.hostId ?? config.host_id ?? config.runner_id;
    this.#localCapabilities = new LocalCapabilityLeaseManager(config, this.#hostId);
    this.#localCapabilityEngine = new LocalCapabilityEngine(this.#localCapabilities);
    this.#mcpProofSigner = resolvedOptions.mcpProofSigner;
    this.#mcpClientFactory = resolvedOptions.mcpClientFactory ?? defaultMcpClientFactory;
    this.#auditLogger = resolvedOptions.auditLogger;
    this.#stateStore =
      resolvedOptions.stateStore ??
      new MemoryRunnerStateStore(
        resolvedOptions.replayRetentionEventsPerSession === undefined
          ? {}
          : { eventRetentionPerSession: resolvedOptions.replayRetentionEventsPerSession },
      );
    this.#inheritedOpenSessions = new Set(this.#stateStore.openSessionIds());
    this.#adapterRegistry = resolvedOptions.adapterRegistry ?? createDefaultHarnessAdapterRegistry();
    this.#authentication = new ProviderAuthenticationAuthority({config, adapters: this.#adapterRegistry, stateStore: this.#stateStore,
      configurationHash: nativeProviderHash, onChanged: id => this.#retireChangedAuthentication(id)});
    this.#contentStore = resolvedOptions.contentStore ?? new BoundedHarnessContentStore(this.#stateStore.contentDirectory);
    this.#inputFiles = resolvedOptions.inputFileStore;
    this.#worktrees = new WorktreeManager(
      resolvedOptions.worktreeRoot ?? defaultWorktreeRoot(config.state_path ?? defaultRunnerStatePath(config.runner_id)),
    );
    this.#sessionSkills = new SessionSkillsStore(resolvedOptions.sessionSkillsRoot
      ?? defaultSessionSkillsRoot(config.state_path ?? defaultRunnerStatePath(config.runner_id)));
  }

  #inputFileStore(): OwnedHarnessInputFileStore {
    if (!this.#inputFiles) {
      this.#inputFiles = memoryInputFiles.get(this.#stateStore) ?? new OwnedHarnessInputFileStore(
        this.#stateStore.contentDirectory ? join(realpathSync(dirname(this.#stateStore.contentDirectory)), `${basename(this.#stateStore.contentDirectory)}.inputs`) : undefined);
      memoryInputFiles.set(this.#stateStore, this.#inputFiles);
    }
    return this.#inputFiles;
  }

  #workspaceQueue: Promise<unknown> = Promise.resolve();

  #serializeWorkspace<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#workspaceQueue.then(operation);
    this.#workspaceQueue = result.then(() => undefined, () => undefined);
    return result;
  }

  updateWorkspaceConfiguration<T>(operation: () => Promise<T>): Promise<T> {
    return this.#serializeWorkspace(async () => {
      if (this.activeSessionCount() > 0) throw new HarnessSessionError("workspace_busy", "Stop active sessions before changing workspaces.");
      return operation();
    });
  }

  /** Provider executables change only between sessions, behind the same boundary as session starts. */
  updateProviderConfiguration<T>(operation: () => Promise<T>): Promise<T> {
    return this.#serializeWorkspace(async () => {
      if (this.activeSessionCount() > 0) throw new HarnessSessionError("provider_setup_busy", "Stop active sessions before changing coding agents.");
      return operation();
    });
  }

  /** Probes the given configured instances without republishing capabilities. */
  probeProviders(providers: ProviderInstanceConfig[]): Promise<ProviderDriverStatus[]> {
    return this.#adapterRegistry.probeProviders(providers);
  }

  async #nativeFeedbackOperation(commandId: string, request: HcpConversationRequestPayload & {operation: Extract<HcpConversationRequestPayload["operation"], {kind: "feedback"}>}): Promise<HcpConversationResultPayload> {
    const binding = this.#stateStore.nativeConversationForSession(request.session_id);
    if (!binding) throw new HarnessAdapterError("native_feedback_binding", "Feedback requires a retained native conversation binding.");
    const {key, conversation} = binding;
    await this.#assertWorkspaceAllowed(conversation.workspace_id, conversation.cwd);
    const provider = this.#requireProvider(conversation.provider_instance_id);
    if (nativeProviderHash(provider) !== conversation.provider_binding_hash)
      throw new HarnessAdapterError("native_feedback_binding", "Feedback belongs to the original provider configuration.");
    const operation = harnessNativeFeedbackOperationSchema.parse(request.operation);
    const requestHash = createHash("sha256").update(JSON.stringify({session_id: request.session_id, operation, native_thread_id: conversation.native_thread_id,
      provider_binding_hash: conversation.provider_binding_hash})).digest("hex");
    const result = (feedback: NonNullable<HcpConversationResultPayload["feedback"]>): HcpConversationResultPayload =>
      ({command_id: commandId, session_id: request.session_id, operation: "feedback", filesystem_undo: false, feedback});
    const receipt = conversation.feedback_submissions?.find(item => item.command_id === commandId);
    if (receipt) {
      if (receipt.request_hash !== requestHash) throw new HarnessAdapterError("command_conflict", "This feedback identity has different submission parameters.");
      if (receipt.phase === "completed" && receipt.result) return result(harnessNativeFeedbackResultSchema.parse(receipt.result));
      throw new HarnessAdapterError("native_feedback_unknown", "The prior feedback submission has no confirmed outcome; it will not be repeated.");
    }
    const session = this.#sessions.get(request.session_id);
    const declared = session?.adapter.executionProfiles?.find(profile => profile.id === session.startPayload.execution_profile)?.native_feedback;
    if (!session || session.cancelRequested || !declared || !session.adapter.submitNativeFeedback
      || session.adapterSession.native_thread_id !== conversation.native_thread_id || session.nativeBindingHash !== conversation.binding_hash
      || session.nativeWorkOwnerAvailable === false || session.nativeWorkClosureUnconfirmed)
      throw new HarnessAdapterError("native_feedback_owner_unavailable", "Feedback requires its declared live native conversation owner.");
    const capability = harnessNativeFeedbackCapabilitiesSchema.parse(declared);
    if (!capability.classifications.includes(operation.classification) || operation.include_diagnostics && !capability.diagnostics)
      throw new HarnessAdapterError("native_feedback_unsupported", "This native owner does not support the requested feedback classification or diagnostics.");
    if ((conversation.feedback_submissions?.length ?? 0) >= 1024)
      throw new HarnessAdapterError("native_feedback_limit", "This conversation reached its bounded native feedback receipt limit.");
    const intent = {command_id: commandId, request_hash: requestHash, source_session_id: request.session_id,
      native_thread_id: conversation.native_thread_id, classification: operation.classification,
      include_diagnostics: operation.include_diagnostics, phase: "pending" as const};
    this.#stateStore.saveNativeConversation(key, {...conversation, feedback_submissions: [...(conversation.feedback_submissions ?? []), intent]});
    if (this.#stateStore.getNativeConversation(key)?.feedback_submissions?.find(item => item.command_id === commandId)?.request_hash !== requestHash)
      throw new HarnessAdapterError("native_feedback_fence_missing", "Feedback dispatch ownership was not retained.");
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const submitted = await Promise.race([session.adapter.submitNativeFeedback({sessionId: session.sessionId,
        nativeThreadId: conversation.native_thread_id, provider, startPayload: session.startPayload, request: operation, signal: controller.signal}),
      new Promise<never>((_, reject) => {timer = setTimeout(() => {controller.abort(); reject(new Error("Feedback acknowledgement deadline expired."));}, 30_000);})]);
      const feedback = harnessNativeFeedbackResultSchema.parse({source: "native", feedback_id: submitted.feedback_id,
        classification: operation.classification, diagnostics_requested: operation.include_diagnostics});
      const current = this.#stateStore.getNativeConversation(key);
      if (!current || current.native_thread_id !== conversation.native_thread_id || current.provider_binding_hash !== conversation.provider_binding_hash)
        throw new Error("Feedback owner changed during acknowledgement.");
      this.#stateStore.saveNativeConversation(key, {...current, feedback_submissions: current.feedback_submissions!.map(item =>
        item.command_id === commandId ? {...item, phase: "completed" as const, result: feedback} : item)});
      if (this.#stateStore.getNativeConversation(key)?.feedback_submissions?.find(item => item.command_id === commandId)?.phase !== "completed")
        throw new Error("Feedback acknowledgement was not retained.");
      return result(feedback);
    } catch {throw new HarnessAdapterError("native_feedback_unknown", "Feedback dispatch has an unknown outcome; the retained command identity will not be resubmitted.");}
    finally {if (timer) clearTimeout(timer); controller.abort();}
  }

  async #nativePolicyOperation(commandId: string, request: HcpConversationRequestPayload & {operation: Extract<HcpConversationRequestPayload["operation"], {kind: "policy"}>}): Promise<HcpConversationResultPayload> {
    const operation = harnessNativePolicyControlOperationSchema.parse(request.operation);
    const retainedKey = this.#stateStore.nativeWorkState(request.session_id)?.scope.conversation_key;
    const binding = this.#stateStore.nativeConversationForSession(request.session_id)
      ?? (retainedKey ? {key: retainedKey, conversation: this.#stateStore.getNativeConversation(retainedKey)} : undefined);
    if (!binding?.conversation) throw new HarnessAdapterError("native_policy_binding", "Policy control requires its retained native conversation.");
    const {key, conversation} = binding;
    await this.#assertWorkspaceAllowed(conversation.workspace_id, conversation.cwd);
    const provider = this.#requireProvider(conversation.provider_instance_id);
    if (nativeProviderHash(provider) !== conversation.provider_binding_hash)
      throw new HarnessAdapterError("native_policy_binding", "Policy control belongs to the original provider configuration.");
    const requestHash = createHash("sha256").update(JSON.stringify({session_id: request.session_id, operation,
      native_thread_id: conversation.native_thread_id, provider_binding_hash: conversation.provider_binding_hash})).digest("hex");
    const prior = conversation.policy_controls?.find(receipt => receipt.command_id === commandId);
    if (prior) {
      if (prior.request_hash !== requestHash || prior.source_session_id !== request.session_id)
        throw new HarnessAdapterError("command_conflict", "The policy command has different control parameters or ownership.");
      if (prior.phase === "completed" && prior.result) return structuredClone(prior.result);
      throw new HarnessAdapterError("native_policy_control_unknown", "The earlier policy control has no confirmed outcome and will not be replayed.");
    }
    const session = this.#sessions.get(request.session_id);
    const profile = session?.adapter.executionProfiles?.find(value => value.id === session.startPayload.execution_profile);
    if (!session || profile?.native_policy_control !== "idle_native_owner" || !session.adapter.updateNativePolicy)
      throw new HarnessAdapterError("native_policy_control_unsupported", "Policy control requires its declared live native owner.");
    const authority = session.startPayload.policy_control_authority;
    if (!authority?.allowed_selections.some(selection => nativePolicySelectionKey(selection) === nativePolicySelectionKey(operation.selection)))
      throw new HarnessAdapterError("native_policy_authority", "The selected policy is outside this session's explicit launch authority.");
    const revision = conversation.policy_controls?.filter(receipt => receipt.source_session_id === request.session_id && receipt.phase === "completed").length ?? 0;
    if (operation.expected_revision !== revision) throw new HarnessAdapterError("native_policy_revision", "The expected configuration revision is no longer current.");
    if (session.policyControlState || conversation.policy_controls?.some(receipt => receipt.phase === "pending"))
      throw new HarnessAdapterError("native_policy_control_unknown", "Another uncertain policy control cannot be bypassed.");
    if (session.nativeWorkOwnerAvailable === false || session.nativeWorkStopping || session.nativeWorkClosureUnconfirmed
      || session.mcpDetachState || this.#runningTurns.has(request.session_id) || session.nativeBindingHash !== conversation.binding_hash
      || session.adapterSession.native_thread_id !== conversation.native_thread_id || conversation.last_session_id !== request.session_id)
      throw new HarnessAdapterError("native_policy_busy", "Policy control requires the original idle physical native owner.");
    const nextPayload: HcpSessionStartPayload = {...structuredClone(session.startPayload), ...operation.selection};
    const targetHash = nativeBindingHash(nextPayload, provider, session.mcpToolsets);
    if (targetHash === conversation.binding_hash) throw new HarnessAdapterError("native_policy_unchanged", "The selected policy already belongs to this execution binding.");
    const abort = session.nativeWorkCancellation ?? new AbortController();
    session.nativeWorkCancellation = abort;
    session.policyControlState = "pending";
    let dispatched = false, confirmed: HcpConversationResultPayload | undefined, event: HcpHarnessEventPayload | undefined;
    try {
      await session.adapter.updateNativePolicy({sessionId: request.session_id, nextPayload, signal: abort.signal,
        beginMutation: () => {
          if (this.#sessions.get(request.session_id) !== session || session.nativeWorkOwnerAvailable === false || session.nativeWorkStopping
            || this.#runningTurns.has(request.session_id) || nativeProviderHash(this.#requireProvider(session.providerInstanceId)) !== conversation.provider_binding_hash)
            throw new HarnessAdapterError("native_policy_busy", "Policy dispatch lost its original idle owner.");
          this.#stateStore.beginNativePolicyControl(key, {command_id: commandId, source_session_id: request.session_id,
            native_reference: conversation.native_thread_id, request_hash: requestHash, source_binding_hash: conversation.binding_hash,
            target_binding_hash: targetHash, source_revision: revision, selection: operation.selection, phase: "pending"});
          dispatched = true;
        },
        commit: (input, confirmation) => {
          if (!dispatched || confirmed || this.#sessions.get(request.session_id) !== session || session.nativeWorkOwnerAvailable === false
            || session.nativeWorkStopping || nativeProviderHash(this.#requireProvider(session.providerInstanceId)) !== conversation.provider_binding_hash)
            throw new HarnessAdapterError("native_policy_owner_unavailable", "Policy confirmation lost its original fenced native owner.");
          const readback = harnessNativePolicyReadbackSchema.parse(input);
          if (readback.approval_policy !== nextPayload.approval_policy || (readback.approval_reviewer ?? "user") !== nextPayload.approval_reviewer
            || readback.execution_profile !== nextPayload.execution_profile || readback.sandbox_mode !== nextPayload.sandbox_mode
            || !isDeepStrictEqual(readback.approval_options, nextPayload.approval_options) || !isDeepStrictEqual(readback.sandbox_options, nextPayload.sandbox_options))
            throw new HarnessAdapterError("native_policy_unconfirmed", "The native owner did not confirm the exact selected policy.");
          const result = hcpConversationResultPayloadSchema.parse({command_id: commandId, session_id: request.session_id, operation: "policy", filesystem_undo: false,
            policy: {source: "native", native_reference: conversation.native_thread_id, revision: revision + 1, mode: "execute", selection: operation.selection, ...confirmation}});
          event = {session_id: request.session_id, sequence: this.#stateStore.nextEventSequence(request.session_id), created_at: new Date().toISOString(),
            event_type: "session.configured", data: {execution_profile: nextPayload.execution_profile, mode: "execute", native_conversation_ready: true,
              native_reference: conversation.native_thread_id, native_policy_readback: readback, policy_revision: revision + 1}};
          this.#stateStore.completeNativePolicyControl(key, request.session_id, commandId, result, event);
          session.startPayload = nextPayload; session.nativeBindingHash = targetHash; session.adapterSession.native_policy_readback = readback;
          confirmed = result;
        }});
      if (!confirmed || !event) throw new HarnessAdapterError("native_policy_unconfirmed", "The native adapter returned without its durable confirmation.");
      delete session.policyControlState;
      this.#publishPersistedEvent(event);
      return confirmed;
    } catch (failure) {
      if (dispatched) {
        session.policyControlState = "unknown"; session.nativeWorkOwnerAvailable = false;
        throw new HarnessAdapterError("native_policy_control_unknown", "The policy control is fenced after dispatch; its native outcome will not be resubmitted.");
      }
      delete session.policyControlState; throw failure;
    } finally {if (session.nativeWorkCancellation === abort) delete session.nativeWorkCancellation;}
  }

  async #nativeGoalOperation(commandId: string, request: HcpConversationRequestPayload & {operation: Extract<HcpConversationRequestPayload["operation"], {kind: "goal"}>}): Promise<HcpConversationResultPayload> {
    const binding = this.#stateStore.nativeConversationForSession(request.session_id);
    if (!binding) throw new HarnessAdapterError("native_goal_binding", "Goal controls require the original retained conversation.");
    const {key, conversation} = binding, operation = request.operation;
    await this.#assertWorkspaceAllowed(conversation.workspace_id, conversation.cwd);
    const provider = this.#requireProvider(conversation.provider_instance_id);
    if (nativeProviderHash(provider) !== conversation.provider_binding_hash)
      throw new HarnessAdapterError("native_goal_binding", "Goal controls belong to the original provider configuration.");
    const session = this.#sessions.get(request.session_id);
    const adapter = session?.adapter ?? this.#adapterRegistry.require(provider.driver_kind);
    const profileId = session?.startPayload.execution_profile ?? this.#stateStore.nativeWorkState(request.session_id)?.scope.execution_profile;
    if (adapter.executionProfiles?.find(profile => profile.id === profileId)?.native_goals !== true || !adapter.controlNativeGoal)
      throw new HarnessAdapterError("native_goal_unsupported", "The original execution profile does not advertise native goal controls.");
    const requestHash = createHash("sha256").update(JSON.stringify({session_id: request.session_id, operation,
      native_thread_id: conversation.native_thread_id, provider_binding_hash: conversation.provider_binding_hash})).digest("hex");
    const result = (goal: import("@harness-control/protocol").HarnessNativeGoalResult): HcpConversationResultPayload =>
      ({command_id: commandId, session_id: request.session_id, operation: "goal", filesystem_undo: false, goal});
    const receipt = conversation.goal_controls?.find(value => value.command_id === commandId);
    if (receipt) {
      if (receipt.request_hash !== requestHash) throw new HarnessAdapterError("command_conflict", "The goal command has different control parameters.");
      if (receipt.phase === "completed" && receipt.result) return result(receipt.result);
      throw new HarnessAdapterError("native_goal_control_unknown", "The earlier goal mutation has no confirmed outcome and will not be replayed.");
    }
    const inspectionOnly = !session || session.nativeWorkOwnerAvailable === false;
    if (operation.action !== "read" && (inspectionOnly || session!.cancelRequested && this.#runningTurns.has(request.session_id) || session!.nativeWorkClosureUnconfirmed
      || session!.nativeBindingHash !== conversation.binding_hash || session!.adapterSession.native_thread_id !== conversation.native_thread_id))
      throw new HarnessAdapterError("native_goal_owner_unavailable", "Goal mutations require the original live conversation owner.");
    if (operation.action !== "read" && conversation.goal_controls?.some(value => value.phase === "pending"))
      throw new HarnessAdapterError("native_goal_control_unknown", "A prior goal mutation remains uncertain; another command cannot bypass its fence.");
    if (operation.action !== "read" && (conversation.goal_controls?.length ?? 0) >= 1024)
      throw new HarnessAdapterError("native_goal_control_limit", "This conversation reached its bounded goal command receipt limit.");
    let dispatched = false;
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(new HarnessAdapterError("native_goal_control_unknown", "Native goal control acknowledgement expired.")), 30_000);
    const beginMutation = () => {
      controller.signal.throwIfAborted();
      if (operation.action === "read" || dispatched || !session || this.#sessions.get(request.session_id) !== session
        || session.nativeWorkOwnerAvailable === false || session.cancelRequested && this.#runningTurns.has(request.session_id)
        || nativeProviderHash(this.#requireProvider(session.providerInstanceId, session.driverKind)) !== conversation.provider_binding_hash)
        throw new HarnessAdapterError("native_goal_owner_unavailable", "Goal mutation lost its original execution owner before dispatch.");
      const current = this.#stateStore.getNativeConversation(key);
      if (!current || current.native_thread_id !== conversation.native_thread_id || current.binding_hash !== conversation.binding_hash)
        throw new HarnessAdapterError("native_goal_binding", "The goal conversation changed before dispatch.");
      this.#stateStore.saveNativeConversation(key, {...current, goal_controls: [...(current.goal_controls ?? []), {
        command_id: commandId, request_hash: requestHash, source_session_id: request.session_id, native_thread_id: conversation.native_thread_id,
        action: operation.action, native_created_at: operation.expected_native_created_at, phase: "pending"}]});
      dispatched = true;
    };
    try {
      const goal = harnessNativeGoalResultSchema.parse(await awaitNativeControl(controller.signal, () => adapter.controlNativeGoal!({sessionId: request.session_id,
        nativeThreadId: conversation.native_thread_id, cwd: conversation.cwd, provider, operation, signal: controller.signal, inspectionOnly,
        ...(operation.action !== "read" ? {beginMutation} : {})})));
      if (goal.action !== operation.action || goal.native_reference !== conversation.native_thread_id
        || operation.action !== "read" && (goal.action === "read" || goal.target_native_created_at !== operation.expected_native_created_at))
        throw new HarnessAdapterError("native_goal_mismatch", "Native goal evidence changed its action, conversation or generation.");
      if (operation.action !== "read") {
        if (!dispatched) throw new HarnessAdapterError("native_goal_fence_missing", "Goal mutation did not establish a durable dispatch fence.");
        const current = this.#stateStore.getNativeConversation(key);
        if (!current || current.native_thread_id !== conversation.native_thread_id || current.provider_binding_hash !== conversation.provider_binding_hash)
          throw new HarnessAdapterError("native_goal_binding", "The goal conversation changed during its acknowledgement.");
        this.#stateStore.saveNativeConversation(key, {...current, goal_controls: current.goal_controls!.map(value =>
          value.command_id === commandId ? {...value, phase: "completed" as const, result: goal} : value)});
      }
      return result(goal);
    } catch (failure) {
      if (dispatched) throw new HarnessAdapterError("native_goal_control_unknown", "The goal mutation has an unknown outcome; its retained command will not be resubmitted.");
      throw failure;
    } finally {clearTimeout(deadline); controller.abort();}
  }

  async #nativeWorkOperation(commandId: string, request: HcpConversationRequestPayload & {operation: Extract<HcpConversationRequestPayload["operation"], {kind: "work"}>}): Promise<HcpConversationResultPayload> {
    let state = this.#stateStore.nativeWorkState(request.session_id);
    if (!state) throw new HarnessAdapterError("native_work_unavailable", "This session has no retained native-work contract.");
    await this.#assertWorkspaceAllowed(state.scope.workspace_id, state.scope.cwd);
    state = this.#stateStore.nativeWorkState(request.session_id);
    if (!state) throw new HarnessAdapterError("native_work_unavailable", "Native work was retired during authorization.");
    const provider = this.#requireProvider(state.scope.provider_instance_id);
    if (nativeProviderHash(provider) !== state.scope.provider_binding_hash)
      throw new HarnessAdapterError("native_work_binding", "Native work belongs to the original provider configuration.");
    const session = this.#sessions.get(request.session_id);
    const operation = request.operation;
    const result = (work: NonNullable<HcpConversationResultPayload["work"]>): HcpConversationResultPayload =>
      ({command_id: commandId, session_id: request.session_id, operation: "work", filesystem_undo: false, work});
    if (operation.action === "read") return result(nativeWorkPage(request.session_id, session?.nativeWorkClosureUnconfirmed ? {...state, closure_unconfirmed: true} : state,
      session?.nativeWorkOwnerAvailable === true, this.#liveNativeWork.get(request.session_id) ?? new Set(), operation));
    const retainedFork = operation.action === "fork" && state.forks?.some(receipt => receipt.command_id === commandId);
    const retainedReconciliation = operation.action === "reconcile" && state.reconciliations?.some(receipt => receipt.command_id === commandId);
    const work = state.items[operation.work_id] ?? ((retainedFork || retainedReconciliation) ? state.retired[operation.work_id] : undefined);
    if (!work) throw new HarnessAdapterError("native_work_not_found", "Native work is not owned by this session.");
    if (operation.action === "reconcile") {
      const requestHash = createHash("sha256").update(JSON.stringify([operation.work_id, operation.expected_revision])).digest("hex");
      const prior = state.reconciliations?.find(receipt => receipt.command_id === commandId);
      if (prior) {
        if (prior.request_hash !== requestHash) throw new HarnessAdapterError("command_conflict", "The original reconciliation has different parameters.");
        return prior.result;
      }
      if (session?.nativeWorkOwnerAvailable === true)
        throw new HarnessAdapterError("native_work_owner_active", "Reconciliation requires a lost physical owner.");
      if (work.revision !== operation.expected_revision)
        throw new HarnessAdapterError("native_work_changed", "Read the current child revision before reconciliation.");
      if (isNativeWorkTerminal(work.status))
        throw new HarnessAdapterError("native_work_terminal", "The retained child already has terminal proof.");
      const adapter = this.#adapterRegistry.require(provider.driver_kind);
      const custody = state.custody?.[work.work_id];
      const profile = adapter.executionProfiles?.find(value => value.id === state.scope.execution_profile);
      if (!custody?.native_execution_reference || !adapter.reconcileNativeWork || profile?.native_work_terminal_reconciliation !== true)
        throw new HarnessAdapterError("native_work_reconciliation_unavailable", "The child lacks a declared native terminal inspection and durable execution admission.");
      if ((state.reconciliations?.length ?? 0) >= 1024)
        throw new HarnessAdapterError("native_work_receipt_limit", "Native reconciliation receipt capacity exceeded.");
      const conversation = state.scope.conversation_key ? this.#stateStore.getNativeConversation(state.scope.conversation_key)
        : this.#stateStore.nativeConversationForSession(request.session_id)?.conversation;
      if (conversation && (conversation.binding_hash !== state.scope.execution_binding_hash
        || conversation.provider_binding_hash !== state.scope.provider_binding_hash || conversation.cwd !== state.scope.cwd
        || conversation.workspace_id !== state.scope.workspace_id || conversation.provider_instance_id !== state.scope.provider_instance_id))
        throw new HarnessAdapterError("native_work_binding", "Reconciliation belongs to the original execution configuration.");
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(new HarnessAdapterError("native_work_reconciliation_timeout", "Native terminal inspection exceeded its deadline.")), 30_000);
      try {
        const proof = await awaitNativeControl(abort.signal, () => adapter.reconcileNativeWork!({commandId, sessionId: request.session_id,
          work: structuredClone(work), custody: structuredClone(custody), provider, scope: structuredClone(state!.scope),
          ...(conversation ? {conversation: structuredClone(conversation)} : {}), signal: abort.signal}));
        abort.signal.throwIfAborted();
        const current = this.#stateStore.nativeWorkState(request.session_id)!;
        if (current.items[work.work_id]?.revision !== work.revision || !isDeepStrictEqual(current.custody?.[work.work_id], custody)
          || this.#sessions.get(request.session_id)?.nativeWorkOwnerAvailable === true)
          throw new HarnessAdapterError("native_work_changed", "Child custody or ownership changed during reconciliation.");
        const response = hcpConversationResultPayloadSchema.parse(result({action: "reconcile", work_id: work.work_id,
          revision: work.revision + 1, status: proof.status, source: "native", owner_status: "unavailable", session_closure: "unconfirmed"}));
        current.items[work.work_id] = {...work, revision: work.revision + 1, status: proof.status, supports_cancel: false};
        current.closure_unconfirmed = true;
        current.reconciliations = [...(current.reconciliations ?? []), {command_id: commandId, request_hash: requestHash, result: response}];
        this.#event(request.session_id, undefined, "native.work.updated", {work: current.items[work.work_id]}, current);
        return response;
      } finally {clearTimeout(timer); abort.abort();}
    }
    if (operation.action === "fork") {
      const requestHash = createHash("sha256").update(JSON.stringify(Object.fromEntries(Object.entries(operation).sort(([a], [b]) => a.localeCompare(b))))).digest("hex");
      const prior = state.forks?.find(receipt => receipt.command_id === commandId);
      if (prior) {
        if (prior.request_hash !== requestHash) throw new HarnessAdapterError("command_conflict", "The original child fork has different parameters.");
        if (prior.phase === "completed" && prior.result) return prior.result;
        throw new HarnessAdapterError("native_fork_unknown", "A child fork may have dispatched; it will not be repeated.");
      }
      const adapter = this.#adapterRegistry.require(provider.driver_kind);
      const custody = state.custody?.[work.work_id];
      const profile = adapter.executionProfiles?.find(value => value.id === state.scope.execution_profile);
      if (!custody || !adapter.forkNativeWork || profile?.native_work_fork !== true)
        throw new HarnessAdapterError("native_work_fork_unavailable", "This child has no declared custody-verified native fork control.");
      if (work.revision !== operation.expected_revision)
        throw new HarnessAdapterError("native_work_changed", "Read the current child revision before forking.");
      if (!isNativeWorkTerminal(work.status)) throw new HarnessAdapterError("native_work_pending", "Fork requires a terminal child transcript.");
      if (state.forks?.some(receipt => receipt.phase === "pending"))
        throw new HarnessAdapterError("native_fork_unknown", "An earlier child fork needs reconciliation before another mutation.");
      if ((state.forks?.length ?? 0) >= 1024) throw new HarnessAdapterError("native_fork_receipt_limit", "Child fork receipt capacity exceeded.");
      const sourceConversation = state.scope.conversation_key ? this.#stateStore.getNativeConversation(state.scope.conversation_key) : undefined;
      const binding = sourceConversation ? {key: state.scope.conversation_key!, conversation: sourceConversation}
        : this.#stateStore.nativeConversationForSession(request.session_id);
      if (!binding || binding.conversation.binding_hash !== state.scope.execution_binding_hash
        || binding.conversation.provider_binding_hash !== state.scope.provider_binding_hash
        || binding.conversation.workspace_id !== state.scope.workspace_id || binding.conversation.cwd !== state.scope.cwd)
        throw new HarnessAdapterError("native_work_binding", "Child fork requires the retained original conversation configuration.");
      if (binding.conversation.policy_controls?.some(receipt => receipt.phase === "pending"))
        throw new HarnessAdapterError("native_policy_control_unknown", "Native child forks cannot bypass an uncertain policy control.");
      if (operation.target_session_id === request.session_id || this.#stateStore.hasSessionEvents(operation.target_session_id)
        || this.#stateStore.nativeConversationForSession(operation.target_session_id) || this.#stateStore.getNativeConversation(operation.continuation_group_key))
        throw new HarnessAdapterError("fork_destination_exists", "Child fork requires a fresh destination session and conversation key.");
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(new HarnessAdapterError("native_fork_unknown", "Child fork exceeded its deadline.")), 30_000);
      let dispatched = false;
      try {
        const target = await awaitNativeControl(abort.signal, () => adapter.forkNativeWork!({commandId, sessionId: request.session_id, work: structuredClone(work),
          custody: structuredClone(custody), conversation: structuredClone(binding.conversation), provider, operation, signal: abort.signal,
          beginMutation: () => {
            if (dispatched) throw new HarnessAdapterError("native_fork_unknown", "Child fork dispatch can be fenced only once.");
            abort.signal.throwIfAborted();
            const current = this.#stateStore.nativeWorkState(request.session_id)!;
            if (current.items[work.work_id]?.revision !== work.revision || !isDeepStrictEqual(current.custody?.[work.work_id], custody))
              throw new HarnessAdapterError("native_work_changed", "Child custody changed before fork dispatch.");
            this.#stateStore.saveNativeWorkState(request.session_id, {...current, forks: [...(current.forks ?? []),
              {command_id: commandId, request_hash: requestHash, work_id: work.work_id, phase: "pending"}]});
            dispatched = true;
            this.#inputFileStore().fork({owner: `conversation:${binding.key}`, provider_instance_id: provider.id,
              provider_binding_hash: state!.scope.provider_binding_hash, workspace_id: state!.scope.workspace_id, cwd: state!.scope.cwd},
              `conversation:${operation.continuation_group_key}`);
          }}));
        abort.signal.throwIfAborted();
        if (!dispatched || !target.native_reference || target.native_reference === work.native_reference || target.native_reference === binding.conversation.native_thread_id)
          throw new HarnessAdapterError("native_fork_unknown", "Child fork did not confirm an independent fenced destination.");
        const current = this.#stateStore.nativeWorkState(request.session_id)!;
        if (current.items[work.work_id]?.revision !== work.revision || !isDeepStrictEqual(current.custody?.[work.work_id], custody))
          throw new HarnessAdapterError("native_fork_unknown", "Child custody changed during native fork dispatch.");
        const response = hcpConversationResultPayloadSchema.parse(result({action: "fork", work_id: work.work_id, revision: work.revision,
          source: "native", fork: {session_id: operation.target_session_id, continuation_group_key: operation.continuation_group_key,
            native_reference: target.native_reference}}));
        const {fresh: _fresh, rollback: _rollback, fork: _fork, injections: _injections, configuration_transitions: _transitions,
          feedback_submissions: _feedback, goal_controls: _goalControls, history_replacement: _replacement, ...fields} = binding.conversation;
        this.#stateStore.saveNativeConversation(operation.continuation_group_key, {...fields, native_thread_id: target.native_reference,
          last_session_id: operation.target_session_id, updated_at: new Date().toISOString()});
        this.#stateStore.saveNativeWorkState(request.session_id, {...current, forks: current.forks!.map(receipt =>
          receipt.command_id === commandId ? {...receipt, phase: "completed" as const, result: response} : receipt)});
        return response;
      } catch (failure) {
        if (dispatched) throw new HarnessAdapterError("native_fork_unknown", "Child fork has an unknown outcome; its dispatch will not be repeated.");
        throw failure;
      } finally {clearTimeout(timer); abort.abort();}
    }
    if (operation.action === "history") {
      if (work.revision !== operation.expected_revision)
        throw new HarnessAdapterError("native_work_changed", "Read the current native-work revision before reading its history.");
      if (operation.owner === "retained") {
        const adapter = this.#adapterRegistry.require(provider.driver_kind);
        const custody = state.custody?.[work.work_id];
        const profile = adapter.executionProfiles?.find(value => value.id === state.scope.execution_profile);
        if (!custody || !adapter.readRetainedNativeWorkHistory || profile?.retained_native_work_history !== true)
          throw new HarnessAdapterError("native_work_history_unavailable", "This child has no declared retained native history custody.");
        const abort = new AbortController();
        const timer = setTimeout(() => abort.abort(new HarnessAdapterError("native_work_history_timeout", "Retained history exceeded its deadline.")), 30_000);
        try {
          const conversation = state.scope.conversation_key ? this.#stateStore.getNativeConversation(state.scope.conversation_key)
            : this.#stateStore.nativeConversationForSession(request.session_id)?.conversation;
          if (conversation && (conversation.binding_hash !== state.scope.execution_binding_hash
            || conversation.provider_binding_hash !== state.scope.provider_binding_hash || conversation.cwd !== state.scope.cwd
            || conversation.workspace_id !== state.scope.workspace_id || conversation.provider_instance_id !== state.scope.provider_instance_id))
            throw new HarnessAdapterError("native_work_binding", "Retained child history belongs to its original execution configuration.");
          const history = await awaitNativeControl(abort.signal, () => adapter.readRetainedNativeWorkHistory!({commandId, sessionId: request.session_id,
            work: structuredClone(work), custody: structuredClone(custody), provider, scope: structuredClone(state.scope),
            ...(conversation ? {conversation: structuredClone(conversation)} : {}),
            page: {...(operation.cursor ? {cursor: operation.cursor} : {}), ...(operation.limit ? {limit: operation.limit} : {})},
            signal: abort.signal, publishContent: value => this.#contentStore.publish({session_id: request.session_id,
              provider_instance_id: provider.id, provider_binding_hash: state!.scope.provider_binding_hash,
              workspace_id: state!.scope.workspace_id, cwd: state!.scope.cwd}, value)}));
          abort.signal.throwIfAborted();
          const current = this.#stateStore.nativeWorkState(request.session_id);
          if (current?.items[work.work_id]?.revision !== work.revision || !isDeepStrictEqual(current.custody?.[work.work_id], custody))
            throw new HarnessAdapterError("native_work_changed", "Child custody or work changed during its history snapshot.");
          return result({action: "history", work_id: work.work_id, revision: work.revision, source: "native", owner_status: "retained",
            history: nativeConversationHistorySchema.parse(history)});
        } finally {clearTimeout(timer); abort.abort();}
      }
      const profile = session?.adapter.executionProfiles?.find(value => value.id === session.startPayload.execution_profile);
      if (!session?.nativeWorkOwnerAvailable || !session.adapter.readNativeWorkHistory || profile?.native_work_history !== "live_owner"
        || !this.#liveNativeWork.get(request.session_id)?.has(work.work_id))
        throw new HarnessAdapterError("native_work_history_unavailable", "This work has no declared live native history owner.");
      if (nativeBindingHash(session.startPayload, provider, session.mcpToolsets) !== state.scope.execution_binding_hash)
        throw new HarnessAdapterError("native_work_binding", "The execution binding no longer owns this native work.");
      const abort = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const history = await Promise.race([
          session.adapter.readNativeWorkHistory({commandId, sessionId: request.session_id, work: structuredClone(work), provider,
            startPayload: session.startPayload, page: {...(operation.cursor ? {cursor: operation.cursor} : {}),
              ...(operation.limit ? {limit: operation.limit} : {})}, signal: abort.signal,
            publishContent: value => this.#contentStore.publish({session_id: request.session_id, provider_instance_id: provider.id,
              provider_binding_hash: state!.scope.provider_binding_hash, workspace_id: state!.scope.workspace_id, cwd: state!.scope.cwd}, value)}),
          new Promise<never>((_, reject) => {timer = setTimeout(() => {
            const failure = new HarnessAdapterError("native_work_history_timeout", "Native work history exceeded its deadline.");
            abort.abort(failure); reject(failure);
          }, 30_000);}),
        ]);
        if (!session.nativeWorkOwnerAvailable || this.#sessions.get(request.session_id) !== session)
          throw new HarnessAdapterError("native_work_history_unavailable", "The native history owner was lost during the read.");
        if (this.#stateStore.nativeWorkState(request.session_id)?.items[work.work_id]?.revision !== work.revision)
          throw new HarnessAdapterError("native_work_changed", "Native work changed during its history snapshot; read it again.");
        return result({action: "history", work_id: work.work_id, revision: work.revision, source: "native", owner_status: "active", history: nativeConversationHistorySchema.parse(history)});
      } finally {if (timer) clearTimeout(timer); abort.abort();}
    }
    const requestHash = createHash("sha256").update(JSON.stringify(Object.fromEntries(Object.entries(operation).sort(([a], [b]) => a.localeCompare(b))))).digest("hex");
    const priorCommand = [...Object.values(state.items), ...Object.values(state.retired)].find(item => item.control?.command_id === commandId);
    if (priorCommand && (priorCommand.work_id !== work.work_id || priorCommand.control?.request_hash !== requestHash))
      throw new HarnessAdapterError("native_work_control_conflict", "This native-work command has different parameters.");
    if (operation.action === "cancel" && work.control?.command_id === commandId) {
      if (work.control.phase === "accepted") return result({action: "cancel", work_id: work.work_id, accepted: true});
      if (isNativeWorkTerminal(work.status)) return result({action: "cancel", work_id: work.work_id, accepted: true, already_terminal: true});
      throw new HarnessAdapterError("native_work_cancel_unknown", "The earlier native cancellation has no confirmed outcome and will not be repeated.");
    }
    if (work.revision !== operation.expected_revision)
      throw new HarnessAdapterError("native_work_changed", "Read the current native-work revision before controlling it.");
    if (operation.action === "retire") {
      if (!isNativeWorkTerminal(work.status)) throw new HarnessAdapterError("native_work_pending", "Only completed native work may be retired.");
      const next = this.#stateStore.nativeWorkState(request.session_id)!; delete next.items[work.work_id]; next.retired[work.work_id] = work;
      this.#event(request.session_id, undefined, "native.work.retired", {work_id: work.work_id, revision: work.revision + 1}, next);
      this.#liveNativeWork.get(request.session_id)?.delete(work.work_id);
      return result({action: "retire", work_id: work.work_id, retired: true});
    }
    if (isNativeWorkTerminal(work.status)) return result({action: "cancel", work_id: work.work_id, accepted: true, already_terminal: true});
    if (work.control?.phase === "pending") throw new HarnessAdapterError("native_work_cancel_unknown", "An earlier native cancellation requires reconciliation.");
    if (!session?.nativeWorkOwnerAvailable || !session.adapter.cancelNativeWork || !work.supports_cancel || !this.#liveNativeWork.get(request.session_id)?.has(work.work_id))
      throw new HarnessAdapterError("native_work_cancel_unsupported", "This work has no live native cancellation owner.");
    if (nativeBindingHash(session.startPayload, provider, session.mcpToolsets) !== state.scope.execution_binding_hash)
      throw new HarnessAdapterError("native_work_binding", "The execution binding no longer owns this native work.");
    const fenced = this.#stateStore.nativeWorkState(request.session_id)!;
    fenced.items[work.work_id] = {...work, revision: work.revision + 1,
      control: {command_id: commandId, request_hash: requestHash, action: "cancel", phase: "pending"}};
    this.#event(request.session_id, undefined, "native.work.updated", {work: fenced.items[work.work_id]}, fenced);
    // Publication can synchronously deliver terminal proof before native dispatch.
    if (isNativeWorkTerminal(this.#stateStore.nativeWorkState(request.session_id)!.items[work.work_id]!.status))
      return result({action: "cancel", work_id: work.work_id, accepted: true, already_terminal: true});
    if (!session.nativeWorkOwnerAvailable)
      throw new HarnessAdapterError("native_work_cancel_unknown", "Native ownership was lost before cancellation dispatch; reconcile retained observations.");
    const abort = new AbortController();
    session.nativeWorkCancellation = abort;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let aborted!: () => void;
    try {
      await Promise.race([
        session.adapter.cancelNativeWork({commandId, sessionId: request.session_id, work: structuredClone(work), provider, startPayload: session.startPayload, signal: abort.signal}),
        new Promise<never>((_, reject) => {timer = setTimeout(() => {abort.abort(); reject(new Error("Native cancellation timed out."));}, 30_000);}),
        new Promise<never>((_, reject) => {
          aborted = () => reject(new Error("Native cancellation owner was lost."));
          abort.signal.addEventListener("abort", aborted, {once: true});
          if (abort.signal.aborted) aborted();
        }),
      ]);
    } catch {throw new HarnessAdapterError("native_work_cancel_unknown", "Native cancellation has an unknown outcome; reconcile observations before trying again.");}
    finally {
      if (timer) clearTimeout(timer);
      if (aborted) abort.signal.removeEventListener("abort", aborted);
      if (session.nativeWorkCancellation === abort) delete session.nativeWorkCancellation;
    }
    const accepted = this.#stateStore.nativeWorkState(request.session_id)!;
    const current = accepted.items[work.work_id]!;
    accepted.items[work.work_id] = {...current, revision: current.revision + 1, control: {...current.control!, phase: "accepted"}};
    this.#event(request.session_id, undefined, "native.work.updated", {work: accepted.items[work.work_id]}, accepted);
    return result({action: "cancel", work_id: work.work_id, accepted: true});
  }

  /** Warm sessions alone are idle; uncertain native work and reviews retain transport. */
  hasActiveWork(): boolean {
    if (this.#startingSessions.size || this.#runningTurns.size || this.#mcpResumes.size || this.#publicationAdmissions || this.#publishing || this.#publicationQueue.length || this.#stateStore.pendingMcpReviews().length) return true;
    for (const [id, session] of this.#sessions) {
      const state = this.#stateStore.nativeWorkState(id);
      if (session.nativeWorkClosureUnconfirmed || unresolvedNativeAdmissions(state) || Object.values(state?.items ?? {}).some(work => !isNativeWorkTerminal(work.status))) return true;
    }
    return false;
  }

  #isSessionIdle(sessionId: string, session: HarnessSession): boolean {
    if (this.#startingSessions.has(sessionId)) return false;
    if ([...this.#runningTurns.keys()].some(key => key.startsWith(`${sessionId}:`))) return false;
    if ([...this.#mcpResumes.keys()].some(key => key.startsWith(`${sessionId}:`))) return false;
    if (this.#stateStore.pendingMcpReviews().some(review => review.start.session_id === sessionId)) return false;
    const state = this.#stateStore.nativeWorkState(sessionId);
    if (session.nativeWorkClosureUnconfirmed || unresolvedNativeAdmissions(state) || Object.values(state?.items ?? {}).some(work => !isNativeWorkTerminal(work.status))) return false;
    return true;
  }

  /** Cleanly stops idle warm sessions matching `filter` (or all idle sessions) and returns their `session.exited` events. */
  async evictIdleSessions(reason: string, filter?: (session: HarnessSession) => boolean): Promise<HcpHarnessEventPayload[]> {
    const targets = [...this.#sessions.entries()]
      .filter(([id, session]) => (!filter || filter(session)) && this.#isSessionIdle(id, session))
      .map(([id]) => id);
    const events: HcpHarnessEventPayload[] = [];
    for (const sessionId of targets) {
      try {
        events.push(...await this.stopSession(sessionId, reason));
      } catch {
        // Ignore sessions that already closed concurrently.
      }
    }
    return events;
  }

  /**
   * Direct host-level worktree cleanup: auto-evicts idle sessions holding the target worktree,
   * refuses with `busy` if any active turn or pending interaction holds it, and deletes the worktree on disk.
   */
  async cleanupWorktree(
    commandId: string,
    request: HcpWorktreeCleanupRequestPayload,
  ): Promise<{ result: HcpWorktreeCleanupResultPayload; events: HcpHarnessEventPayload[] }> {
    const workspace = this.#config.workspaces.find(entry => entry.id === request.workspace_id);
    if (!workspace) {
      return {
        events: [],
        result: {
          command_id: commandId,
          workspace_id: request.workspace_id,
          worktree_key: request.worktree_key,
          outcome: "failed",
          error_code: "workspace_not_found",
          message: `Workspace '${request.workspace_id}' is not configured on this runner.`,
        },
      };
    }

    const matching = [...this.#sessions.entries()].filter(
      ([, session]) =>
        session.worktree?.workspaceId === request.workspace_id &&
        session.worktree?.worktreeKey === request.worktree_key,
    );
    if (matching.some(([id, session]) => !this.#isSessionIdle(id, session))) {
      return {
        events: [],
        result: {
          command_id: commandId,
          workspace_id: request.workspace_id,
          worktree_key: request.worktree_key,
          outcome: "busy",
          error_code: "worktree_busy",
          message: "Worktree is currently held by an active session.",
        },
      };
    }

    const events = await this.evictIdleSessions(
      "Worktree cleanup requested",
      session =>
        session.worktree?.workspaceId === request.workspace_id &&
        session.worktree?.worktreeKey === request.worktree_key,
    );

    const worktreePath = this.#worktrees.worktreePathFor(request.workspace_id, request.worktree_key);
    let exists = true;
    try {
      await stat(worktreePath);
    } catch {
      exists = false;
    }
    if (!exists) {
      return {
        events,
        result: {
          command_id: commandId,
          workspace_id: request.workspace_id,
          worktree_key: request.worktree_key,
          outcome: "already_absent",
        },
      };
    }

    try {
      await this.#worktrees.removeWorktree({ sourceWorkspacePath: workspace.path, worktreePath });
      return {
        events,
        result: {
          command_id: commandId,
          workspace_id: request.workspace_id,
          worktree_key: request.worktree_key,
          outcome: "deleted",
        },
      };
    } catch (error: unknown) {
      return {
        events,
        result: {
          command_id: commandId,
          workspace_id: request.workspace_id,
          worktree_key: request.worktree_key,
          outcome: "failed",
          error_code: "workspace_isolation_failed",
          message: error instanceof Error ? error.message : String(error),
        },
      };
    }
  }

  activeSessionCount(): number {
    return this.#sessions.size;
  }

  /** Calls `listener` now and whenever the number of running root turns changes. */
  subscribeActiveTurns(listener: (count: number) => void): () => void {
    return this.#runningTurns.subscribe(listener);
  }

  /** Observes newly committed events in sequence order. Replay and durable consumption remain explicit. */
  subscribeEvents(listener: (event: HcpHarnessEventPayload) => void, onError?: (error: unknown) => void): () => void {
    this.#eventListeners.set(listener, onError);
    return () => {this.#eventListeners.delete(listener);};
  }

  providerDriverStatuses(): Promise<ProviderDriverStatus[]> {
    return this.#adapterRegistry.probeProviders(this.#config.provider_instances);
  }

  /** Fresh observations of every configured instance, by instance ID. */
  async observeProviderAuthentications(): Promise<void> {
    await Promise.all(this.#config.provider_instances.map(provider => this.#authentication.observe(provider.id)));
  }

  /** The last observation of an instance, for display. Work is admitted only from fresh evidence. */
  latestProviderAuthentication(providerInstanceId: string): ProviderAuthentication | undefined {
    return this.#authentication.latest(providerInstanceId);
  }

  /** Calls `listener` when an instance's login generation ends. */
  subscribeAuthenticationChanges(listener: (providerInstanceId: string) => void): () => void {
    this.#authenticationListeners.add(listener);
    return () => {this.#authenticationListeners.delete(listener);};
  }

  /** Fences every session of the ended login at once, then stops them. Sessions of other logins continue. */
  #retireChangedAuthentication(providerInstanceId: string): void {
    for (const [sessionId, session] of this.#sessions) {
      const binding = session.startPayload.required_authentication;
      if (binding?.provider_instance_id !== providerInstanceId || session.authenticationRevoked) continue;
      session.authenticationRevoked = true;
      this.#mcpReviews.get(sessionId)?.interrupt();
      // Cancel at once: stopping waits for the workspace queue, which another session's start may be holding.
      const turnId = this.#runningTurns.get(sessionId);
      const cancelled = turnId && turnId !== session.authenticatingTurnId ? this.cancelTurn(sessionId, turnId) : Promise.resolve([]);
      cancelled.then(() => this.stopSession(sessionId, AUTHENTICATION_CHANGED_REASON)).catch((error: unknown) => {
        // A failed stop keeps the session and its fence: the outcome of its work is still unknown.
        if (this.#sessions.get(sessionId) === session) this.#event(sessionId, undefined, "runtime.error", {
          message: `The login changed, but the session did not confirm that it stopped: ${error instanceof Error ? error.message : "unknown failure"}`});
      });
    }
    for (const listener of this.#authenticationListeners) listener(providerInstanceId);
  }

  #assertAuthenticationNotRevoked(session: HarnessSession | undefined): void {
    if (session?.authenticationRevoked)
      throw new ProviderAuthenticationError("binding_changed", "The login this session is bound to changed. Start a new session with the current login.");
  }

  /** The login a session or its retained history is bound to; undefined for unprotected use. */
  #boundAuthentication(sessionId: string): ProviderAuthenticationBinding | undefined {
    const session = this.#sessions.get(sessionId);
    if (session) return session.startPayload.required_authentication;
    return this.#stateStore.nativeConversationForSession(sessionId)?.conversation.provider_authentication
      ?? this.#stateStore.nativeWorkState(sessionId)?.scope.provider_authentication;
  }

  async #requireStartAuthentication(payload: HcpSessionStartPayload): Promise<void> {
    const binding = payload.required_authentication;
    if (this.#config.restricted_export && binding?.method !== "api_key")
      throw new ProviderAuthenticationError("unverified", "This export requires a verified API key.");
    if (!binding) return;
    this.#requireProvider(payload.provider_instance_id, payload.driver_kind);
    if (binding.provider_instance_id !== payload.provider_instance_id)
      throw new ProviderAuthenticationError("binding_changed", "The required login belongs to another provider instance.");
    await this.#authentication.require(binding);
  }

  localCapabilityEngine(): LocalCapabilityEngine {
    return this.#localCapabilityEngine;
  }

  stateStore(): RunnerStateStore {
    return this.#stateStore;
  }

  retainedEventRanges(): HostRetainedEventRanges | undefined {
    return this.#stateStore.retainedEventRanges();
  }

  commitEvents(cursor: HostResumeCursor, source: "committed" | "resume"): void {
    this.#stateStore.commitEvents(cursor, source);
  }

  replayEventsAfter(cursor: HostResumeCursor): HarnessReplayResult {
    const events: HcpHarnessEventPayload[] = [];
    const unavailable: HcpHostReplayUnavailablePayload[] = [];
    const retainedRanges: HostRetainedEventRanges = this.#stateStore.retainedEventRanges() ?? { sessions: [] };
    for (const sessionCursor of cursor.sessions) {
      const replayed: HcpHarnessEventPayload[] | undefined = this.#stateStore.replayEventsAfter(
        sessionCursor.session_id,
        sessionCursor.last_event_sequence,
      );
      if (!replayed) {
        const retainedRange = retainedRanges.sessions.find(
          (range): boolean => range.session_id === sessionCursor.session_id,
        );
        unavailable.push({
          session_id: sessionCursor.session_id,
          requested_after_sequence: sessionCursor.last_event_sequence,
          reason: retainedRange ? "cursor_outside_retention" : "no_retained_events",
          ...(retainedRange
            ? {
                retained_range: {
                  first_event_sequence: retainedRange.first_event_sequence,
                  last_event_sequence: retainedRange.last_event_sequence,
                },
              }
            : {}),
        });
        continue;
      }
      events.push(...replayed);
    }
    return { events, unavailable };
  }

  sessionSnapshot(commandId: string, sessionId: string): HcpSessionSnapshotPayload {
    this.#retireInheritedSession(sessionId);
    const snapshot: HcpSessionSnapshotPayload | undefined = this.#stateStore.sessionSnapshot(commandId, sessionId);
    if (!snapshot) {
      throw new HarnessSessionError(
        "session_snapshot_unavailable",
        `Session '${sessionId}' has no retained events from which to build a snapshot.`,
      );
    }
    return snapshot;
  }

  conversationOperation(commandId: string, request: HcpConversationRequestPayload): Promise<HcpConversationResultPayload> {
    return this.#serializeWorkspace<HcpConversationResultPayload>(async () => {
      if (reachesProvider(request.operation)) {
        const binding = this.#boundAuthentication(request.session_id);
        if (binding) await this.#authentication.require(binding);
        this.#assertAuthenticationNotRevoked(this.#sessions.get(request.session_id));
      }
      if (request.operation.kind === "policy") return this.#nativePolicyOperation(commandId, request as HcpConversationRequestPayload & {operation: Extract<HcpConversationRequestPayload["operation"], {kind: "policy"}>});
      if (request.operation.kind === "input_file") {
        const session = this.#sessions.get(request.session_id);
        if (!session) throw new HarnessAdapterError("input_file_owner_unavailable", "Input uploads require an active authorized HCP session.");
        await this.#assertWorkspaceAllowed(session.workspaceId, session.cwd);
        if (nativeProviderHash(this.#requireProvider(session.providerInstanceId, session.driverKind)) !== session.inputFileScope.provider_binding_hash)
          throw new HarnessAdapterError("input_file_binding_changed", "The original input-file provider identity changed.");
        return {command_id: commandId, session_id: request.session_id, operation: "input_file", filesystem_undo: false,
          input_file: this.#inputFileStore().operation(session.inputFileScope, commandId, request.operation)};
      }
      if (request.operation.kind === "feedback") return this.#nativeFeedbackOperation(commandId, request as HcpConversationRequestPayload & {operation: Extract<HcpConversationRequestPayload["operation"], {kind: "feedback"}>});
      if (request.operation.kind === "goal") return this.#nativeGoalOperation(commandId, request as HcpConversationRequestPayload & {operation: Extract<HcpConversationRequestPayload["operation"], {kind: "goal"}>});
      if (request.operation.kind === "work") return this.#nativeWorkOperation(commandId, request as HcpConversationRequestPayload & {operation: Extract<HcpConversationRequestPayload["operation"], {kind: "work"}>});
      if (request.operation.kind === "content") {
        const scope = this.#contentStore.scope(request.session_id, request.operation.content_id);
        await this.#assertWorkspaceAllowed(scope.workspace_id, scope.cwd);
        if (nativeProviderHash(this.#requireProvider(scope.provider_instance_id)) !== scope.provider_binding_hash)
          throw new HarnessAdapterError("content_binding_changed", "Retained output belongs to the original provider identity.");
        return {command_id: commandId, session_id: request.session_id, operation: "content", filesystem_undo: false,
          content: this.#contentStore.read(request.session_id, request.operation.content_id, request.operation.offset, request.operation.limit)};
      }
      if (request.operation.kind === "steer") {
        const session = this.#sessions.get(request.session_id);
        const active = this.#activeTurnControls.get(request.session_id);
        if (!session || !active || active.turnId !== request.operation.turn_id || session.cancelRequested)
          throw new HarnessAdapterError("active_turn_unavailable", "Steering requires the exact active turn with a live native control.");
        await this.#assertWorkspaceAllowed(session.workspaceId, session.cwd);
        this.#requireProvider(session.providerInstanceId, session.driverKind);
        await active.controls.steer(request.operation.input);
        return {command_id: commandId, session_id: request.session_id, operation: "steer", turn_id: request.operation.turn_id, filesystem_undo: false};
      }
      const binding = this.#stateStore.nativeConversationForSession(request.session_id);
      const liveOwner = binding ? [...this.#sessions.values()].find(session => session.startPayload.continuation_group_key === binding.key) : undefined;
      if (!binding) throw new HarnessAdapterError("native_conversation_unavailable", "No durable native conversation binding exists for this session.");
      const {key, conversation} = binding;
      if (request.operation.kind !== "read" && conversation.policy_controls?.some(receipt => receipt.phase === "pending"))
        throw new HarnessAdapterError("native_policy_control_unknown", "Native conversation mutations cannot bypass an uncertain policy control.");
      if (request.operation.kind !== "read" && conversation.goal_controls?.some(receipt => receipt.phase === "pending"))
        throw new HarnessAdapterError("native_goal_control_unknown", "Conversation mutations cannot bypass an uncertain native goal control.");
      await this.#assertWorkspaceAllowed(conversation.workspace_id, conversation.cwd);
      const provider = this.#requireProvider(conversation.provider_instance_id);
      if (nativeProviderHash(provider) !== conversation.provider_binding_hash)
        throw new HarnessAdapterError("native_continuation_binding", "The native provider identity changed; retained history belongs to the original provider.");
      const injectionHash = request.operation.kind === "inject" ? createHash("sha256").update(JSON.stringify({session_id: request.session_id, kind: "inject",
        expected_history_hash: request.operation.expected_history_hash,
        messages: request.operation.messages.map(({role, content}) => ({role, content}))})).digest("hex") : undefined;
      const injectionReceipt = conversation.injections?.find(receipt => receipt.command_id === commandId);
      if (request.operation.kind === "inject" && injectionReceipt) {
        if (injectionReceipt.request_hash !== injectionHash) throw new HarnessAdapterError("command_conflict", "The original injection has different parameters.");
        if (injectionReceipt.phase === "completed" && injectionReceipt.result) return injectionReceipt.result;
      }
      if (liveOwner && (request.operation.kind !== "read" || !liveOwner.adapter.liveHistoryRead))
        throw new HarnessAdapterError("native_conversation_unavailable", "Live history requires explicit read support; conversation changes require an idle retained owner.");
      if (request.operation.kind !== "read" && Object.values(conversation.injections ?? {}).some(receipt => receipt.phase === "pending"))
        throw new HarnessAdapterError("native_injection_unknown", "An earlier context injection may have dispatched; automatic repetition or another mutation is forbidden.");
      if (request.operation.kind !== "read" && conversation.configuration_transitions?.some(receipt => receipt.phase === "pending"))
        throw new HarnessAdapterError("native_configuration_unknown", "A configuration transition requires reconciliation before another mutation or retirement.");
      if (request.operation.kind !== "read" && conversation.fork?.phase === "pending")
        throw new HarnessAdapterError("native_fork_unknown", "A prior native fork may have dispatched; automatic repetition, mutation and retirement require reconciliation.");
      if (request.operation.kind !== "read" && conversation.rollback?.phase === "pending" &&
          !(request.operation.kind === "rollback" && conversation.rollback.command_id === commandId))
        throw new HarnessAdapterError("native_rollback_unknown", "A prior rollback needs reconciliation before another mutation or retirement.");
      const retainedWork = this.#stateStore.nativeWorkState(conversation.last_session_id);
      if (request.operation.kind !== "read" && (retainedWork?.closure_unconfirmed || unresolvedNativeAdmissions(retainedWork)
        || Object.values(retainedWork?.items ?? {}).some(work => !isNativeWorkTerminal(work.status))))
        throw new HarnessAdapterError("native_work_shutdown_unknown", "Native work closure is unconfirmed; retained conversation mutations require authoritative reconciliation.");
      if (request.operation.kind === "retire") {
        this.#stateStore.retireNativeConversation(key);
        this.#inputFileStore().retire({owner: `conversation:${key}`, provider_instance_id: conversation.provider_instance_id,
          provider_binding_hash: conversation.provider_binding_hash, workspace_id: conversation.workspace_id, cwd: conversation.cwd});
        return {command_id: commandId, session_id: request.session_id, operation: "retire", filesystem_undo: false};
      }
      const adapter = this.#adapterRegistry.require(provider.driver_kind);
      if (!adapter.conversationOperation || !adapter.conversationOperations?.includes(request.operation.kind))
        throw new HarnessAdapterError("conversation_operation_unsupported", `Provider '${provider.driver_kind}' does not support '${request.operation.kind}'.`);
      if (request.operation.kind === "inject" && (conversation.injections?.length ?? 0) >= 1024)
        throw new HarnessAdapterError("native_injection_receipt_limit", "Context injection receipts reached their bounded retention limit; begin an independent conversation.");
      if (request.operation.kind === "fork") {
        const prior = conversation.fork;
        if (prior?.command_id === commandId && prior.phase === "completed" && prior.result) {
          if (prior.request_hash !== createHash("sha256").update(JSON.stringify(Object.fromEntries(Object.entries(request.operation).sort(([a], [b]) => a.localeCompare(b))))).digest("hex"))
            throw new HarnessAdapterError("command_conflict", "The original fork has different parameters.");
          return prior.result;
        }
        if (prior?.phase === "pending")
          throw new HarnessAdapterError("native_fork_unknown", "A prior native fork may have dispatched; automatic repetition is forbidden.");
        if (request.operation.target_session_id === request.session_id || this.#stateStore.hasSessionEvents(request.operation.target_session_id) ||
            this.#stateStore.nativeConversationForSession(request.operation.target_session_id) ||
            this.#stateStore.getNativeConversation(request.operation.continuation_group_key))
          throw new HarnessAdapterError("fork_destination_exists", "Fork requires a fresh session identity and conversation key.");
      }
      let forkStarted = false;
      let injectionStarted = false;
      const result = hcpConversationResultPayloadSchema.parse(await adapter.conversationOperation({
        commandId, request, conversation: structuredClone(conversation), provider,
        publishContent: value => this.#contentStore.publish({session_id: request.session_id, provider_instance_id: provider.id,
          provider_binding_hash: nativeProviderHash(provider), workspace_id: conversation.workspace_id, cwd: conversation.cwd}, value),
        ...(request.operation.kind === "fork" ? {beginMutation: () => {
          if (request.operation.kind !== "fork" || forkStarted)
            throw new HarnessAdapterError("native_fork_unknown", "Native fork dispatch can be fenced only once.");
          forkStarted = true;
          this.#stateStore.saveNativeConversation(key, {...conversation, fork: {command_id: commandId,
            request_hash: createHash("sha256").update(JSON.stringify(Object.fromEntries(Object.entries(request.operation).sort(([a], [b]) => a.localeCompare(b))))).digest("hex"),
            target_key: request.operation.continuation_group_key, target_session_id: request.operation.target_session_id, phase: "pending"}});
          this.#inputFileStore().fork({owner: `conversation:${key}`, provider_instance_id: conversation.provider_instance_id,
            provider_binding_hash: conversation.provider_binding_hash, workspace_id: conversation.workspace_id, cwd: conversation.cwd},
            `conversation:${request.operation.continuation_group_key}`);
        }} : request.operation.kind === "inject" ? {beginMutation: () => {
          if (injectionStarted) throw new HarnessAdapterError("native_injection_unknown", "Context injection dispatch can be fenced only once.");
          injectionStarted = true;
          this.#stateStore.saveNativeConversation(key, {...conversation, injections: [...(conversation.injections ?? []),
            {command_id: commandId, request_hash: injectionHash!, phase: "pending"}]});
          const persisted = this.#stateStore.getNativeConversation(key)?.injections?.find(receipt => receipt.command_id === commandId);
          if (persisted?.phase !== "pending" || persisted.request_hash !== injectionHash)
            throw new HarnessAdapterError("native_mutation_fence_missing", "The context injection dispatch fence was not retained; native dispatch is forbidden.");
        }} : {}),
        save: updated => {
          if (request.operation.kind === "fork" || request.operation.kind === "inject") throw new HarnessAdapterError("native_history_binding", "Mutation dispatch state is owned by the runner's fence.");
          // Native mutation evidence cannot change the authorized conversation's identity or scope.
          const {rollback: _priorRollback, updated_at: _priorTime, ...original} = conversation;
          const {rollback: _nextRollback, updated_at: _nextTime, ...next} = updated;
          if (!isDeepStrictEqual(original, next))
            throw new HarnessAdapterError("native_history_binding", "An adapter cannot replace the retained conversation binding.");
          this.#stateStore.saveNativeConversation(key, updated);
        },
      }));
      if (result.command_id !== commandId || result.session_id !== request.session_id || result.operation !== request.operation.kind)
        throw new HarnessAdapterError("native_history_binding", "Conversation result targets another command, session, or operation.");
      if (request.operation.kind === "inject") {
        if (!injectionStarted || !result.injection || result.injection.outcome === "applied" && result.injection.message_count !== request.operation.messages.length)
          throw new HarnessAdapterError("native_injection_unknown", "Context injection did not confirm its fenced request.");
        this.#stateStore.saveNativeConversation(key, {...conversation, injections: [...(conversation.injections ?? []),
          {command_id: commandId, request_hash: injectionHash!, phase: "completed", result}]});
      }
      if (adapter.portableHistory && result.history?.turns.some(turn => turn.portable_fidelity === undefined || turn.portable_items === undefined && turn.portable_items_ref === undefined))
        throw new HarnessAdapterError("portable_history_missing", "This adapter did not supply its declared portable history contract.");
      if (request.operation.kind === "rollback" && result.native_reference) {
        const saved = this.#stateStore.getNativeConversation(key)!;
        if (saved.rollback?.command_id !== commandId || saved.rollback.phase !== "completed" ||
            saved.rollback.replacement_native_thread_id !== result.native_reference || saved.rollback.target_hash !== result.history?.history_hash ||
            saved.rollback.native_fresh !== result.native_fresh)
          throw new HarnessAdapterError("native_rollback_unknown", "A replacement conversation requires matching durable rollback evidence.");
        const {fresh: _priorFresh, ...original} = saved;
        this.#stateStore.saveNativeConversation(key, {...original, native_thread_id: result.native_reference,
          ...(result.native_fresh ? {fresh: true} : {}), updated_at: new Date().toISOString()});
      }
      if (request.operation.kind === "fork") {
        const target = result.fork;
        if (!forkStarted || !target || target.session_id !== request.operation.target_session_id || target.continuation_group_key !== request.operation.continuation_group_key ||
            target.native_reference === conversation.native_thread_id)
          throw new HarnessAdapterError("native_history_binding", "Native fork did not confirm an independent destination.");
        const {rollback: _rollback, fork: _fork, injections: _injections, configuration_transitions: _transitions, history_replacement: _replacement,
          feedback_submissions: _feedback, goal_controls: _goalControls, ...bindingFields} = conversation;
        this.#stateStore.saveNativeConversation(target.continuation_group_key, {...bindingFields, ...(result.native_fresh ? {fresh: true} : {}), native_thread_id: target.native_reference,
          last_session_id: target.session_id, updated_at: new Date().toISOString()});
        this.#stateStore.saveNativeConversation(key, {...conversation, fork: {command_id: commandId, target_key: target.continuation_group_key,
          request_hash: createHash("sha256").update(JSON.stringify(Object.fromEntries(Object.entries(request.operation).sort(([a], [b]) => a.localeCompare(b))))).digest("hex"),
          target_session_id: target.session_id, phase: "completed", result}});
      }
      return result;
    }).then(result => {
      if (result.operation !== "fork" && result.operation !== "rollback" && !(result.operation === "work" && result.work?.action === "fork")) return result;
      const owner = this.#stateStore.nativeConversationForSession(request.session_id);
      if (!owner) return result;
      const adapter = this.#adapterRegistry.require(this.#requireProvider(owner.conversation.provider_instance_id).driver_kind);
      const project = adapter.publicNativeReference?.bind(adapter);
      if (!project) return result;
      if (result.work?.action === "fork") return {...result, work: {...result.work,
        fork: {...result.work.fork, native_reference: project(result.work.fork.native_reference)}}};
      return {...result, ...(result.native_reference ? {native_reference: project(result.native_reference)} : {}),
        ...(result.fork ? {fork: {...result.fork, native_reference: project(result.fork.native_reference)}} : {})};
    });
  }

  async resolveLocalActionContext(payload: LocalActionRequestPayload): Promise<LocalCapabilityExecutionContext> {
    const session: HarnessSession | undefined = this.#sessions.get(payload.attribution.session_id);
    if (!session) {
      throw new LocalCapabilityPolicyError(
        "local_capability_lease_missing",
        `Session '${payload.attribution.session_id}' does not have an active local capability lease.`,
      );
    }

    this.#assertAuthenticationNotRevoked(session);
    if (session.workspaceId !== payload.attribution.workspace_id) {
      throw new LocalCapabilityPolicyError(
        "local_capability_workspace_mismatch",
        `Local action workspace '${payload.attribution.workspace_id}' does not match active session workspace '${session.workspaceId}'.`,
      );
    }
    if (session.providerInstanceId !== payload.attribution.provider_instance_id) {
      throw new LocalCapabilityPolicyError(
        "local_capability_provider_mismatch",
        `Local action provider '${payload.attribution.provider_instance_id}' does not match active session provider '${session.providerInstanceId}'.`,
      );
    }

    const lease: LocalCapabilityLease | undefined = session.localCapabilityLease;
    if (!lease) {
      throw new LocalCapabilityPolicyError(
        "local_capability_lease_missing",
        `Session '${session.sessionId}' was not started with a local capability lease.`,
      );
    }
    assertRequestLeaseMatchesActiveLease(payload, lease);

    const workspaceRoot: string = session.worktree?.worktreePath ?? this.#requireWorkspaceRoot(session.workspaceId);
    await assertSandboxMatchesSession(payload, session, workspaceRoot);
    return {
      session_id: session.sessionId,
      turn_id: payload.attribution.turn_id,
      workspace_id: session.workspaceId,
      provider_instance_id: session.providerInstanceId,
      workspace_root: workspaceRoot,
      sandbox_mode: session.startPayload.sandbox_mode,
      lease,
    };
  }

  recordLocalActionEvents(
    sessionId: string,
    turnId: string,
    events: LocalCapabilityExecutionEvent[],
  ): HcpHarnessEventPayload[] {
    const session: HarnessSession | undefined = this.#sessions.get(sessionId);
    if (!session) {
      throw new LocalCapabilityPolicyError("local_capability_lease_missing", `Session '${sessionId}' is not active.`);
    }
    return events.map((event: LocalCapabilityExecutionEvent): HcpHarnessEventPayload =>
      this.#event(sessionId, turnId, event.event_type, event.data),
    );
  }

  startSession(payload: HcpSessionStartPayload): Promise<HcpHarnessEventPayload[]> {
    if (this.#closed) throw new HarnessSessionError("runner_closed", "Runner session owner is closed.");
    if (this.#startingSessions.has(payload.session_id)) {
      throw new HarnessSessionError("session_exists", "Session startup is already in progress.");
    }
    const startup = { cancelled: false, ...(payload.first_turn ? {firstTurnId: payload.first_turn.turn_id} : {}) };
    this.#startingSessions.set(payload.session_id, startup);
    return this.#serializeWorkspace(async () => {
      try {
        if (payload.first_turn && Date.parse(payload.first_turn.not_after) <= Date.now()) {
          throw new HarnessSessionError("startup_expired", "First-turn authorization expired before session startup.");
        }
        const events = await this.#startSession(payload);
        if (startup.cancelled && payload.first_turn) {
          const session = this.#sessions.get(payload.session_id)!;
          session.cancelRequested = true;
        }
        return events;
      } finally {
        this.#startingSessions.delete(payload.session_id);
      }
    });
  }

  /** Called locally after session initialization, before acknowledging the one startup command. */
  sendFirstTurn(payload: HcpSessionStartPayload, onEvent: (event: HcpHarnessEventPayload) => void): Promise<HcpHarnessEventPayload[]> {
    const first = payload.first_turn;
    if (!first) throw new HarnessSessionError("first_turn_missing", "Combined startup needs an admitted first turn.");
    const session = this.#sessions.get(payload.session_id);
    if (!session) {
      if (this.#stateStore.hasSessionExit(payload.session_id)) return Promise.resolve([]);
      throw new HarnessSessionError("session_not_found", "Session startup did not finish.");
    }
    if (session.cancelRequested || Date.parse(first.not_after) <= Date.now()) {
      const cancelled = this.#event(payload.session_id, first.turn_id, "turn.cancelled", {
        status: "cancelled", final_output: {exit_reason: session.cancelRequested ? "cancel_requested" : "authorization_expired"},
      });
      onEvent(cancelled);
      return this.stopSession(payload.session_id, "Combined startup cancelled before turn dispatch");
    }
    return this.sendTurn({session_id: payload.session_id, turn_id: first.turn_id, input: first.input, ...(first.mode ? {mode: first.mode} : {}), ...(first.images ? {images: first.images} : {}), ...(first.image_files ? {image_files: first.image_files} : {}), ...(first.files ? {files: first.files} : {}), ...(first.context ? {context: first.context} : {}), ...(first.output_schema ? {output_schema: first.output_schema} : {})}, onEvent);
  }

  async #startSession(payload: HcpSessionStartPayload): Promise<HcpHarnessEventPayload[]> {
    // Checked first: a duplicate start must not be reported as a refusal that left nothing behind.
    if (this.#sessions.has(payload.session_id) || this.#stateStore.hasSessionEvents(payload.session_id)) {
      throw new HarnessSessionError("session_exists", `Session '${payload.session_id}' already exists.`);
    }
    let preflight: WorkspacePreflightCompleted;
    try {
      await this.#requireStartAuthentication(payload);
      preflight = await this.#workspacePreflight(payload);
    } catch (error: unknown) {
      throw notApplied(error);
    }

    let worktree: PreparedWorktree | undefined;
    let effectivePayload: HcpSessionStartPayload = payload;
    if (payload.workspace_isolation) {
      hcpSessionStartPayloadSchema.parse(payload);
      const sourceWorkspace = this.#config.workspaces.find((candidate) => candidate.id === payload.workspace_id);
      if (!sourceWorkspace) {
        throw new HarnessSessionError("workspace_not_allowed", `Workspace '${payload.workspace_id}' is not configured by runner config.`);
      }
      try {
        worktree = await this.#worktrees.prepareWorktree({
          workspaceId: payload.workspace_id,
          sourceWorkspacePath: sourceWorkspace.path,
          sourceCwd: payload.cwd,
          isolation: payload.workspace_isolation,
        });
      } catch (error: unknown) {
        if (error instanceof WorktreeIsolationError) {
          throw new HarnessSessionError(error.code, error.message);
        }
        throw error;
      }
      effectivePayload = { ...payload, cwd: worktree.effectiveCwd };
    }

    let prepared: {session: HarnessSession; discoveredTools: HarnessMcpToolDiscovery[]; activateEvents: () => HcpHarnessEventPayload[]};
    const startup: StartupProgress = {resourcesAcquired: false};
    try {
      prepared = await this.#prepareSession(effectivePayload, worktree, startup);
    } catch (error: unknown) {
      let worktreeRemoved = true;
      if (worktree?.created && worktree.cleanup === "delete_on_exit") {
        worktreeRemoved = await this.#worktrees.removeWorktree(worktree).then(() => true, () => false);
      }
      if (!startup.resourcesAcquired && worktreeRemoved && !(error instanceof SessionStartCleanedError)) {
        throw notApplied(error);
      }
      if (error instanceof SessionStartCleanedError) {
        this.#event(payload.session_id, undefined, "session.exited", {
          provider_instance_id: payload.provider_instance_id, reason: error.reason,
        });
        throw error.originalError;
      }
      throw error;
    }
    const {session, discoveredTools} = prepared;
    const localCapabilityLease = session.localCapabilityLease;
    const provider = this.#requireProvider(session.providerInstanceId, session.driverKind);
    const configuredAdapter = this.#adapterRegistry.require(provider.driver_kind);
    const configuredInheritance = validateConfigurationInheritance(effectivePayload, configuredAdapter.configurationInheritance, configuredAdapter.configurationInheritanceOptions);
    this.#sessions.set(payload.session_id, session);
    this.#turnIdsBySession.set(payload.session_id, new Set<string>());
    const events: HcpHarnessEventPayload[] = [
      this.#event(payload.session_id, undefined, "session.started", {
        provider_instance_id: provider.id,
        driver_kind: provider.driver_kind,
        workspace_id: payload.workspace_id,
        cwd: session.cwd,
        ...(worktree ? { workspace_isolation: worktreeEventMetadata(worktree) } : {}),
        sandbox_mode: payload.sandbox_mode,
      }),
      this.#event(payload.session_id, undefined, "workspace.preflight.completed", preflight),
      this.#event(payload.session_id, undefined, "session.configured", {
        ...(session.adapterSession.native_policy_readback ? {native_policy_readback: session.adapterSession.native_policy_readback} : {}),
        ...(session.adapterSession.native_mcp_catalog_readback ? {native_mcp_catalog_readback: session.adapterSession.native_mcp_catalog_readback} : {}),
        ...(payload.required_authentication ? {provider_authentication: payload.required_authentication} : {}),
        execution_profile: payload.execution_profile ?? "isolated",
        ...(configuredAdapter.emptyConversation || configuredAdapter.executionProfiles?.find(profile => profile.id === (payload.execution_profile ?? "isolated"))?.empty_conversation
          ? {native_conversation_ready: true, ...(session.adapterSession.native_thread_id ? {native_reference:
            session.adapterSession.native_work_root_reference ?? session.adapterSession.native_thread_id} : {})} : {}),
        ...(configuredInheritance ? {configuration_inheritance: configuredInheritance} : {}),
        model_selection: payload.model_selection,
        mcp_server_count: payload.mcp_servers.length,
        local_capabilities: localCapabilityLease?.capabilities.map((capability) => capability.id) ?? [],
      }),
    ];
    if (worktree) events.push(await this.#observeWorktree(payload.session_id, worktree));
    events.push(...prepared.activateEvents());

    if (localCapabilityLease) {
      events.push(
        this.#event(payload.session_id, undefined, "local_capability.lease.created", {
          lease_id: localCapabilityLease.lease_id,
          workspace_id: localCapabilityLease.workspace_id,
          provider_instance_id: localCapabilityLease.provider_instance_id,
          status: "started",
        }),
      );
    }
    for (const attachment of payload.mcp_servers) {
      events.push(
        this.#event(payload.session_id, undefined, "mcp.status.updated", {
          attachment: attachment.name,
          status: "connected",
        }),
      );
    }
    for (const discovery of discoveredTools) {
      events.push(
        this.#event(payload.session_id, undefined, "mcp.status.updated", {
          attachment: discovery.attachmentName,
          status: "tools_discovered",
          message: `allowed tools: ${discovery.tools.map((tool: McpToolDescriptor): string => tool.name).join(", ")}`,
        }),
      );
    }

    await this.#recordAudit({
      event: "session.started",
      session_id: payload.session_id,
      provider_instance_id: provider.id,
      workspace_id: payload.workspace_id,
      data: {
        driver_kind: provider.driver_kind,
        cwd: session.cwd,
        ...(worktree ? { workspace_isolation: worktreeEventMetadata(worktree) } : {}),
        sandbox_mode: payload.sandbox_mode,
        approval_policy: payload.approval_policy,
        mcp_servers: payload.mcp_servers.map((attachment: McpServerAttachment): string => attachment.name),
        local_capabilities: localCapabilityLease?.capabilities.map((capability) => capability.id) ?? [],
      },
    });

    return events;
  }

  async #prepareSession(payload: HcpSessionStartPayload, worktree?: PreparedWorktree, startup?: StartupProgress): Promise<{session: HarnessSession; discoveredTools: HarnessMcpToolDiscovery[]; activateEvents: () => HcpHarnessEventPayload[]}> {
    if (payload.conversation_transition && (!payload.continue_session || !payload.continuation_group_key || payload.first_turn))
      throw new HarnessAdapterError("native_configuration_transition_invalid", "A transition requires explicit continuation without a model turn.");
    const provider: ProviderInstanceConfig = this.#requireProvider(payload.provider_instance_id, payload.driver_kind);
    if (worktree) {
      await this.#assertPathInsideRoot(worktree.worktreePath, payload.cwd);
    } else {
      await this.#assertWorkspaceAllowed(payload.workspace_id, payload.cwd);
    }
    payload = {...payload, cwd: await realpath(payload.cwd)};
    const localCapabilityLease: LocalCapabilityLease | undefined = this.#localCapabilities.validateSessionLease(
      payload,
      provider,
    );
    const adapter: HarnessAdapter = this.#adapterRegistry.require(provider.driver_kind);
    const profile = adapter.executionProfiles?.find(profile => profile.id === (payload.execution_profile ?? "isolated"));
    if (payload.expected_native_reference !== undefined) {
      hcpSessionStartPayloadSchema.parse(payload);
      const retained = this.#stateStore.getNativeConversation(payload.continuation_group_key!);
      if (!retained || (adapter.publicNativeReference?.(retained.native_thread_id) ?? retained.native_thread_id) !== payload.expected_native_reference)
        throw new HarnessAdapterError("native_continuation_reference_mismatch", "The retained conversation does not match the application's last confirmed native identity.");
    }
    if (payload.tool_selection) {
      const tools = payload.tool_selection.native_builtin_tools;
      if (!profile?.native_tool_selection || new Set(tools).size !== tools.length || tools.some(tool => !profile.native_tool_selection!.tools.includes(tool)))
        throw new HarnessAdapterError("native_tool_selection_unsupported", "The selected native profile does not support the exact unique builtin tool selection.");
    }
    if (payload.policy_control_authority) {
      hcpSessionStartPayloadSchema.parse(payload);
      if (profile?.native_policy_control !== "idle_native_owner" || !adapter.updateNativePolicy)
        throw new HarnessAdapterError("native_policy_control_unsupported", "The selected profile does not declare durable in-place policy control.");
    }
    if (payload.approval_options) {
      const supported = "prompt_categories" in payload.approval_options
        ? payload.approval_policy === "auto_edits" && profile?.approval_prompt_filter === true
        : "permission_prompting" in payload.approval_options
          ? payload.approval_policy === "ask" && (payload.approval_reviewer ?? "user") === "user"
            && profile?.native_permission_prompting === "reject_unapproved"
          : payload.approval_policy === "ask" && (payload.approval_reviewer ?? "user") === "user"
            && profile?.native_permission_rules?.matching === "ordered_glob"
            && payload.approval_options.permission_rules.every(rule => profile.native_permission_rules!.permissions.includes(rule.permission));
      if (!supported || profile?.root_settings_readback !== true)
        throw new HarnessAdapterError("approval_options_unsupported", "Native approval options require declared enforcement/readback and matching authority: on-request for prompt categories, ask without automatic review for permission rejection.");
    }
    if (payload.sandbox_options) {
      const options = harnessSandboxOptionsSchema.parse(payload.sandbox_options);
      // Roots extend write authority, so they never apply to read-only sessions. A profile that
      // enforces roots through native permissions has no OS sandbox and declares full access.
      const permissionScoped = profile?.writable_roots_enforcement === "native_permissions" && payload.sandbox_mode === "danger_full_access";
      if (options.writable_roots?.length && payload.sandbox_mode !== "workspace_write" && !permissionScoped)
        throw new HarnessAdapterError("sandbox_options_invalid", "Additional writable roots require workspace-write authority.");
      if (profile?.root_settings_readback !== true || Object.keys(options).some(key => !profile.sandbox_options?.includes(key as "network_access" | "writable_roots")))
        throw new HarnessAdapterError("sandbox_options_unsupported", "The selected profile has not declared native sandbox option enforcement and readback.");
      const roots: NonNullable<typeof options.writable_roots> = [], paths = new Set<string>();
      for (const root of options.writable_roots ?? []) {
        await this.#assertWorkspaceAllowed(root.workspace_id, root.path);
        const path = await realpath(root.path);
        await this.#assertWorkspaceAllowed(root.workspace_id, path);
        if (paths.has(path)) throw new HarnessAdapterError("sandbox_roots_duplicate", "Additional writable roots must be distinct canonical paths.");
        paths.add(path); roots.push({workspace_id: root.workspace_id, path});
      }
      payload = {...payload, sandbox_options: {...options, ...(options.writable_roots ? {writable_roots: roots} : {})}};
    }
    if (payload.approval_reviewer === "native_auto" && profile?.native_approval_review !== true)
      throw new HarnessAdapterError("native_approval_review_unsupported", "The selected execution profile does not declare native automatic approval review.");
    if (payload.conversation_transition?.change === "mcp_catalog" && !profile?.idle_mcp_catalog_transition)
      throw new HarnessAdapterError("native_mcp_catalog_transition_unsupported", "The profile does not declare native catalog replacement before model admission.");
    if (payload.conversation_transition && !profile?.idle_configuration_transition)
      throw new HarnessAdapterError("native_configuration_transition_unsupported", "The target execution profile does not declare confirmed idle configuration replacement.");
    if (payload.execution_profile && !profile)
      throw new HarnessAdapterError("execution_profile_unsupported", "This adapter has not declared the selected execution profile.");
    if (profile?.native_work && (!adapter.nativeWork || !adapter.sessionEvents || !adapter.cancelNativeWork
      || profile.runtime_lifetime !== "session" || !profile.session_events))
      throw new HarnessAdapterError("execution_profile_contract_invalid", "Native work requires a retained runtime, observations and cancellation controls.");
    if (profile?.required_configuration_inheritance && Object.entries(profile.required_configuration_inheritance)
      .some(([key,value]) => payload.configuration_inheritance?.[key as keyof typeof profile.required_configuration_inheritance] !== value))
      throw new HarnessAdapterError("execution_profile_configuration_required", "The selected profile requires its advertised explicit configuration inheritance.");
    if (profile?.mcp_attachments === false && payload.mcp_servers.length)
      throw new HarnessAdapterError("execution_profile_mcp_unsupported", "The selected profile does not support MCP attachments.");
    const configuredInheritance = validateConfigurationInheritance(payload, adapter.configurationInheritance, adapter.configurationInheritanceOptions);
    validateInstructionPlacement(payload, adapter.instructionPlacements);
    await adapter.validateStart({ payload, provider });
    if (payload.continuation_group_key && [...this.#sessions.values()].some(session => session.startPayload.continuation_group_key === payload.continuation_group_key))
      throw new HarnessAdapterError("native_conversation_busy", "This native conversation already has an active session.");
    const retainedBinding = payload.continue_session ? this.#stateStore.getNativeConversation(payload.continuation_group_key!) : undefined;
    if (retainedBinding && !sameOptionalAuthentication(retainedBinding.provider_authentication, payload.required_authentication))
      throw new ProviderAuthenticationError("binding_changed", "A conversation keeps the login it was started with. Start a new conversation.");
    if (payload.skills && !adapter.sessionSkills)
      throw new HarnessAdapterError("session_skills_unsupported", "This harness cannot install session skills.");
    // Everything above only validates; from here on a failure has session resources to release.
    if (startup) startup.resourcesAcquired = true;
    const mcpAttachments: HarnessMcpAttachmentResult = await this.#attachMcpServers(payload, provider);
    const adapterStartPayload: HcpSessionStartPayload = payload;
    const eventProviderHash = nativeProviderHash(provider);
    const bufferedEvents: HarnessAdapterEvent[] = [];
    let eventsActive = false;
    let eventsClosed = false;
    let eventOwner: HarnessSession | undefined;
    const emitSessionEvent = (event: HarnessAdapterEvent): void => {
      if (eventsClosed || (eventsActive && this.#sessions.get(payload.session_id) !== eventOwner))
        throw new HarnessAdapterError("native_session_event_closed", "The native event owner is no longer active.");
      if (nativeProviderHash(this.#requireProvider(provider.id)) !== eventProviderHash)
        throw new HarnessAdapterError("native_session_event_binding", "Native observations belong to the original provider configuration.");
      const interaction = ["approval.requested", "approval.resolved", "user_input.requested", "user_input.resolved", "native.request.lost"].includes(event.event_type);
      const sessionInput = interaction && event.data.request_scope === "session"
        && ["user_input.requested", "user_input.resolved", "native.request.lost"].includes(event.event_type);
      if (interaction && event.data.native_work_id !== undefined) {
        const workId = event.data.native_work_id;
        const state = this.#stateStore.nativeWorkState(payload.session_id);
        const work = typeof workId === "string" ? state?.items[workId] ?? state?.retired[workId] : undefined;
        if (!work || !adapter.nativeWork || work.origin_turn_id !== event.turn_id
          || ["approval.requested", "user_input.requested"].includes(event.event_type)
            && (isNativeWorkTerminal(work.status) || eventOwner?.nativeWorkOwnerAvailable === false))
          throw new HarnessAdapterError("native_work_request_binding", "Native work callbacks require their confirmed live work and original root origin.");
      }
      if (interaction && ((sessionInput ? event.turn_id !== undefined || event.data.turn_id !== undefined :
          !event.turn_id || !this.#turnIdsBySession.get(payload.session_id)?.has(event.turn_id) || event.data.turn_id !== event.turn_id)
          || event.data.session_id !== payload.session_id
          || typeof event.data.request_id !== "string" || !this.#sessionInteractions.get(payload.session_id)?.owns(event.data.request_id)))
        throw new HarnessAdapterError("native_session_request_binding", "Session interactions require an admitted origin and their registered native request owner.");
      if (event.event_type === "account.rate_limits.updated" && (
        adapter.executionProfiles?.find(profile => profile.id === payload.execution_profile)?.account_limit_observations !== "native_session"
        || event.data.provider_instance_id !== provider.id || !event.data.observation || !eventOwner?.adapterSession.native_thread_id))
        throw new HarnessAdapterError("native_account_observation_binding", "Native quota observations require their declared initialized provider session owner.");
      if (event.event_type === "native.output.updated" && (
        adapter.executionProfiles?.find(profile => profile.id === payload.execution_profile)?.native_async_output !== "session"
        || !eventOwner?.adapterSession.native_thread_id || eventOwner.nativeWorkOwnerAvailable === false))
        throw new HarnessAdapterError("native_output_owner_unavailable", "Asynchronous native output requires its declared initialized live session owner.");
      if (event.event_type === "native.retry.updated" && (
        adapter.executionProfiles?.find(profile => profile.id === payload.execution_profile)?.native_retry_observations !== "session"
        || !eventOwner?.adapterSession.native_thread_id || eventOwner.nativeWorkOwnerAvailable === false))
        throw new HarnessAdapterError("native_retry_owner_unavailable", "Native retry observations require their declared initialized live session owner.");
      if (!interaction && (event.turn_id || !["runtime.warning", "runtime.error", "config.warning", "deprecation.notice", "native.work.updated", "native.work.owner_lost", "account.rate_limits.updated", "native.output.updated", "native.retry.updated", "native.goal.observed"].includes(event.event_type)
          && !event.event_type.startsWith("provider.") && !event.event_type.startsWith("extension."))
        )
        throw new HarnessAdapterError("native_session_event_unsupported", "Session observations cannot publish root turns or interaction requests.");
      let validationData = event.data;
      if (event.event_type === "native.work.owner_lost" && !adapter.nativeWork)
        throw new HarnessAdapterError("native_work_unsupported", "Native owner loss requires its declared adapter contract.");
      if (event.event_type === "native.work.updated") {
        if (!adapter.nativeWork || Object.keys(event.data).some(key => key !== "work"))
          throw new HarnessAdapterError("native_work_unsupported", "Native work requires its declared adapter contract.");
        const work = harnessNativeWorkObservationSchema.parse(event.data.work);
        const workState = this.#stateStore.nativeWorkState(payload.session_id);
        const current = workState?.items[work.work_id];
        if ((!event.nativeWorkCustody || isDeepStrictEqual(workState?.custody?.[work.work_id], nativeWorkCustodySchema.parse(event.nativeWorkCustody)))
          && current && JSON.stringify(harnessNativeWorkObservationSchema.parse(Object.fromEntries(Object.entries(current).filter(([key]) => key !== "revision" && key !== "control")))) === JSON.stringify(work)) return;
        const retired = workState?.retired[work.work_id];
        if (retired && isNativeWorkTerminal(work.status) && retired.native_reference === work.native_reference
            && retired.origin_turn_id === work.origin_turn_id && retired.parent_work_id === work.parent_work_id && retired.kind === work.kind) return;
        validationData = {work: {...work, revision: 1}};
      }
      const validated = hcpHarnessEventPayloadSchema.parse({session_id: payload.session_id, sequence: 1,
        event_type: event.event_type, created_at: new Date().toISOString(), data: validationData});
      if (Buffer.byteLength(JSON.stringify(validated.data)) > 64 * 1024)
        throw new HarnessAdapterError("native_session_event_limit", "Session observations require bounded data or a retained-content reference.");
      if (event.nativeWorkCustody && event.event_type !== "native.work.updated")
        throw new HarnessAdapterError("native_work_custody_binding", "Child custody requires its native work observation.");
      event = {event_type: validated.event_type, ...(event.turn_id ? {turn_id: event.turn_id} : {}), data: structuredClone(event.data),
        ...(event.nativeWorkCustody ? {nativeWorkCustody: nativeWorkCustodySchema.parse(event.nativeWorkCustody)} : {})};
      if (!eventsActive) {
        if (bufferedEvents.length >= 128) throw new HarnessAdapterError("native_session_event_limit", "Native startup observations exceeded their bounded buffer.");
        bufferedEvents.push(structuredClone(event));
      } else this.#event(payload.session_id, event.turn_id, event.event_type, event.data, undefined, event.nativeWorkCustody);
    };

    let adapterSession: HarnessAdapterSession;
    let createdWorkState = false;
    let sessionSkillsDirectory: string | undefined;
    try {
      if (payload.skills) sessionSkillsDirectory = await this.#sessionSkills.materialize(payload.session_id, payload.skills);
      if (!adapter.durableMcpContinuation && mcpAttachments.toolsets.some(set => set.tools.some(tool => tool.review_policy))) {
        throw new HarnessAdapterError("mcp_review_unavailable", "This adapter does not support durable MCP review.");
      }
      let retainedConversation: import("../state/index.js").NativeConversation | undefined;
      if (payload.continue_session) {
        const conversation = this.#stateStore.getNativeConversation(payload.continuation_group_key!);
        if (!conversation || conversation.provider_binding_hash !== eventProviderHash || conversation.provider_instance_id !== provider.id
          || conversation.workspace_id !== payload.workspace_id || conversation.cwd !== payload.cwd)
          throw new HarnessAdapterError("native_continuation_binding", "The original provider and canonical workspace must own this continuation.");
        if (conversation.configuration_transitions?.some(receipt => receipt.phase === "pending"))
          throw new HarnessAdapterError("native_configuration_unknown", "A prior configuration transition has no confirmed outcome; it cannot be repeated by starting another owner.");
        if (conversation.policy_controls?.some(receipt => receipt.phase === "pending"))
          throw new HarnessAdapterError("native_policy_control_unknown", "An uncertain in-place policy control cannot be bypassed by starting another owner.");
        if (conversation.goal_controls?.some(receipt => receipt.phase === "pending"))
          throw new HarnessAdapterError("native_goal_control_unknown", "An earlier goal mutation remains uncertain; another owner cannot bypass it.");
        if (payload.conversation_transition?.change !== "mcp_catalog" && conversation.configuration_base_hash && conversation.configuration_base_hash !== nativeConfigurationBaseHash(payload, provider, mcpAttachments.toolsets, configuredInheritance))
          throw new HarnessAdapterError("native_configuration_transition_binding", "Retained instructions, inheritance, tools and local authority must remain in the original configuration scope.");
        if (!payload.conversation_transition && conversation.binding_hash !== nativeBindingHash(payload, provider, mcpAttachments.toolsets))
          throw new HarnessAdapterError("native_continuation_binding", "Native conversation is missing or its workspace, provider, tools, instructions, or policy changed.");
        if (conversation.rollback?.phase === "pending") throw new HarnessAdapterError("native_rollback_unknown", "The previous rollback needs reconciliation; starting another turn is unsafe.");
        if (conversation.fork?.phase === "pending") throw new HarnessAdapterError("native_fork_unknown", "A previous fork has an unknown outcome; reconcile it before resuming.");
        if (Object.values(conversation.injections ?? {}).some(receipt => receipt.phase === "pending"))
          throw new HarnessAdapterError("native_injection_unknown", "An earlier context injection has an unknown outcome; resuming cannot redeliver it.");
        const priorWork = this.#stateStore.nativeWorkState(conversation.last_session_id);
        if (priorWork?.closure_unconfirmed || unresolvedNativeAdmissions(priorWork)
          || Object.values(priorWork?.items ?? {}).some(work => !isNativeWorkTerminal(work.status)))
          throw new HarnessAdapterError("native_work_shutdown_unknown", "Earlier native work has unconfirmed closure; resuming cannot reclaim its execution owner.");
        retainedConversation = conversation;
        if (payload.conversation_transition) {
          const transition = payload.conversation_transition;
          if (!payload.continuation_group_key || payload.first_turn || !profile?.idle_configuration_transition
            || !adapter.liveHistoryRead || !adapter.conversationOperation || !adapter.conversationOperations?.includes("read"))
            throw new HarnessAdapterError("native_configuration_transition_unsupported", "An explicit no-model transition requires a declared confirmed native continuation owner.");
          if (this.#lastSavedEvent(conversation.last_session_id)?.event_type !== "session.exited")
            throw new HarnessAdapterError("native_configuration_transition_busy", "The original execution lease must confirm shutdown before configuration replacement.");
          const catalogChange = transition.change === "mcp_catalog";
          const base = catalogChange ? nativeConfigurationAuthorityHash(payload, provider, configuredInheritance)
            : nativeConfigurationBaseHash(payload, provider, mcpAttachments.toolsets, configuredInheritance);
          const original = catalogChange ? conversation.configuration_authority_hash : conversation.configuration_base_hash;
          if (!original || original !== base)
            throw new HarnessAdapterError("native_configuration_transition_binding", "Only policy and execution profile may change; retain the verified provider, workspace, instructions, inheritance and tools.");
          if (conversation.configuration_transitions?.some(receipt => receipt.transition_id === transition.transition_id))
            throw new HarnessAdapterError("native_configuration_transition_exists", "This transition identity is already retained; inspect its target instead of repeating startup.");
          if ((conversation.configuration_transitions?.length ?? 0) >= 1024)
            throw new HarnessAdapterError("native_configuration_transition_limit", "The conversation reached its bounded transition receipt limit.");
          const source = await adapter.conversationOperation({commandId: transition.transition_id,
            request: {session_id: conversation.last_session_id, operation: {kind: "read"}}, conversation: structuredClone(conversation), provider,
            save: () => {throw new HarnessAdapterError("native_history_read_only", "Transition preflight cannot mutate history.");}});
          if (source.history?.history_hash !== transition.expected_history_hash)
            throw new HarnessAdapterError("native_history_changed", "Read current native history before changing the execution configuration.");
          retainedConversation = {...conversation, configuration_transitions: [...(conversation.configuration_transitions ?? []), {
            transition_id: transition.transition_id, source_binding_hash: conversation.binding_hash,
            ...(transition.change ? {change: transition.change} : {}),
            target_binding_hash: nativeBindingHash(payload, provider, mcpAttachments.toolsets), expected_history_hash: transition.expected_history_hash,
            target_session_id: payload.session_id, phase: "pending"}]};
          this.#stateStore.saveNativeConversation(payload.continuation_group_key, retainedConversation);
          const fenced = this.#stateStore.getNativeConversation(payload.continuation_group_key)?.configuration_transitions?.at(-1);
          if (fenced?.phase !== "pending" || fenced.transition_id !== transition.transition_id || fenced.target_session_id !== payload.session_id)
            throw new HarnessAdapterError("native_configuration_fence_missing", "The configuration dispatch fence was not retained.");
        }
      } else if (payload.continuation_group_key && this.#stateStore.getNativeConversation(payload.continuation_group_key)) {
        throw new HarnessAdapterError("native_continuation_exists", "An existing native conversation requires explicit continuation.");
      }
      if (adapter.nativeWork && (!adapter.executionProfiles || profile?.native_work)) {
        createdWorkState = !this.#stateStore.nativeWorkState(payload.session_id);
        const existing = this.#stateStore.nativeWorkState(payload.session_id);
        if (existing?.closure_unconfirmed || unresolvedNativeAdmissions(existing)) throw new HarnessAdapterError("native_work_shutdown_unknown", "Earlier native work has unconfirmed closure; restarting cannot reclaim its execution owner.");
        this.#stateStore.saveNativeWorkState(payload.session_id, {...existing, scope: {provider_instance_id: provider.id, provider_binding_hash: eventProviderHash,
          workspace_id: payload.workspace_id, cwd: payload.cwd, execution_binding_hash: nativeBindingHash(payload, provider, mcpAttachments.toolsets),
          ...(payload.execution_profile ? {execution_profile: payload.execution_profile} : {}),
          ...(payload.required_authentication ? {provider_authentication: payload.required_authentication} : {}),
          ...(payload.continuation_group_key ? {conversation_key: payload.continuation_group_key} : {})},
          items: existing?.items ?? {}, retired: existing?.retired ?? {}});
      }
      adapterSession = await adapter.startSession({
        payload: adapterStartPayload,
        provider,
        ...(sessionSkillsDirectory ? {sessionSkillsDirectory} : {}),
        mcpServers: mcpAttachments.adapterAttachments,
        mcpToolsets: mcpAttachments.toolsets,
        ...(adapter.sessionEvents ? {emitSessionEvent} : {}),
        ...(adapter.sessionEvents ? {registerSessionInteractions: (owner: HarnessNativeInteractions | undefined) => {
          if (eventsClosed || eventsActive && this.#sessions.get(payload.session_id) !== eventOwner) {
            // Clearing a dead registration is cleanup only; never touch a successor's callbacks.
            if (owner === undefined) return;
            throw new HarnessAdapterError("native_session_event_closed", "The native interaction owner is no longer active.");
          }
          if (owner && eventsActive && eventOwner?.nativeWorkOwnerAvailable === false)
            throw new HarnessAdapterError("native_owner_unavailable", "A lost native owner cannot register replacement callbacks.");
          if (owner && nativeProviderHash(this.#requireProvider(provider.id)) !== eventProviderHash)
            throw new HarnessAdapterError("native_session_event_binding", "Native interactions belong to the original provider configuration.");
          if (owner) this.#sessionInteractions.set(payload.session_id, owner);
          else this.#sessionInteractions.delete(payload.session_id);
        }} : {}),
        publishContent: value => this.#contentStore.publish({session_id: payload.session_id, provider_instance_id: provider.id,
          provider_binding_hash: eventProviderHash, workspace_id: payload.workspace_id, cwd: payload.cwd}, value),
        ...(retainedConversation ? {nativeConversation: structuredClone(retainedConversation)} : {}),
      });
      if (retainedConversation) {
        if (adapterSession.native_thread_id && adapterSession.native_thread_id !== retainedConversation.native_thread_id)
          throw new HarnessAdapterError("native_continuation_binding", "The adapter resumed another native conversation.");
        adapterSession.native_thread_id = retainedConversation.native_thread_id;
        if (retainedConversation.fresh) adapterSession.native_fresh = true;
      }
      if (adapterSession.native_policy_readback) {
        const observed = harnessNativePolicyReadbackSchema.parse(adapterSession.native_policy_readback);
        if (observed.approval_policy !== payload.approval_policy || observed.sandbox_mode !== payload.sandbox_mode
          || !isDeepStrictEqual(observed.sandbox_options, payload.sandbox_options)
          || !isDeepStrictEqual(observed.approval_options, payload.approval_options)
          || observed.execution_profile !== (payload.execution_profile ?? "isolated")
          || (observed.approval_reviewer ?? "user") !== (payload.approval_reviewer ?? "user"))
          throw new HarnessAdapterError("native_policy_unconfirmed", "Native startup policy differs from the authorized execution configuration.");
      }
      if ((payload.sandbox_options || payload.approval_options) && !adapterSession.native_policy_readback)
        throw new HarnessAdapterError("native_policy_unconfirmed", "Explicit native authority options require exact effective native policy readback.");
      if (payload.approval_reviewer === "native_auto" && !adapterSession.native_policy_readback)
        throw new HarnessAdapterError("native_policy_unconfirmed", "Native automatic approval review requires effective native policy readback.");
      if (payload.conversation_transition) {
        if (payload.conversation_transition.change === "mcp_catalog") {
          const readback = harnessNativeMcpCatalogReadbackSchema.safeParse(adapterSession.native_mcp_catalog_readback);
          const expected = payload.mcp_servers.map(server => server.name).sort();
          if (!readback.success || !isDeepStrictEqual([...readback.data.attachments].sort(), expected))
            throw new HarnessAdapterError("native_mcp_catalog_unconfirmed", "Native startup did not confirm the exact authorized attachment registry.");
        }
        if (!adapterSession.native_policy_readback || !retainedConversation || !adapter.conversationOperation)
          throw new HarnessAdapterError("native_policy_unconfirmed", "The transition has no effective native policy evidence.");
        const verified = await adapter.conversationOperation({commandId: payload.conversation_transition.transition_id,
          request: {session_id: payload.session_id, operation: {kind: "read"}},
          conversation: structuredClone({...retainedConversation, approval_policy: adapterSession.native_policy_readback.approval_policy}), provider,
          save: () => {throw new HarnessAdapterError("native_history_read_only", "Transition verification cannot mutate history.");}});
        if (verified.history?.history_hash !== payload.conversation_transition.expected_history_hash)
          throw new HarnessAdapterError("native_configuration_history_unknown", "The resumed native owner did not preserve the selected conversation history.");
        retainedConversation = {...retainedConversation, configuration_transitions: retainedConversation.configuration_transitions!.map(receipt =>
          receipt.transition_id === payload.conversation_transition!.transition_id ? {...receipt, phase: "completed" as const} : receipt)};
      }
      // A lazy resumed owner can retain its already verified conversation mapping
      // before the next prompt. This does not certify a fresh empty conversation
      // or effective root settings; those remain separate adapter proofs.
      if (adapter.emptyConversation || profile?.empty_conversation || payload.conversation_transition
        || retainedConversation && adapterSession.native_thread_id === retainedConversation.native_thread_id) {
        if (!adapterSession.native_thread_id)
          throw new HarnessAdapterError("native_conversation_unconfirmed", "The adapter did not establish its advertised empty native conversation.");
        if (payload.continuation_group_key) {
          const binding = {...(retainedConversation ?? {}), native_thread_id: adapterSession.native_thread_id,
            configuration_base_hash: nativeConfigurationBaseHash(payload, provider, mcpAttachments.toolsets, configuredInheritance),
            configuration_authority_hash: nativeConfigurationAuthorityHash(payload, provider, configuredInheritance),
            binding_hash: nativeBindingHash(payload, provider, mcpAttachments.toolsets), updated_at: new Date().toISOString(),
            approval_policy: payload.approval_policy, ...(payload.approval_options ? {approval_options: structuredClone(payload.approval_options)} : {}), ...(payload.approval_reviewer ? {approval_reviewer: payload.approval_reviewer} : {}), last_session_id: payload.session_id, provider_instance_id: provider.id,
            workspace_id: payload.workspace_id, cwd: payload.cwd, provider_binding_hash: eventProviderHash,
            ...(payload.required_authentication ? {provider_authentication: payload.required_authentication} : {})};
          this.#stateStore.saveNativeConversation(payload.continuation_group_key, binding);
          const persisted = this.#stateStore.getNativeConversation(payload.continuation_group_key);
          if (persisted?.native_thread_id !== binding.native_thread_id || persisted.binding_hash !== binding.binding_hash ||
            persisted.last_session_id !== payload.session_id || persisted.configuration_base_hash !== binding.configuration_base_hash
            || payload.conversation_transition && (persisted.configuration_transitions?.at(-1)?.phase !== "completed"
              || persisted.configuration_transitions.at(-1)?.transition_id !== payload.conversation_transition.transition_id))
            throw new HarnessAdapterError("native_conversation_fence_missing", "The empty native conversation binding was not retained.");
        }
      }
    } catch (error: unknown) {
      eventsClosed = true;
      this.#sessionInteractions.delete(payload.session_id);
      await cleanupAdapterSessionStartFailure(adapter, payload.session_id, mcpAttachments.clients, "adapter_start_failed", error);
      if (createdWorkState) this.#stateStore.removeEmptyNativeWorkState(payload.session_id);
      if (sessionSkillsDirectory) await this.#sessionSkills.remove(sessionSkillsDirectory);
      throw new SessionStartCleanedError(error, "adapter_start_failed");
    }

    const session: HarnessSession = {
      inputFileScope: {owner: payload.continuation_group_key ? `conversation:${payload.continuation_group_key}` : `session:${payload.session_id}`,
        provider_instance_id: provider.id, provider_binding_hash: nativeProviderHash(provider), workspace_id: payload.workspace_id, cwd: payload.cwd},
      sessionId: payload.session_id,
      cancelRequested: false,
      ...(adapter.nativeWork && (!adapter.executionProfiles || profile?.native_work) ? {nativeWorkOwnerAvailable: true} : {}),
      workspaceId: payload.workspace_id,
      providerInstanceId: provider.id,
      driverKind: provider.driver_kind,
      cwd: payload.cwd,
      ...(worktree ? { worktree } : {}),
      startPayload: adapterStartPayload,
      adapter,
      adapterSession,
      ...(localCapabilityLease ? { localCapabilityLease } : {}),
      mcpClients: mcpAttachments.clients,
      mcpServers: mcpAttachments.adapterAttachments,
      mcpToolsets: mcpAttachments.toolsets,
      ...(sessionSkillsDirectory ? {sessionSkillsDirectory} : {}),
      ...(payload.continuation_group_key ? {nativeBindingHash: nativeBindingHash(payload, provider, mcpAttachments.toolsets)} : {}),
    };
    if (adapter.nativeWork) this.#liveNativeWork.set(payload.session_id, new Set());
    return {session, discoveredTools: mcpAttachments.discoveredTools, activateEvents: () => {
      eventOwner = session;
      eventsActive = true;
      const events = bufferedEvents.map(event => this.#event(payload.session_id, event.turn_id, event.event_type, event.data, undefined, event.nativeWorkCustody));
      bufferedEvents.length = 0;
      return events;
    }};
  }

  detachToolServers(payload: ToolServersDetachPayload): Promise<HcpHarnessEventPayload[]> {
    return this.#serializeWorkspace(async () => {
      const session = this.#sessions.get(payload.session_id);
      if (!session) throw new HarnessSessionError("session_not_found", "MCP removal requires the active session owner.");
      if (session.policyControlState) throw new HarnessAdapterError("native_policy_control_unknown", "MCP removal cannot bypass an uncertain native policy control.");
      const profile = session.adapter.executionProfiles?.find(profile => profile.id === session.startPayload.execution_profile);
      if (profile?.mcp_detach !== "idle_session" || !session.adapter.detachNativeMcpServers)
        throw new HarnessAdapterError("native_mcp_detach_unsupported", "This execution owner does not advertise native MCP removal.");
      if (session.mcpDetachState) throw new HarnessAdapterError("native_mcp_detach_unknown", "An earlier MCP removal has an unresolved outcome.");
      const configured = session.startPayload.mcp_servers.map(server => server.name);
      if (!payload.names.length || payload.names.length > 128 || new Set(payload.names).size !== payload.names.length
        || payload.names.some(name => !configured.includes(name)))
        throw new HarnessAdapterError("native_mcp_detach_binding", "MCP removal requires distinct selected server names.");
      const work = this.#stateStore.nativeWorkState(payload.session_id);
      if (this.#runningTurns.has(payload.session_id) || this.#stateStore.getMcpReview(payload.session_id)
        || work?.closure_unconfirmed || session.nativeWorkClosureUnconfirmed || session.nativeWorkOwnerAvailable === false
        || Object.values(work?.items ?? {}).some(item => !isNativeWorkTerminal(item.status)))
        throw new HarnessAdapterError("native_mcp_detach_busy", "MCP removal requires an idle session without outstanding work or reviews.");
      const names = payload.names.filter(name => !session.detachedMcpNames?.has(name));
      if (!names.length) return [];
      const provider = this.#requireProvider(session.providerInstanceId, session.driverKind);
      if (nativeProviderHash(provider) !== session.inputFileScope.provider_binding_hash)
        throw new HarnessAdapterError("native_provider_binding", "The native MCP owner provider configuration changed.");
      if (!session.mcpClientsByName) {
        if (session.mcpClients.length !== configured.length) throw new HarnessAdapterError("native_mcp_detach_binding", "Selected MCP client ownership is incomplete.");
        session.mcpClientsByName = new Map(configured.map((name, index) => [name, session.mcpClients[index]!]));
      }
      session.mcpDetachState = "pending";
      let dispatched = false;
      const events: HcpHarnessEventPayload[] = [], cancellation = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const bounded = async <T>(operation: Promise<T>): Promise<T> => {
        try {return await Promise.race([operation, new Promise<never>((_, reject) => {timer = setTimeout(() => {
          cancellation.abort(); reject(new HarnessAdapterError("native_mcp_detach_unknown", "MCP removal did not settle within its deadline."));
        }, 30_000);})]);} finally {if (timer) clearTimeout(timer);}
      };
      try {
        await this.#assertWorkspaceAllowed(session.workspaceId, session.cwd);
        for (const name of names) events.push(this.#event(payload.session_id, undefined, "mcp.status.updated", {attachment: name, status: "detaching"}));
        dispatched = true;
        const result = z.object({source: z.literal("native"), detached: z.array(z.string()).max(128), remaining: z.array(z.string()).max(128)}).strict()
          .parse(await bounded(session.adapter.detachNativeMcpServers({sessionId: session.sessionId, names, signal: cancellation.signal})));
        const remaining = configured.filter(name => !session.detachedMcpNames?.has(name) && !names.includes(name));
        const same = (left: string[], right: string[]) => isDeepStrictEqual([...left].sort(), [...right].sort());
        if (this.#sessions.get(session.sessionId) !== session || this.#sessions.get(session.sessionId)?.nativeWorkOwnerAvailable === false
          || !same(result.detached, names) || !same(result.remaining, remaining))
          throw new HarnessAdapterError("native_mcp_detach_unknown", "Native MCP removal did not confirm the complete owned inventory.");
        // Authorization descriptors stay bound; effective dispatch is revoked for this owner.
        session.mcpToolsets = session.mcpToolsets.map(toolset => names.includes(toolset.name) ? {...toolset,
          callTool: async () => {throw new HarnessAdapterError("mcp_server_detached", "This native session's MCP server is detached.");}} : toolset);
        for (const name of names) {
          const client = session.mcpClientsByName.get(name)!;
          await bounded(client.close());
          session.mcpClients = session.mcpClients.filter(value => value !== client); session.mcpClientsByName.delete(name);
          (session.detachedMcpNames ??= new Set()).add(name);
          events.push(this.#event(payload.session_id, undefined, "mcp.status.updated", {attachment: name, status: "detached"}));
        }
        delete session.mcpDetachState; return events;
      } catch (failure) {
        cancellation.abort();
        const busy = failure instanceof HarnessAdapterError && failure.code === "native_mcp_detach_busy";
        if (!dispatched || busy) delete session.mcpDetachState;
        else session.mcpDetachState = "unknown";
        for (const name of names) try {this.#event(payload.session_id, undefined, "mcp.status.updated", {attachment: name, status: busy ? "detach_refused" : "detach_unknown"});} catch {}
        throw failure;
      }
    });
  }

  sendTurn(
    payload: HcpTurnSendPayload,
    onEvent?: (event: HcpHarnessEventPayload) => void,
  ): Promise<HcpHarnessEventPayload[]> {
    const session: HarnessSession | undefined = this.#sessions.get(payload.session_id);
    if (!session) {
      throw new HarnessSessionError("session_not_found", `Session '${payload.session_id}' is not active.`);
    }
    this.#assertAuthenticationNotRevoked(session);
    if (session.mcpDetachState) throw new HarnessAdapterError("native_mcp_detach_unknown", "New prompts require confirmed MCP configuration and cleanup.");
    if (session.policyControlState) throw new HarnessAdapterError("native_policy_control_unknown", "New prompts require confirmed native policy configuration.");
    if (session.startPayload.continuation_group_key && this.#stateStore.getNativeConversation(session.startPayload.continuation_group_key)?.policy_controls?.some(receipt => receipt.phase === "pending"))
      throw new HarnessAdapterError("native_policy_control_unknown", "New prompts cannot bypass a retained uncertain native policy control.");
    if (session.startPayload.continuation_group_key && this.#stateStore.getNativeConversation(session.startPayload.continuation_group_key)?.goal_controls?.some(receipt => receipt.phase === "pending"))
      throw new HarnessAdapterError("native_goal_control_unknown", "New prompts cannot bypass an uncertain native goal mutation.");
    if (unresolvedNativeAdmissions(this.#stateStore.nativeWorkState(payload.session_id)) && !this.#runningTurns.has(payload.session_id))
      throw new HarnessAdapterError("native_execution_unknown", "New prompts cannot bypass an unresolved native execution or goal admission.");
    if (payload.goal && session.adapter.executionProfiles?.find(profile => profile.id === session.startPayload.execution_profile)?.native_goals !== true)
      throw new HarnessAdapterError("native_goal_unsupported", "This execution profile does not advertise native goal ownership.");

    const turnIds: Set<string> = this.#turnIdsBySession.get(payload.session_id) ?? new Set<string>();
    if (this.#runningTurns.has(payload.session_id))
      throw new HarnessSessionError("turn_in_progress", "This session already has an admitted root turn.");
    if (turnIds.has(payload.turn_id)) {
      throw new HarnessSessionError(
        "turn_exists",
        `Turn '${payload.turn_id}' already exists in session '${payload.session_id}'.`,
      );
    }
    session.cancelRequested = false;
    turnIds.add(payload.turn_id);
    this.#turnIdsBySession.set(payload.session_id, turnIds);
    return this.#runTurn(payload, session, onEvent);
  }

  async respondToMcpReview(response: HcpApprovalResponsePayload, onEvent: (event: HcpHarnessEventPayload) => void): Promise<
    {kind: "live"} | {kind: "resumed"; completion: Promise<HcpHarnessEventPayload[]>}
  > {
    this.#assertAuthenticationNotRevoked(this.#sessions.get(response.session_id));
    const native = [this.#nativeInteractions.get(response.session_id), this.#sessionInteractions.get(response.session_id)].find(owner => owner?.owns(response.request_id));
    if (native?.owns(response.request_id)) {native.respondApproval(response); return {kind: "live"};}
    const retainedOwner = this.#stateStore.getMcpReview(response.session_id);
    const live = retainedOwner?.native_work_id ? this.#mcpWorkReviews.get(response.session_id)?.get(retainedOwner.native_work_id)
      : this.#mcpReviews.get(response.session_id);
    if (live) {live.decide(response); return {kind: "live"};}
    const retained = this.#stateStore.getMcpReview(response.session_id);
    if (retained?.native_work_id) throw new HarnessAdapterError("native_work_callback_lost", "No live native work MCP owner exists; callbacks cannot be resumed through a root turn.");
    if (!retained || retained.turn.turn_id !== response.turn_id) {
      throw new HarnessAdapterError("mcp_review_unavailable", "No durable MCP review belongs to this turn.");
    }
    const reviewer = new HarnessMcpReview(this.#stateStore, retained.start, retained.turn, onEvent);
    reviewer.validateDecision(response);
    return this.#resumeMcpOperation(retained, reviewer, () => reviewer.decide(response), onEvent);
  }

  async respondToMcpInput(response: HcpInputResponsePayload, onEvent: (event: HcpHarnessEventPayload) => void): Promise<
    {kind: "live"} | {kind: "resumed"; completion: Promise<HcpHarnessEventPayload[]>}
  > {
    this.#assertAuthenticationNotRevoked(this.#sessions.get(response.session_id));
    const native = [this.#nativeInteractions.get(response.session_id), this.#sessionInteractions.get(response.session_id)].find(owner => owner?.owns(response.request_id));
    if (native?.owns(response.request_id)) {native.respondInput(response); return {kind: "live"};}
    if (response.request_scope === "session") throw new HarnessAdapterError("native_input_unavailable", "No live native session input owner exists; callbacks cannot be replayed.");
    const retainedOwner = this.#stateStore.getMcpReview(response.session_id);
    const live = retainedOwner?.native_work_id ? this.#mcpWorkReviews.get(response.session_id)?.get(retainedOwner.native_work_id)
      : this.#mcpReviews.get(response.session_id);
    if (live) {live.respondToInput(response); return {kind: "live"};}
    const retained = this.#stateStore.getMcpReview(response.session_id);
    if (retained?.native_work_id) throw new HarnessAdapterError("native_work_callback_lost", "No live native work MCP owner exists; callbacks cannot be resumed through a root turn.");
    if (!retained || retained.turn.turn_id !== response.turn_id || retained.outcome.phase !== "input_waiting") {
      throw new HarnessAdapterError("mcp_input_unavailable", "No waiting MCP input belongs to this turn; dispatched input is not replayed.");
    }
    const owner = new HarnessMcpReview(this.#stateStore, retained.start, retained.turn, onEvent);
    owner.validateInputResponse(response);
    return this.#resumeMcpOperation(retained, owner, () => owner.respondToInput(response), onEvent);
  }

  async #resumeMcpOperation(retained: PersistedMcpReview, owner: HarnessMcpReview,
    decide: () => PersistedMcpReview, onEvent: (event: HcpHarnessEventPayload) => void,
  ): Promise<{kind: "resumed"; completion: Promise<HcpHarnessEventPayload[]>}> {
    const sessionId = retained.start.session_id;
    if (!this.#adapterRegistry.require(retained.start.driver_kind).durableMcpContinuation) {
      throw new HarnessAdapterError("mcp_continuation_unavailable", "This adapter does not support durable MCP continuation.");
    }
    if (this.#mcpResumes.has(sessionId)) throw new HarnessAdapterError("mcp_resume_pending", "The MCP operation is already resuming.");
    this.#mcpResumes.add(sessionId);
    try {
      await this.#requireStartAuthentication(retained.start);
      const {session, activateEvents} = await this.#prepareSession(retained.start);
      let decided: PersistedMcpReview;
      try {decided = decide();} catch (error: unknown) {
        await cleanupAdapterSessionStartFailure(session.adapter, sessionId, session.mcpClients, "mcp_resume_failed", error);
        throw error;
      }
      this.#sessions.set(session.sessionId, session);
      this.#turnIdsBySession.set(session.sessionId, new Set([retained.turn.turn_id]));
      this.#mcpReviews.set(session.sessionId, owner);
      for (const event of activateEvents()) onEvent(event);
      return {kind: "resumed", completion: this.#continueMcpReview(session, retained, decided, owner, onEvent)};
    } catch (error: unknown) {
      throw error instanceof SessionStartCleanedError ? error.originalError : error;
    } finally {this.#mcpResumes.delete(sessionId);}
  }

  async recoverMcpReviews(onEvent: (event: HcpHarnessEventPayload) => void,
    watchTurn: (completion: Promise<HcpHarnessEventPayload[]>, sessionId: string, turnId: string) => void): Promise<void> {
    if (this.#restoredMcpReviews) return;
    this.#restoredMcpReviews = true;

    for (const review of this.#stateStore.pendingMcpReviews()) {
      if (review.native_work_id) {
        if (this.#mcpWorkReviews.get(review.start.session_id)?.has(review.native_work_id)) continue;
        const phase = review.outcome;
        const input = phase.phase === "input_waiting" || phase.phase === "input_resuming";
        const requestId = "input_request_id" in phase ? phase.input_request_id : review.request_id;
        const lost = this.#event(review.start.session_id, review.turn.turn_id, "native.request.lost", {
          request_id: requestId, session_id: review.start.session_id, turn_id: review.turn.turn_id,
          native_work_id: review.native_work_id, request_kind: input ? "input" : "approval", reason: "owner_closed", lost_at: new Date().toISOString(),
          ...(review.native_request ? {native_request: structuredClone(review.native_request)} : {}),
        });
        onEvent(lost);
        // Preserve the receipt, including possible dispatched effects. Never recreate a child callback or replay its root.
        continue;
      }
      const last = this.#lastSavedEvent(review.start.session_id);
      if (this.#stateStore.hasSessionExit(review.start.session_id)) {
        this.#stateStore.clearMcpReview(review.start.session_id, review.request_id);
        continue;
      }
      if (last && terminalTurnEvents.has(last.event_type)) {
        for (const event of this.#retireSavedReview(review, {kind: "closed"})) onEvent(event);
        continue;
      }
      if (this.#sessions.has(review.start.session_id) || review.outcome.phase === "waiting" || review.outcome.phase === "input_waiting" || review.outcome.phase === "review_waiting") continue;
      if (review.outcome.phase === "dispatching" || review.outcome.phase === "input_resuming" || review.outcome.phase === "review_resuming" || review.outcome.phase === "expiry_resuming") {
        for (const event of this.#retireSavedReview(review, {kind: "failed", code: "mcp_review_outcome_unknown",
          message: "The reviewed call may have dispatched before the runner stopped; automatic retry is forbidden."})) onEvent(event);
        continue;
      }
      try {
        const resolution = review.outcome.phase === "expiry_completed"
          ? await this.#resumeMcpOperation(review, new HarnessMcpReview(this.#stateStore, review.start, review.turn, onEvent), () => review, onEvent)
          : await this.respondToMcpReview({session_id: review.start.session_id, turn_id: review.turn.turn_id,
          request_id: review.request_id, action_hash: review.action_hash, actor_id: review.outcome.actor_id,
          decision: review.outcome.phase === "declined" ? "decline" : "accept"}, onEvent);
        if (resolution.kind === "resumed") watchTurn(resolution.completion, review.start.session_id, review.turn.turn_id);
      } catch (error: unknown) {
        for (const event of this.#retireSavedReview(review, {kind: "failed", code: "mcp_review_recovery_failed",
          message: error instanceof Error ? error.message : "MCP continuation could not resume."})) onEvent(event);
      }
    }
  }

  /**
   * Records the end an earlier runner process never recorded for a session it left open: its
   * agent stopped with that process, so an unfinished turn fails and the session exits. Runs only
   * when the control plane asks about the session (snapshot, stop or cancel), so it reports only
   * sessions that control plane still owns. A session kept for a saved MCP review stays with that
   * review's recovery.
   */
  #retireInheritedSession(sessionId: string): HcpHarnessEventPayload[] | undefined {
    if (!this.#inheritedOpenSessions.delete(sessionId) || this.#sessions.has(sessionId)
      || this.#stateStore.hasSessionExit(sessionId) || this.#stateStore.getMcpReview(sessionId)) return undefined;
    let openTurnId: string | undefined;
    for (const event of this.#stateStore.retainedEvents(sessionId)) {
      if (!event.turn_id) continue;
      openTurnId = terminalTurnEvents.has(event.event_type) ? undefined : event.turn_id;
    }
    const sequence = this.#stateStore.nextEventSequence(sessionId);
    const createdAt = new Date().toISOString();
    const events: HcpHarnessEventPayload[] = [];
    if (openTurnId) events.push({session_id: sessionId, turn_id: openTurnId, sequence, created_at: createdAt, event_type: "turn.failed",
      data: {status: "failed", final_output: {exit_reason: "runner_restarted"},
        error: {code: "runner_restarted", message: "The runner stopped before this turn finished, and the coding agent stopped with it.", retryable: false}}});
    events.push({session_id: sessionId, sequence: sequence + events.length, created_at: createdAt, event_type: "session.exited",
      data: {reason: "runner_restarted"}});
    for (const event of events) this.#stateStore.appendEvent(event);
    return events;
  }

  #lastSavedEvent(sessionId: string): HcpHarnessEventPayload | undefined {
    const lastSequence = this.#stateStore.nextEventSequence(sessionId) - 1;
    return this.#stateStore.replayEventsAfter(sessionId, lastSequence - 1)?.[0];
  }

  #retireSavedReview(review: PersistedMcpReview, outcome: {kind: "closed"} | {kind: "cancelled"} | {kind: "failed"; code: string; message: string}): HcpHarnessEventPayload[] {
    const sessionId = review.start.session_id;
    const sequence = this.#stateStore.nextEventSequence(sessionId);
    const createdAt = new Date().toISOString();
    const events: HcpHarnessEventPayload[] = [];
    if (outcome.kind !== "closed") events.push({session_id: sessionId, turn_id: review.turn.turn_id, sequence,
      created_at: createdAt, event_type: outcome.kind === "cancelled" ? "turn.cancelled" : "turn.failed",
      data: outcome.kind === "cancelled" ? {status: "cancelled", final_output: {exit_reason: "cancel_requested"}}
        : {status: "failed", final_output: {exit_reason: outcome.code}, error: {code: outcome.code, message: outcome.message, retryable: false}}});
    events.push({session_id: sessionId, sequence: sequence + events.length, created_at: createdAt, event_type: "session.exited",
      data: {provider_instance_id: review.start.provider_instance_id, reason: outcome.kind}});
    this.#stateStore.clearMcpReview(sessionId, review.request_id, events);
    return events;
  }

  async #continueMcpReview(session: HarnessSession, previous: PersistedMcpReview, decided: PersistedMcpReview,
    reviewer: HarnessMcpReview, onEvent: (event: HcpHarnessEventPayload) => void): Promise<HcpHarnessEventPayload[]> {
    try {
    if (session.cancelRequested) return [];
    const action = mcpReviewActionSchema.parse(JSON.parse(decided.action_json));
    let outcome: HarnessMcpContinuation["outcome"];
    if (decided.outcome.phase === "declined") outcome = {kind: "declined"};
    else if (decided.outcome.phase === "completed" || decided.outcome.phase === "expiry_completed") {
      outcome = {kind: "completed", result: mcpToolCallResultSchema.parse(JSON.parse(decided.outcome.result_json))};
    } else if ((decided.outcome.phase === "dispatching" && previous.outcome.phase === "waiting") ||
        (decided.outcome.phase === "input_resuming" && previous.outcome.phase === "input_waiting") ||
        (decided.outcome.phase === "review_resuming" && previous.outcome.phase === "review_waiting")) {
      const toolset = session.mcpToolsets.find(item => item.name === action.attachment_name);
      if (!toolset || !toolset.tools.some(tool => tool.name === action.tool_name)) {
        throw new HarnessAdapterError("mcp_review_selection_changed", "The reviewed tool is no longer selected.");
      }
      const grant = decided.outcome.phase === "dispatching" || decided.outcome.review_actor_id !== undefined
        ? {request_id: decided.request_id, action_json: decided.action_json} : undefined;
      const result = await reviewer.invoke({attachment_name: action.attachment_name, tool_name: action.tool_name,
        arguments: action.arguments, native_thread_id: decided.native_thread_id, native_turn_id: decided.native_turn_id,
        native_call_id: decided.native_call_id, ...(decided.native_request ? {native_request: structuredClone(decided.native_request)} : {})}, toolset.callTool.bind(toolset), new AbortController().signal, grant,
        decided.outcome.phase === "input_resuming" || decided.outcome.phase === "review_resuming" ? decided.outcome.reply : undefined);
      outcome = {kind: "completed", result};
    } else {
      throw new HarnessAdapterError("mcp_review_outcome_unknown", "The reviewed call may already have dispatched; automatic retry is forbidden.");
    }
    if (session.cancelRequested) return [];
    return await this.#runTurn(decided.turn, session, onEvent, {native_thread_id: decided.native_thread_id,
      request_id: decided.request_id, attachment_name: action.attachment_name, tool_name: action.tool_name, arguments: action.arguments, outcome});
    } catch (error: unknown) {
      if (session.cancelRequested) return [];
      throw error;
    }
  }

  async #runTurn(
    payload: HcpTurnSendPayload,
    session: HarnessSession,
    onEvent: ((event: HcpHarnessEventPayload) => void) | undefined,
    continuation?: HarnessMcpContinuation,
  ): Promise<HcpHarnessEventPayload[]> {
    if (session.policyControlState) throw new HarnessAdapterError("native_policy_control_unknown", "A native policy control owns the execution admission slot.");
    if (this.#runningTurns.has(payload.session_id)) throw new HarnessSessionError("turn_in_progress", "This session already has an admitted root turn.");
    this.#runningTurns.set(payload.session_id, payload.turn_id);
    try {
    await Promise.resolve();
    const binding = session.startPayload.required_authentication;
    if (binding) {
      session.authenticatingTurnId = payload.turn_id;
      const refusal = await this.#authentication.require(binding).then(() => undefined, (error: unknown) => {
        if (error instanceof ProviderAuthenticationError) return error;
        throw error;
      });
      // A stop during the proof already reported this turn.
      if (session.authenticatingTurnId !== payload.turn_id) return [];
      delete session.authenticatingTurnId;
      if (refusal) {
        // Recorded here, so it always precedes the exit of a session that this same observation retires.
        const failed = this.recordTurnFailure(payload.session_id, payload.turn_id, refusal);
        if (!onEvent) return [failed];
        onEvent(failed); return [];
      }
    }
    let nativeInput = payload.input;
    let contextInput: {source: "app"; delivery: "prompt_context"; message_count: number; byte_length: number; context_hash: string} | undefined;
    if (payload.context) {
      if (payload.action === "compact" || !session.adapter.promptContextInputs)
        throw new HarnessAdapterError("prompt_context_unsupported", "This execution path does not declare application-supplied prompt context.");
      const context = harnessPromptContextSchema.parse(payload.context);
      const encoded = JSON.stringify(context.messages.map(({role, content}) => ({role, content})));
      nativeInput = promptWithContext("supplied by the application", encoded, nativeInput);
      contextInput = {source: "app", delivery: "prompt_context", message_count: context.messages.length,
        byte_length: Buffer.byteLength(encoded, "utf8"), context_hash: createHash("sha256").update(encoded).digest("hex")};
    }
    if (payload.output_schema) {
      if (payload.action === "compact" || payload.mode === "plan" || !session.adapter.structuredOutput)
        throw new HarnessAdapterError("structured_output_unsupported", "This execution path does not declare native structured output.");
      harnessOutputSchemaSchema.parse(payload.output_schema);
    }
    if (payload.files?.length) {
      if (payload.action === "compact" || !session.adapter.fileContextInputs)
        throw new HarnessAdapterError("input_file_delivery_unsupported", "This execution path does not declare file-context input.");
      await this.#assertWorkspaceAllowed(session.workspaceId, session.cwd);
      if (nativeProviderHash(this.#requireProvider(session.providerInstanceId, session.driverKind)) !== session.inputFileScope.provider_binding_hash)
        throw new HarnessAdapterError("input_file_binding_changed", "The original input-file provider identity changed.");
      nativeInput += this.#inputFileStore().materialize(session.inputFileScope, payload.files);
    }
    let inputFileImages: NonNullable<import("./adapters/types.js").HarnessAdapterTurnInput["inputFileImages"]> | undefined;
    if (payload.image_files?.length) {
      if (payload.action === "compact" || !session.adapter.ownedImageInputs)
        throw new HarnessAdapterError("owned_image_input_unsupported", "This execution path does not declare owned native image input.");
      await this.#assertWorkspaceAllowed(session.workspaceId, session.cwd);
      if (nativeProviderHash(this.#requireProvider(session.providerInstanceId, session.driverKind)) !== session.inputFileScope.provider_binding_hash)
        throw new HarnessAdapterError("input_file_binding_changed", "The original owned-image provider identity changed.");
      inputFileImages = this.#inputFileStore().nativeImages(session.inputFileScope, payload.image_files);
    }
    const events: HcpHarnessEventPayload[] = [];
    if (!continuation) {
      const startedEvent: HcpHarnessEventPayload = this.#event(payload.session_id, payload.turn_id, "turn.started", {
      provider_instance_id: session.providerInstanceId,
      input_length: payload.input.length,
      model_selection: payload.model_selection ?? session.startPayload.model_selection,
    });
      if (onEvent) onEvent(startedEvent);
      else events.push(startedEvent);
    }
    if (session.cancelRequested) {
      const last = this.#lastSavedEvent(payload.session_id);
      if (last?.turn_id === payload.turn_id && terminalTurnEvents.has(last.event_type)) return events;
      const cancelled = this.#event(payload.session_id, payload.turn_id, "turn.cancelled", {status: "cancelled", final_output: {exit_reason: "cancel_requested"}});
      if (onEvent) onEvent(cancelled); else events.push(cancelled);
      return events;
    }

    let terminalEventType: string | undefined;
    const emitAdapterEvent = (adapterEvent: HarnessAdapterEvent): void => {
      if (adapterEvent.event_type === "turn.started") {
        return;
      }
      if (terminalTurnEvents.has(adapterEvent.event_type)) {
        terminalEventType = adapterEvent.event_type;
      }
      const event: HcpHarnessEventPayload = this.#event(
        payload.session_id,
        adapterEvent.turn_id ?? payload.turn_id,
        adapterEvent.event_type,
        adapterEvent.data,
      );
      if (onEvent) {
        onEvent(event);
      } else {
        events.push(event);
      }
    };
    const reviewer = session.adapter.durableMcpContinuation ? new HarnessMcpReview(this.#stateStore, session.startPayload, payload, event => {
      if (onEvent) onEvent(event); else events.push(event);
    }) : undefined;
    if (reviewer) this.#mcpReviews.set(payload.session_id, reviewer);
    let dispatch = this.#mcpDispatch.get(payload.session_id);
    if (!dispatch) {
      dispatch = new HarnessMcpDispatchQueue(() => {
        if (this.#sessions.get(payload.session_id) !== session || session.nativeWorkOwnerAvailable === false)
          throw new HarnessAdapterError("mcp_dispatch_owner_lost", "The MCP session owner is unavailable.");
        const retained = this.#stateStore.getMcpReview(payload.session_id);
        if (retained && !["completed", "expiry_completed", "declined"].includes(retained.outcome.phase))
          throw new HarnessAdapterError("mcp_review_pending", "A retained MCP operation has an unresolved outcome; dispatch is fenced.");
      });
      this.#mcpDispatch.set(payload.session_id, dispatch);
    }
    if (contextInput && !continuation) {
      const prepared = this.#event(payload.session_id, payload.turn_id, "context.input.prepared", contextInput);
      if (onEvent) onEvent(prepared); else events.push(prepared);
    }
    const nativeAdmissions = new Map<string, {reference: string; execution?: string; goal?: string}>();
    const nativeGoals = new Set<string>();
    const assertExecutionOwner = (observedGoalPhase = false) => {
      if (this.#sessions.get(payload.session_id) !== session || session.nativeWorkOwnerAvailable === false && !(observedGoalPhase && session.nativeWorkStopping)
        || session.cancelRequested && !observedGoalPhase
        || nativeProviderHash(this.#requireProvider(session.providerInstanceId, session.driverKind)) !== session.inputFileScope.provider_binding_hash)
        throw new HarnessAdapterError("native_execution_owner_unavailable", "Native execution admission requires its original live owner.");
    };
    const adapterEvents: HarnessAdapterEvent[] = await session.adapter.sendTurn({
      beginNativeGoal: (nativeReference, requested, resume) => {
        assertExecutionOwner();
        const goal = harnessNativeGoalRequestSchema.parse(requested);
        if (!payload.goal || !isDeepStrictEqual(goal, payload.goal)
          || session.adapter.executionProfiles?.find(profile => profile.id === session.startPayload.execution_profile)?.native_goals !== true)
          throw new HarnessAdapterError("native_goal_unsupported", "Native job admission requires this turn's explicit supported goal request.");
        const reference = z.string().min(1).max(512).parse(nativeReference);
        if (reference !== (session.adapterSession.native_work_root_reference ?? session.adapterSession.native_thread_id))
          throw new HarnessAdapterError("native_goal_binding", "Native goal admission must belong to the confirmed root conversation.");
        const state = this.#stateStore.nativeWorkState(payload.session_id);
        if (!state) throw new HarnessAdapterError("native_goal_fence_missing", "Native goals require a durable execution ledger.");
        const observation = resume && harnessNativeGoalObservationSchema.parse(resume);
        if (goal.action === "resume" && (!observation || observation.native_reference !== reference
          || observation.native_created_at !== goal.expected_native_created_at || ["active", "complete"].includes(observation.status))
          || goal.action === "start" && observation)
          throw new HarnessAdapterError("native_goal_binding", "Resume admission requires exact inactive native generation metadata.");
        const objective = goal.action === "start" ? goal.objective : observation!.objective;
        const budget = goal.action === "start" ? goal.token_budget : observation!.token_budget;
        const admission = randomUUID();
        this.#stateStore.saveNativeWorkState(payload.session_id, {...state, goals: [...(state.goals ?? []), {
          admission_id: admission, origin_turn_id: payload.turn_id, native_reference: reference, objective,
          ...(budget !== undefined ? {token_budget: budget} : {}),
          ...(goal.action === "resume" ? {expected_native_created_at: goal.expected_native_created_at} : {}), phase: "pending"}]});
        nativeGoals.add(admission);
        return admission;
      },
      confirmNativeGoal: input => {
        const goal = harnessNativeGoalRecordSchema.parse(input);
        // An already-dispatched job's pause/creation ACK can race app cancellation.
        // Preserve exact native evidence without admitting any new autonomous phase.
        if (this.#sessions.get(payload.session_id) !== session || session.nativeWorkOwnerAvailable === false && !session.nativeWorkStopping
          || nativeProviderHash(this.#requireProvider(session.providerInstanceId, session.driverKind)) !== session.inputFileScope.provider_binding_hash)
          throw new HarnessAdapterError("native_goal_owner_unavailable", "The original native goal owner is no longer available.");
        const state = this.#stateStore.nativeWorkState(payload.session_id);
        const admission = state?.goals?.find(value => value.admission_id === goal.admission_id);
        if (!state || !admission || !nativeGoals.has(goal.admission_id) || admission.origin_turn_id !== payload.turn_id
          || goal.origin_turn_id !== payload.turn_id || admission.native_reference !== goal.native_reference
          || admission.objective !== goal.objective || admission.token_budget !== goal.token_budget)
          throw new HarnessAdapterError("native_goal_binding", "Native goal evidence changed its durable admission.");
        if (isDeepStrictEqual(admission.snapshot, goal)) return;
        admission.phase = "confirmed"; admission.snapshot = goal;
        const event = this.#event(payload.session_id, payload.turn_id, "native.goal.updated", {...goal}, state);
        if (onEvent) onEvent(event); else events.push(event);
      },
      beginNativeExecution: (nativeReference, goalAdmissionId, observedGoalPhase) => {
        assertExecutionOwner(Boolean(observedGoalPhase && goalAdmissionId));
        const reference = z.string().min(1).max(512).parse(nativeReference);
        const root = session.adapterSession.native_work_root_reference ?? session.adapterSession.native_thread_id;
        if (!root || root !== reference)
          throw new HarnessAdapterError("native_execution_binding", "Native dispatch must belong to the confirmed root conversation.");
        const admission = randomUUID();
        const workState = this.#stateStore.nativeWorkState(payload.session_id);
        if (goalAdmissionId && (!nativeGoals.has(goalAdmissionId) || !workState?.goals?.some(goal => goal.admission_id === goalAdmissionId
          && goal.phase === "confirmed" && goal.origin_turn_id === payload.turn_id && goal.native_reference === reference)))
          throw new HarnessAdapterError("native_goal_binding", "Autonomous native phases require this live turn's confirmed goal admission.");
        if (workState) this.#stateStore.saveNativeWorkState(payload.session_id, {...workState,
          root_executions: [...(workState.root_executions ?? []), {admission_id: admission, origin_turn_id: payload.turn_id, native_reference: reference,
            ...(session.adapter.executionProfiles?.find(profile => profile.id === session.startPayload.execution_profile)?.native_execution_outcomes
              ? {requires_terminal_proof: true as const} : {}),
            ...(goalAdmissionId ? {goal_admission_id: goalAdmissionId} : {})}]});
        nativeAdmissions.set(admission, {reference, ...(goalAdmissionId ? {goal: goalAdmissionId} : {})});
        return admission;
      },
      confirmNativeExecution: (admission, nativeExecutionReference) => {
        const pending = nativeAdmissions.get(admission);
        const execution = z.string().min(1).max(512).parse(nativeExecutionReference);
        if (!pending || pending.execution && pending.execution !== execution)
          throw new HarnessAdapterError("native_execution_binding", "Native acknowledgement changed its dispatch admission.");
        if (pending.execution === execution) return;
        assertExecutionOwner(true);
        const workState = this.#stateStore.nativeWorkState(payload.session_id);
        const eventData = {source: "native" as const, scope: "root" as const, admission_id: admission,
          native_reference: pending.reference, native_execution_reference: execution, ...(pending.goal ? {goal_admission_id: pending.goal} : {})};
        if (workState) {
          const retained = workState.root_executions?.find(value => value.admission_id === admission);
          if (!retained || retained.native_reference !== pending.reference || retained.origin_turn_id !== payload.turn_id)
            throw new HarnessAdapterError("native_execution_fence_missing", "The native dispatch admission was not retained.");
          retained.native_execution_reference = execution;
          const event = this.#event(payload.session_id, payload.turn_id, "native.execution.admitted", eventData, workState);
          if (onEvent) onEvent(event); else events.push(event);
        } else emitAdapterEvent({event_type: "native.execution.admitted", turn_id: payload.turn_id, data: eventData});
        pending.execution = execution;
      },
      completeNativeExecution: (admission, status, output) => {
        const pending = nativeAdmissions.get(admission);
        if (!pending?.execution) throw new HarnessAdapterError("native_execution_binding", "Native completion requires this turn's acknowledged phase admission.");
        assertExecutionOwner(true);
        const workState = this.#stateStore.nativeWorkState(payload.session_id);
        const eventData = {source: "native" as const, scope: "root" as const, admission_id: admission,
          native_reference: pending.reference, native_execution_reference: pending.execution, status,
          ...(pending.goal ? {goal_admission_id: pending.goal} : {}), ...(output ? {final_output: output} : {})};
        if (workState) {
          const retained = workState.root_executions?.find(value => value.admission_id === admission);
          if (!retained || retained.native_execution_reference !== pending.execution || retained.origin_turn_id !== payload.turn_id
            || retained.goal_admission_id !== pending.goal || retained.phase_status && retained.phase_status !== status)
            throw new HarnessAdapterError("native_execution_binding", "Native completion changed its original phase admission.");
          if (retained.phase_status === status) return;
          retained.phase_status = status;
          const event = this.#event(payload.session_id, payload.turn_id, "native.execution.completed", eventData, workState);
          if (onEvent) onEvent(event); else events.push(event);
        } else emitAdapterEvent({event_type: "native.execution.completed", turn_id: payload.turn_id, data: eventData});
      },
      payload: {...payload, input: nativeInput},
      ...(inputFileImages ? {inputFileImages} : {}),
      session: session.adapterSession,
      startPayload: session.startPayload,
      ...(session.sessionSkillsDirectory ? {sessionSkillsDirectory: session.sessionSkillsDirectory} : {}),
      provider: this.#requireProvider(session.providerInstanceId, session.driverKind),
      mcpServers: session.mcpServers,
      mcpToolsets: session.mcpToolsets,
      dispatchMcp: dispatch.dispatch,
      ...(reviewer ? {reviewMcpTool: reviewer} : {}),
      ...(session.adapter.nativeWork && session.adapter.durableMcpContinuation ? {reviewNativeWorkMcp: (workId: string) => {
        const work = this.#stateStore.nativeWorkState(payload.session_id)?.items[workId];
      if (this.#sessions.get(payload.session_id) !== session || session.nativeWorkOwnerAvailable === false
          || !this.#liveNativeWork.get(payload.session_id)?.has(workId) || !work || isNativeWorkTerminal(work.status)
          || work.origin_turn_id !== payload.turn_id)
          throw new HarnessAdapterError("native_work_request_binding", "Native work MCP review requires its confirmed live work and original root.");
        let owners = this.#mcpWorkReviews.get(payload.session_id);
        if (!owners) {owners = new Map(); this.#mcpWorkReviews.set(payload.session_id, owners);}
        let owner = owners.get(workId);
        if (!owner) {
          if (owners.size >= 128) throw new HarnessAdapterError("native_work_request_limit", "Native work MCP review exceeded its bounded ownership registry.");
          owner = new HarnessMcpReview(this.#stateStore, session.startPayload, payload, event => this.#publishPersistedEvent(event), workId);
          owners.set(workId, owner);
        }
        return owner;
      }} : {}),
      ...(continuation ? {mcpContinuation: continuation} : {}),
      registerNativeInteractions: owner => {
        if (owner) this.#nativeInteractions.set(payload.session_id, owner);
        else this.#nativeInteractions.delete(payload.session_id);
      },
      registerActiveTurnControls: controls => {
        if (controls) this.#activeTurnControls.set(payload.session_id, {turnId: payload.turn_id, controls});
        else if (this.#activeTurnControls.get(payload.session_id)?.turnId === payload.turn_id)
          this.#activeTurnControls.delete(payload.session_id);
      },
      publishContent: value => this.#contentStore.publish({session_id: session.sessionId, provider_instance_id: session.providerInstanceId,
        provider_binding_hash: nativeProviderHash(this.#requireProvider(session.providerInstanceId, session.driverKind)), workspace_id: session.workspaceId, cwd: session.cwd}, value),
      ...(session.startPayload.continuation_group_key ? {persistNativeThread: (threadId: string) => {
        const previous = this.#stateStore.getNativeConversation(session.startPayload.continuation_group_key!);
        this.#stateStore.saveNativeConversation(session.startPayload.continuation_group_key!, {
          ...(previous?.rollback ? {rollback: previous.rollback} : {}),
          ...(previous?.fork ? {fork: previous.fork} : {}),
          ...(previous?.injections ? {injections: previous.injections} : {}),
          ...(previous?.configuration_transitions ? {configuration_transitions: previous.configuration_transitions} : {}),
          ...(previous?.feedback_submissions ? {feedback_submissions: previous.feedback_submissions} : {}),
          ...(previous?.goal_controls ? {goal_controls: previous.goal_controls} : {}),
          ...(previous?.policy_controls ? {policy_controls: previous.policy_controls} : {}),
          ...(previous?.history_replacement ? {history_replacement: previous.history_replacement} : {}),
          configuration_authority_hash: nativeConfigurationAuthorityHash(session.startPayload, this.#requireProvider(session.providerInstanceId, session.driverKind),
            validateConfigurationInheritance(session.startPayload, session.adapter.configurationInheritance, session.adapter.configurationInheritanceOptions)),
          configuration_base_hash: nativeConfigurationBaseHash(session.startPayload, this.#requireProvider(session.providerInstanceId, session.driverKind), session.mcpToolsets,
            validateConfigurationInheritance(session.startPayload, session.adapter.configurationInheritance, session.adapter.configurationInheritanceOptions)),
          native_thread_id: threadId, binding_hash: session.nativeBindingHash!, updated_at: new Date().toISOString(),
          approval_policy: session.startPayload.approval_policy,
          ...(session.startPayload.approval_options ? {approval_options: structuredClone(session.startPayload.approval_options)} : {}),
          ...(session.startPayload.approval_reviewer ? {approval_reviewer: session.startPayload.approval_reviewer} : {}),
          last_session_id: session.sessionId, provider_instance_id: session.providerInstanceId, workspace_id: session.workspaceId, cwd: session.cwd,
          provider_binding_hash: nativeProviderHash(this.#requireProvider(session.providerInstanceId, session.driverKind)),
          ...(session.startPayload.required_authentication ? {provider_authentication: session.startPayload.required_authentication} : {}),
        });
      }} : {}),
      // Opaque public references would need projection inside the durable replacement proof.
      ...(session.startPayload.continuation_group_key && !session.adapter.publicNativeReference ? {replaceNativeHistory: (failure, open) =>
        this.#replaceNativeHistory(session, payload.turn_id, failure, open, event => {if (onEvent) onEvent(event); else events.push(event);})} : {}),
      emitEvent: emitAdapterEvent,
    }).finally(() => {
      if (this.#activeTurnControls.get(payload.session_id)?.turnId === payload.turn_id)
        this.#activeTurnControls.delete(payload.session_id);
    });
    for (const adapterEvent of adapterEvents) {
      emitAdapterEvent(adapterEvent);
    }

    if (terminalEventType && session.worktree && this.#sessions.get(payload.session_id) === session) {
      const observed = await this.#observeWorktree(payload.session_id, session.worktree);
      if (onEvent) onEvent(observed);
      else events.push(observed);
    }
    if (terminalEventType) await this.#recordAudit({
      event: terminalEventType,
      session_id: payload.session_id,
      turn_id: payload.turn_id,
      provider_instance_id: session.providerInstanceId,
      workspace_id: session.workspaceId,
      data: {
        input_length: payload.input.length,
      },
    });
    return events;
    } finally {
      if (this.#runningTurns.get(payload.session_id) === payload.turn_id) this.#runningTurns.delete(payload.session_id);
    }
  }

  recordTurnFailure(sessionId: string, turnId: string, error: unknown): HcpHarnessEventPayload {
    const message: string = error instanceof Error ? error.message : "Harness turn failed.";
    const code: string =
      error instanceof HarnessSessionError || error instanceof HarnessAdapterError ? error.code : "harness_turn_failed";
    return this.#event(sessionId, turnId, "turn.failed", {
      status: "failed",
      final_output: { exit_reason: code },
      error: { code, message, retryable: false },
    });
  }

  async cancelTurn(sessionId: string, turnId: string): Promise<HcpHarnessEventPayload[]> {
    const startup = this.#startingSessions.get(sessionId);
    if (startup) {
      if (startup.firstTurnId !== undefined && startup.firstTurnId !== turnId) {
        throw new HarnessSessionError("turn_mismatch", "Cancellation targets another startup turn.");
      }
      startup.cancelled = true; return [];
    }
    const session: HarnessSession | undefined = this.#sessions.get(sessionId);
    if (!session) {
      const review = this.#stateStore.getMcpReview(sessionId);
      if (review?.turn.turn_id === turnId) return this.#retireSavedReview(review, {kind: "cancelled"});
      if (this.#stateStore.hasSessionExit(sessionId)) return [];
      const retired = this.#retireInheritedSession(sessionId);
      if (retired) return retired;
      throw new HarnessSessionError("session_not_found", `Session '${sessionId}' is not active.`);
    }

    const retained = this.#stateStore.getMcpReview(sessionId);
    if (this.#runningTurns.get(sessionId) !== turnId &&
        !(this.#mcpResumes.has(sessionId) && retained?.turn.turn_id === turnId && !retained.native_work_id)) return [];
    session.cancelRequested = true;
    const rootReview = this.#mcpReviews.get(sessionId);
    const graceful = session.nativeWorkOwnerAvailable === true;
    if (graceful) session.nativeWorkStopping = true;
    if (!graceful) rootReview?.interrupt();
    const adapterEvents: HarnessAdapterEvent[] = await session.adapter.cancelTurn({ sessionId, turnId });
    rootReview?.interrupt();
    const last = this.#lastSavedEvent(sessionId);
    if (adapterEvents.length === 0 && this.#mcpReviews.has(sessionId) &&
        (!last || !terminalTurnEvents.has(last.event_type))) {
      return [this.#event(sessionId, turnId, "turn.cancelled", {status: "cancelled", final_output: {exit_reason: "cancel_requested"}})];
    }
    return adapterEvents.map((event: HarnessAdapterEvent): HcpHarnessEventPayload =>
      this.#event(sessionId, event.turn_id ?? turnId, event.event_type, event.data),
    );
  }

  stopSession(
    sessionId: string,
    reason: string | undefined,
    options?: { cleanupWorktree?: boolean },
  ): Promise<HcpHarnessEventPayload[]> {
    const startup = this.#startingSessions.get(sessionId);
    if (startup) startup.cancelled = true;
    return this.#serializeWorkspace(() => this.#stopSession(sessionId, reason, options));
  }

  async #stopSession(
    sessionId: string,
    reason: string | undefined,
    options?: { cleanupWorktree?: boolean },
  ): Promise<HcpHarnessEventPayload[]> {
    const session: HarnessSession | undefined = this.#sessions.get(sessionId);
    if (!session) {
      const review = this.#stateStore.getMcpReview(sessionId);
      if (review) return this.#retireSavedReview(review, {kind: "cancelled"});
      if (this.#stateStore.hasSessionExit(sessionId)) return [];
      const retired = this.#retireInheritedSession(sessionId);
      if (retired) return retired;
      throw new HarnessSessionError("session_not_found", `Session '${sessionId}' is not active.`);
    }

    session.cancelRequested = true;
    // Nobody asked to cancel a turn the runner stops while shutting down; say so to the control plane.
    const exitReason = reason === RUNNER_SHUTDOWN_REASON ? "runner_shutdown" : "cancel_requested";
    const rootReview = this.#mcpReviews.get(sessionId);
    const graceful = session.nativeWorkOwnerAvailable === true;
    if (graceful) session.nativeWorkStopping = true;
    if (!graceful) rootReview?.interrupt();
    const events: HcpHarnessEventPayload[] = [];
    const first = session.startPayload.first_turn;
    if (first && !this.#turnIdsBySession.get(sessionId)?.has(first.turn_id)
        && this.#lastSavedEvent(sessionId)?.event_type !== "turn.cancelled") {
      events.push(this.#event(sessionId, first.turn_id, "turn.cancelled", {
        status: "cancelled", final_output: {exit_reason: exitReason},
      }));
    }
    if (session.authenticatingTurnId) {
      const turnId = session.authenticatingTurnId;
      delete session.authenticatingTurnId;
      events.push(session.authenticationRevoked
        ? this.recordTurnFailure(sessionId, turnId, new ProviderAuthenticationError("binding_changed", "The login this session is bound to changed."))
        : this.#event(sessionId, turnId, "turn.cancelled", {status: "cancelled", final_output: {exit_reason: exitReason}}));
    }
    session.nativeWorkOwnerAvailable = false;
    session.nativeWorkCancellation?.abort();
    const adapterEvents: HarnessAdapterEvent[] = await session.adapter.stopSession({ sessionId, ...(reason ? { reason } : {}) });
    rootReview?.interrupt();
    events.push(
      ...adapterEvents.map((event: HarnessAdapterEvent): HcpHarnessEventPayload =>
        this.#event(sessionId, event.turn_id, event.event_type,
          event.event_type === "turn.cancelled" && exitReason !== "cancel_requested"
            ? {...event.data, final_output: {...(event.data.final_output as Record<string, unknown> | undefined), exit_reason: exitReason}} : event.data),
      ),
    );
    const pendingWork = Object.values(this.#stateStore.nativeWorkState(sessionId)?.items ?? {}).filter(work => !isNativeWorkTerminal(work.status));
    if (pendingWork.length || session.nativeWorkClosureUnconfirmed || unresolvedNativeAdmissions(this.#stateStore.nativeWorkState(sessionId))
      || this.#stateStore.nativeWorkState(sessionId)?.closure_unconfirmed)
      throw new HarnessAdapterError("native_work_shutdown_unknown", "Native work closure is unconfirmed; the execution lease remains retained.");
    if (!session.startPayload.continuation_group_key) this.#inputFiles?.retire(session.inputFileScope);
    await this.#closeMcpClients(session);
    // The native process has stopped, so its session-only skills can go.
    if (session.sessionSkillsDirectory) await this.#sessionSkills.remove(session.sessionSkillsDirectory);
    if (session.localCapabilityLease) {
      this.#localCapabilities.revokeLease(session.localCapabilityLease.lease_id);
      events.push(
        this.#event(sessionId, undefined, "local_capability.lease.revoked", {
          lease_id: session.localCapabilityLease.lease_id,
          workspace_id: session.workspaceId,
          provider_instance_id: session.providerInstanceId,
          status: "revoked",
        }),
      );
    }
    if (session.worktree && (session.worktree.cleanup === "delete_on_exit" || options?.cleanupWorktree === true)) {
      await this.#worktrees.removeWorktree(session.worktree);
    }

    events.push(
      this.#event(sessionId, undefined, "session.exited", {
        provider_instance_id: session.providerInstanceId,
        reason: reason ?? "stopped",
        ...(session.adapter.executionProfiles?.find(profile => profile.id === session.startPayload.execution_profile)?.native_owner_closure === "owned_session"
          ? {native_owner_closed: true} : {}),
      }),
    );
    this.#sessions.delete(sessionId);
    this.#sessionInteractions.delete(sessionId);
    this.#liveNativeWork.delete(sessionId);
    this.#mcpReviews.delete(sessionId);
    for (const owner of this.#mcpWorkReviews.get(sessionId)?.values() ?? []) owner.interrupt();
    this.#mcpWorkReviews.delete(sessionId);
    this.#mcpDispatch.delete(sessionId);
    const review = this.#stateStore.getMcpReview(sessionId);
    if (review) this.#stateStore.clearMcpReview(sessionId, review.request_id);
    this.#turnIdsBySession.delete(sessionId);
    await this.#recordAudit({
      event: "session.exited",
      session_id: sessionId,
      provider_instance_id: session.providerInstanceId,
      workspace_id: session.workspaceId,
      data: {
        reason: reason ?? "stopped",
      },
    });
    return events;
  }

  #requireProvider(providerInstanceId: string, driverKind?: string): ProviderInstanceConfig {
    const provider: ProviderInstanceConfig | undefined = this.#config.provider_instances.find(
      (candidate: ProviderInstanceConfig): boolean => candidate.id === providerInstanceId,
    );
    if (!provider) {
      throw new HarnessSessionError("provider_not_found", `Provider '${providerInstanceId}' is not configured.`);
    }

    if (!provider.enabled) {
      throw new HarnessSessionError("provider_disabled", `Provider '${providerInstanceId}' is disabled.`);
    }

    if (driverKind !== undefined && provider.driver_kind !== driverKind) {
      throw new HarnessSessionError(
        "provider_driver_mismatch",
        `Provider '${providerInstanceId}' is configured for '${provider.driver_kind}', not '${driverKind}'.`,
      );
    }

    return provider;
  }

  async #observeWorktree(sessionId: string, worktree: PreparedWorktree): Promise<HcpHarnessEventPayload> {
    // Preflight describes the source checkout. Only the isolated folder can report the agent's HEAD.
    const git = await observeGitHead(worktree.worktreePath);
    return this.#event(sessionId, undefined, "extension.worktree.git", {fields: {
      ...(git?.branch ? {branch: git.branch} : {}),
      ...(git?.head_commit ? {head_commit: git.head_commit} : {}),
      ...(git?.dirty === undefined ? {} : {dirty: git.dirty}),
    }});
  }

  /**
   * Observes the selected workspace before any native startup and enforces the
   * caller's expectations. The result is evidence of the repository a session
   * starts from; a failed expectation refuses the start without native effects.
   */
  async #workspacePreflight(payload: HcpSessionStartPayload): Promise<WorkspacePreflightCompleted> {
    const expected = payload.workspace_preflight;
    if (expected && expected.workspace_id !== payload.workspace_id)
      throw new HarnessSessionError("workspace_preflight_invalid", "Workspace preflight must name the session workspace.");
    await this.#assertWorkspaceAllowed(payload.workspace_id, payload.cwd);
    const cwd = await realpathOrWorkspaceError(payload.cwd);
    const git = await detectWorkspaceGit(cwd);
    const failures: string[] = [];
    if (expected?.expected_git_remote !== undefined
      && (!git?.remote || normalizeGitRemote(git.remote) !== normalizeGitRemote(expected.expected_git_remote)))
      failures.push("its git remote does not match the expected repository");
    if (expected?.expected_root_commit !== undefined && git?.root_commit !== expected.expected_root_commit)
      failures.push("its root commit does not match the expected repository");
    if (expected?.expected_branch !== undefined && git?.branch !== expected.expected_branch)
      failures.push(`it is not on branch ${expected.expected_branch}`);
    // Unknown worktree state cannot satisfy a clean-worktree requirement.
    if (expected?.allow_dirty_worktree === false && git?.dirty !== false)
      failures.push("it has uncommitted changes or its state is unknown");
    for (const required of expected?.required_paths ?? []) {
      const target = resolve(cwd, required);
      const inside = relative(cwd, target);
      let exists = false;
      if (!isAbsolute(required) && !inside.startsWith("..") && !isAbsolute(inside)) {
        try {
          const canonical = await realpath(target);
          const fromRoot = relative(cwd, canonical);
          exists = !fromRoot.startsWith("..") && !isAbsolute(fromRoot);
        } catch {exists = false;}
      }
      if (!exists) failures.push(`required path ${required} is missing`);
    }
    if (failures.length)
      throw new HarnessSessionError("workspace_preflight_failed", `Workspace preflight failed: ${failures.join("; ")}.`.slice(0, 1000));
    return {
      workspace_id: payload.workspace_id, cwd: payload.cwd,
      ...(git?.branch ? {branch: git.branch} : {}),
      ...(git?.head_commit ? {commit: git.head_commit} : {}),
      ...(git?.root_commit ? {root_commit: git.root_commit} : {}),
      ...(git?.dirty === undefined ? {} : {dirty: git.dirty}),
      ...(git?.remote ? {remote: git.remote} : {}),
      result: "passed",
    };
  }

  async #assertWorkspaceAllowed(workspaceId: string, cwd: string): Promise<void> {
    if (this.#config.workspaces.length === 0) {
      throw new HarnessSessionError(
        "workspace_not_configured",
        "Runner config has no workspaces configured; refusing to start a local harness session.",
      );
    }

    const workspace = this.#config.workspaces.find((candidate): boolean => candidate.id === workspaceId);
    if (!workspace) {
      throw new HarnessSessionError("workspace_not_allowed", `Workspace '${workspaceId}' is not configured by runner config.`);
    }

    await this.#assertPathInsideRoot(workspace.path, cwd);
  }

  async #assertPathInsideRoot(rootPath: string, cwd: string): Promise<void> {
    const resolvedCwd: string = await realpathOrWorkspaceError(cwd);
    const resolvedRoot: string = await realpathOrWorkspaceError(rootPath);
    const pathFromRoot: string = relative(resolvedRoot, resolvedCwd);
    const allowed: boolean =
      pathFromRoot === "" || (!pathFromRoot.startsWith("..") && !isAbsolute(pathFromRoot));

    if (!allowed) {
      throw new HarnessSessionError("workspace_not_allowed", `Workspace '${cwd}' is not allowed by runner config.`);
    }
  }

  #requireWorkspaceRoot(workspaceId: string): string {
    const workspace = this.#config.workspaces.find((candidate): boolean => candidate.id === workspaceId);
    if (!workspace) {
      throw new LocalCapabilityPolicyError(
        "local_capability_workspace_mismatch",
        `Workspace '${workspaceId}' is not configured by runner config.`,
      );
    }
    return workspace.path;
  }

  async #attachMcpServers(payload: HcpSessionStartPayload, provider: ProviderInstanceConfig): Promise<HarnessMcpAttachmentResult> {
    const clients: HarnessMcpClient[] = [];
    const adapterAttachments: HarnessAdapterMcpServer[] = [];
    const discoveredTools: HarnessMcpToolDiscovery[] = [];
    const toolsets: HarnessMcpToolset[] = [];
    try {
      for (const attachment of payload.mcp_servers) {
        const client: HarnessMcpClient =
          attachment.transport === "runner_stdio_profile"
            ? await this.#createStdioProfileProxy(attachment, payload, provider)
            : this.#mcpClientFactory({
                attachment,
                sessionId: payload.session_id,
                hostId: this.#hostId,
                providerInstanceId: payload.provider_instance_id,
                workspaceId: payload.workspace_id,
                driverKind: provider.driver_kind,
                ...(this.#mcpProofSigner ? { proofSigner: this.#mcpProofSigner } : {}),
              });
        clients.push(client);
        await client.connect();
        if (provider.driver_kind === "codex" && (!client.listTools || !client.callTool)) {
          throw new HarnessAdapterError("mcp_bridge_missing", "Codex attachments require tool discovery and invocation through the runner client.");
        }
        if (client.listTools !== undefined) {
          const tools: McpToolDescriptor[] = await client.listTools();
          discoveredTools.push({ attachmentName: attachment.name, tools });
          if (client.callTool) {
            const call = client.callTool.bind(client);
            toolsets.push({ name: attachment.name, tools, callTool: call });
          }
        }
        if (client.adapterAttachment) {
          adapterAttachments.push(client.adapterAttachment);
        } else if (attachment.transport === "streamable_http") {
          adapterAttachments.push(toAdapterMcpServer(attachment));
        }
      }
    } catch (error: unknown) {
      await closeMcpClientsBestEffort(clients);
      throw new SessionStartCleanedError(error, "mcp_start_failed");
    }

    return { clients, adapterAttachments, discoveredTools, toolsets };
  }

  async #createStdioProfileProxy(
    attachment: Extract<McpServerAttachment, { transport: "runner_stdio_profile" }>,
    payload: HcpSessionStartPayload,
    provider: ProviderInstanceConfig,
  ): Promise<HarnessMcpClient> {
    const profile: McpStdioProfileConfig | undefined = this.#config.mcp_stdio_profiles.find(
      (candidate: McpStdioProfileConfig): boolean => candidate.id === attachment.profile_id,
    );
    if (!profile) {
      throw new HarnessSessionError(
        "mcp_stdio_profile_not_found",
        `Runner MCP profile '${attachment.profile_id}' is not configured on this host.`,
      );
    }
    if (profile.provider_instance_ids.length > 0 && !profile.provider_instance_ids.includes(provider.id)) {
      throw new HarnessSessionError(
        "mcp_stdio_profile_provider_denied",
        `Runner MCP profile '${profile.id}' is not allowed for provider '${provider.id}'.`,
      );
    }
    if (isAbsolute(profile.workspace_relative_cwd)) {
      throw new HarnessSessionError(
        "mcp_stdio_profile_cwd_invalid",
        `Runner MCP profile '${profile.id}' must use a workspace-relative cwd.`,
      );
    }
    const workspaceRoot: string = await realpathOrWorkspaceError(this.#requireWorkspaceRoot(payload.workspace_id));
    const profileCwd: string = await realpathOrWorkspaceError(resolve(workspaceRoot, profile.workspace_relative_cwd));
    const relativeCwd: string = relative(workspaceRoot, profileCwd);
    if (relativeCwd.startsWith("..") || isAbsolute(relativeCwd)) {
      throw new HarnessSessionError(
        "mcp_stdio_profile_cwd_invalid",
        `Runner MCP profile '${profile.id}' resolves outside workspace '${payload.workspace_id}'.`,
      );
    }
    const allowedTools: string[] | undefined = intersectAllowedTools(profile.allowed_tools, attachment.allowed_tools);
    const deniedTools: string[] = [...new Set([...profile.denied_tools, ...(attachment.denied_tools ?? [])])];
    const upstream = new McpStdioProfileClient({
      name: attachment.name,
      command: profile.command,
      args: profile.args,
      cwd: profileCwd,
      env: profile.env,
      ...(allowedTools ? { allowedTools } : {}),
      deniedTools,
    });
    return new McpProxyServer({
      attachment: {
        name: attachment.name,
        ...(allowedTools ? { allowed_tools: allowedTools } : {}),
        ...(deniedTools.length > 0 ? { denied_tools: deniedTools } : {}),
      },
      upstream,
    });
  }

  async #closeMcpClients(session: HarnessSession): Promise<void> {
    await closeMcpClientsBestEffort(session.mcpClients);
  }

  /**
   * Replaces a retained native conversation whose history the provider rejects: durable
   * intent, a fresh seeded native conversation from the adapter, then one atomic write that
   * rebinds the continuation key and journals `native.conversation.replaced`. A crash before
   * completion leaves only a pending intent, which the next replacement supersedes; the
   * binding never moves without its completed receipt.
   */
  async #replaceNativeHistory(session: HarnessSession, turnId: string, failure: NativeHistoryUnusableError,
    open: OpenNativeConversation, deliver: (event: HcpHarnessEventPayload) => void): ReturnType<ReplaceNativeHistory> {
    const key = session.startPayload.continuation_group_key!;
    const conversation = this.#stateStore.getNativeConversation(key);
    // Only the conversation this session owns can be replaced; anything else keeps the original failure.
    if (!conversation || conversation.native_thread_id !== failure.nativeReference || conversation.last_session_id !== session.sessionId) throw failure;
    const intent = {turn_id: turnId, reason: failure.reason, source_native_thread_id: failure.nativeReference};
    if (nativeHistoryReplacementSpent(conversation, intent)) return {outcome: "spent"};
    this.#stateStore.beginNativeHistoryReplacement(key, intent);
    const opened = await open();
    const data = harnessNativeConversationReplacementSchema.parse({reason: failure.reason, previous_native_reference: failure.nativeReference,
      native_reference: opened.native_reference, seed: opened.seed});
    const event: HcpHarnessEventPayload = {session_id: session.sessionId, sequence: this.#stateStore.nextEventSequence(session.sessionId),
      event_type: "native.conversation.replaced", created_at: new Date().toISOString(), turn_id: turnId, data};
    this.#stateStore.completeNativeHistoryReplacement(key, {replacement_native_thread_id: opened.native_reference,
      ...(opened.native_fresh ? {native_fresh: true} : {}), seed: opened.seed}, event);
    this.#publishPersistedEvent(event);
    deliver(event);
    return {outcome: "replaced", opened};
  }

  #event(
    sessionId: string,
    turnId: string | undefined,
    eventType: HcpHarnessEventPayload["event_type"],
    data: Record<string, unknown>,
    nativeWorkState?: NativeWorkState,
    nativeWorkCustody?: NativeWorkCustody,
  ): HcpHarnessEventPayload {
    if (eventType === "native.work.owner_lost") {
      const owner = this.#sessions.get(sessionId);
      if (turnId || !owner?.adapter.nativeWork)
        throw new HarnessAdapterError("native_work_unsupported", "Native owner loss requires its session-owned native-work contract.");
      hcpHarnessEventPayloadSchema.parse({session_id: sessionId, sequence: 1, event_type: eventType, created_at: new Date().toISOString(), data});
      // Loss of physical ownership must fence controls even when journaling fails.
      owner.nativeWorkOwnerAvailable = false;
      delete owner.nativeWorkStopping;
      owner.nativeWorkCancellation?.abort();
      this.#sessionInteractions.delete(sessionId);
      this.#nativeInteractions.delete(sessionId);
      for (const review of this.#mcpWorkReviews.get(sessionId)?.values() ?? []) review.interrupt();
      this.#mcpWorkReviews.delete(sessionId);
      const retained = this.#stateStore.nativeWorkState(sessionId);
      if (data.closure_unconfirmed === true || unresolvedNativeAdmissions(retained)) {
        data = {...data, closure_unconfirmed: true};
        owner.nativeWorkClosureUnconfirmed = true;
        const state = this.#stateStore.nativeWorkState(sessionId);
        if (!state) throw new HarnessAdapterError("native_work_unavailable", "Native closure uncertainty requires its owning inventory.");
        nativeWorkState = {...state, closure_unconfirmed: true};
      }
    }
    if (this.#publishing && this.#publicationAdmissions >= 128)
      throw new HarnessSessionError("event_publication_backpressure", "Reentrant event observations exceeded their bounded publication queue.");
    if (eventType === "native.work.updated" && !nativeWorkState) {
      const session = this.#sessions.get(sessionId);
      const state = this.#stateStore.nativeWorkState(sessionId);
      if (!session?.adapter.nativeWork || !state || Object.keys(data).some(key => key !== "work"))
        throw new HarnessAdapterError("native_work_unsupported", "Native work requires the owning adapter's declared contract.");
      const observation = harnessNativeWorkObservationSchema.parse(data.work);
      const previous = state.items[observation.work_id];
      if (!session.nativeWorkOwnerAvailable && (!previous || !isNativeWorkTerminal(observation.status) && observation.status !== "unknown"))
        throw new HarnessAdapterError("native_work_owner_unavailable", "A lost native owner may only reconcile retained work; it cannot admit active work.");
      const parent = observation.parent_work_id ? state.items[observation.parent_work_id] ?? state.retired[observation.parent_work_id] : undefined;
      if (state.retired[observation.work_id]) throw new HarnessAdapterError("native_work_retired", "A retired native execution cannot be reopened.");
      if ((!previous && !this.#turnIdsBySession.get(sessionId)?.has(observation.origin_turn_id) && parent?.origin_turn_id !== observation.origin_turn_id)
          || (turnId && turnId !== observation.origin_turn_id) || (observation.parent_work_id && (!parent || observation.parent_work_id === observation.work_id)))
        throw new HarnessAdapterError("native_work_binding", "Native work requires an admitted origin and an owned parent.");
      if (previous && (previous.native_reference !== observation.native_reference || previous.origin_turn_id !== observation.origin_turn_id
          || previous.parent_work_id !== observation.parent_work_id || previous.kind !== observation.kind))
        throw new HarnessAdapterError("native_work_binding", "A native execution's identity and origin cannot change.");
      if (previous && isNativeWorkTerminal(previous.status) && previous.status !== observation.status)
        throw new HarnessAdapterError("native_work_terminal", "Completed native work cannot return to an active state.");
      if (observation.background && !session.adapter.sessionEvents || observation.supports_cancel && !session.adapter.cancelNativeWork)
        throw new HarnessAdapterError("native_work_unsupported", "Native work cannot advertise unimplemented observation or cancellation ownership.");
      const work = harnessNativeWorkRecordSchema.parse({...observation, revision: (previous?.revision ?? 0) + 1,
        ...(previous?.control ? {control: previous.control} : {})});
      state.items[work.work_id] = work;
      if (nativeWorkCustody) {
        const proof = nativeWorkCustodySchema.parse(nativeWorkCustody);
        const rootReference = session.adapterSession.native_work_root_reference ?? session.adapterSession.native_thread_id;
        const nativeParent = parent ? state.custody?.[parent.work_id]?.native_reference : rootReference;
        const nativeRoot = parent ? state.custody?.[parent.work_id]?.root_native_reference : rootReference;
        if (proof.source !== session.driverKind || proof.work_id !== work.work_id || proof.native_reference !== work.native_reference
          || proof.origin_turn_id !== work.origin_turn_id || proof.parent_work_id !== work.parent_work_id
          || work.kind !== "agent" || !nativeParent || proof.parent_native_reference !== nativeParent || proof.root_native_reference !== nativeRoot)
          throw new HarnessAdapterError("native_work_custody_binding", "Child custody requires the admitted native parent and root.");
        const retained = state.custody?.[work.work_id];
        if (retained) {
          const {native_execution_reference: _nextExecution, ...nextAdmission} = proof;
          const {native_execution_reference: _execution, ...admission} = retained;
          if (!isDeepStrictEqual(nextAdmission, admission) || retained.native_execution_reference && retained.native_execution_reference !== proof.native_execution_reference)
            throw new HarnessAdapterError("native_work_custody_binding", "An admitted child's custody cannot change.");
        }
        if ((!retained || !retained.native_execution_reference && proof.native_execution_reference) && !session.nativeWorkOwnerAvailable)
          throw new HarnessAdapterError("native_work_custody_binding", "A lost execution owner cannot admit child custody.");
        state.custody = {...state.custody, [work.work_id]: proof};
      }
      nativeWorkState = state;
      data = {work};
    }
    if (eventType === "native.conversation.replaced")
      throw new HarnessAdapterError("native_history_replacement_owned", "Native conversation replacement is owned by the runner.");
    if (eventType === "native.work.retired" && !nativeWorkState)
      throw new HarnessAdapterError("native_work_retirement_owned", "Native work retirement is owned by the runner.");
    // Whichever path ends the turn, nobody asked for this cancellation.
    if (eventType === "turn.cancelled" && this.#sessions.get(sessionId)?.authenticationRevoked)
      data = {...data, final_output: {...(data.final_output as Record<string, unknown> | undefined),
        exit_reason: PROVIDER_AUTHENTICATION_ERROR_CODES.binding_changed}};
    const sequence: number = this.#stateStore.nextEventSequence(sessionId);
    const payload: HcpHarnessEventPayload = {
      session_id: sessionId,
      sequence,
      event_type: eventType,
      created_at: new Date().toISOString(),
      data: structuredClone(data),
    };
    if (turnId) {
      payload.turn_id = turnId;
    }

    const retained = this.#stateStore.getMcpReview(sessionId);
    if (nativeWorkState) {
      this.#stateStore.saveNativeWorkState(sessionId, nativeWorkState, payload);
      if (eventType === "native.work.updated") this.#liveNativeWork.get(sessionId)?.add((data.work as HarnessNativeWorkRecord).work_id);
    } else if (terminalTurnEvents.has(eventType) && (!retained || retained.turn.turn_id === turnId) && !retained?.native_work_id) {
      if (retained) this.#stateStore.clearMcpReview(sessionId, retained.request_id, [payload]);
      else this.#stateStore.appendEvent(payload);
      this.#mcpReviews.delete(sessionId);
    } else {
      this.#stateStore.appendEvent(payload);
    }
    if (terminalTurnEvents.has(eventType) && this.#runningTurns.get(sessionId) === turnId) this.#runningTurns.delete(sessionId);
    this.#publishPersistedEvent(payload);
    return payload;
  }

  #publishPersistedEvent(payload: HcpHarnessEventPayload): void {
    hcpHarnessEventPayloadSchema.parse(payload);
    if (this.#publishing && this.#publicationAdmissions >= 128)
      throw new HarnessAdapterError("native_session_event_limit", "Native event publication exceeded its bounded admission queue.");
    this.#publicationQueue.push(payload);
    this.#publicationAdmissions++;
    if (!this.#publishing) {
      this.#publishing = true;
      try {
        while (this.#publicationQueue.length) {
          const next = this.#publicationQueue.shift()!;
          for (const [listener, onError] of [...this.#eventListeners]) {
            try {listener(structuredClone(next));} catch (error) {
              this.#eventListeners.delete(listener);
              try {onError?.(error);} catch { /* Subscriber failure cannot undo a committed native observation. */ }
            }
          }
        }
      } finally {this.#publishing = false; this.#publicationAdmissions = 0;}
    }
  }

  async #recordAudit(event: Parameters<AuditLogger["record"]>[0]): Promise<void> {
    if (!this.#auditLogger) {
      return;
    }
    await this.#auditLogger.record(event);
  }
}

function defaultMcpClientFactory(request: HarnessMcpClientRequest): HarnessMcpClient {
  if (!request.proofSigner) {
    throw new HarnessSessionError(
      "mcp_proof_signer_missing",
      `MCP attachment '${request.attachment.name}' requires a configured runner proof signer.`,
    );
  }

  const upstream = new McpAttachmentClient(request.attachment, {
    proofContext: {
      session_id: request.sessionId,
      host_id: request.hostId,
      provider_instance_id: request.providerInstanceId,
      workspace_id: request.workspaceId,
      server_id: request.attachment.name,
    },
    proofSigner: request.proofSigner,
  });
  if (request.driverKind === "claude" || request.driverKind === "opencode" || request.driverKind === "acp" || request.driverKind === "antigravity") {
    return new McpProxyServer({
      attachment: request.attachment,
      upstream,
    });
  }

  return upstream;
}

function toAdapterMcpServer(attachment: StreamableHttpMcpServerAttachment): HarnessAdapterMcpServer {
  return {
    name: attachment.name,
    transport: "streamable_http",
    url: attachment.url,
    headers: attachment.headers,
    ...(attachment.allowed_tools ? { allowed_tools: attachment.allowed_tools } : {}),
    ...(attachment.denied_tools ? { denied_tools: attachment.denied_tools } : {}),
  };
}

function intersectAllowedTools(profileTools: string[] | undefined, requestedTools: string[] | undefined): string[] | undefined {
  if (!profileTools) return requestedTools;
  if (!requestedTools) return profileTools;
  const requested: ReadonlySet<string> = new Set(requestedTools);
  return profileTools.filter((tool: string): boolean => requested.has(tool));
}

async function realpathOrWorkspaceError(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error: unknown) {
    if (error instanceof Error) {
      throw new HarnessSessionError("workspace_not_allowed", `Workspace path '${path}' could not be resolved: ${error.message}`);
    }
    throw error;
  }
}

async function realpathOrLocalActionError(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch (error: unknown) {
    if (error instanceof Error) {
      throw new LocalCapabilityPolicyError(
        "local_capability_path_denied",
        `Local action path '${path}' could not be resolved: ${error.message}`,
      );
    }
    throw error;
  }
}

function assertRequestLeaseMatchesActiveLease(payload: LocalActionRequestPayload, lease: LocalCapabilityLease): void {
  if (
    payload.lease.lease_id !== lease.lease_id ||
    payload.lease.hcp_session_id !== lease.hcp_session_id ||
    payload.lease.execution_host_id !== lease.execution_host_id ||
    payload.lease.provider_instance_id !== lease.provider_instance_id ||
    payload.lease.workspace_id !== lease.workspace_id
  ) {
    throw new LocalCapabilityPolicyError(
      "local_capability_lease_missing",
      "Local action lease binding does not match the active session lease.",
    );
  }
}

async function assertSandboxMatchesSession(
  payload: LocalActionRequestPayload,
  session: HarnessSession,
  workspaceRoot: string,
): Promise<void> {
  if (payload.sandbox.mode !== session.startPayload.sandbox_mode) {
    throw new LocalCapabilityPolicyError(
      "local_capability_sandbox_read_only",
      `Local action sandbox mode '${payload.sandbox.mode}' does not match active session sandbox mode '${session.startPayload.sandbox_mode}'.`,
    );
  }

  const resolvedRequestRoot: string = await realpathOrLocalActionError(payload.sandbox.workspace_root);
  const resolvedWorkspaceRoot: string = await realpathOrLocalActionError(workspaceRoot);
  if (resolvedRequestRoot !== resolvedWorkspaceRoot) {
    throw new LocalCapabilityPolicyError(
      "local_capability_sandbox_read_only",
      "Local action sandbox workspace root does not match the active session workspace.",
    );
  }

  const resolvedRequestCwd: string = await realpathOrLocalActionError(payload.sandbox.cwd);
  const resolvedSessionCwd: string = await realpathOrLocalActionError(session.cwd);
  if (resolvedRequestCwd !== resolvedSessionCwd) {
    throw new LocalCapabilityPolicyError(
      "local_capability_sandbox_read_only",
      "Local action sandbox cwd does not match the active session cwd.",
    );
  }
}

async function closeMcpClientsBestEffort(clients: HarnessMcpClient[]): Promise<void> {
  const errors: string[] = [];
  for (const client of clients) {
    try {
      await client.close();
    } catch (error: unknown) {
      errors.push(error instanceof Error ? error.message : "Unknown MCP close failure.");
    }
  }
  if (errors.length > 0) {
    throw new HarnessSessionError("mcp_attachment_close_failed", errors.join("; "));
  }
}

async function stopAdapterSessionAfterStartFailure(
  adapter: HarnessAdapter,
  sessionId: string,
  reason: string,
): Promise<void> {
  await adapter.stopSession({ sessionId, reason });
}

async function cleanupAdapterSessionStartFailure(
  adapter: HarnessAdapter,
  sessionId: string,
  mcpClients: HarnessMcpClient[],
  reason: string,
  originalError: unknown,
): Promise<void> {
  const cleanupErrors: string[] = [];
  try {
    await closeMcpClientsBestEffort(mcpClients);
  } catch (error: unknown) {
    cleanupErrors.push(error instanceof Error ? error.message : "MCP attachment close failed.");
  }

  try {
    await stopAdapterSessionAfterStartFailure(adapter, sessionId, reason);
  } catch (error: unknown) {
    cleanupErrors.push(error instanceof Error ? `adapter stop failed: ${error.message}` : "adapter stop failed.");
  }

  if (cleanupErrors.length > 0) {
    const originalMessage: string = originalError instanceof Error ? originalError.message : "Adapter session start failed.";
    throw new HarnessSessionError("adapter_start_cleanup_failed", `${originalMessage}; cleanup failed: ${cleanupErrors.join("; ")}`);
  }
}

function sameOptionalAuthentication(left: ProviderAuthenticationBinding | undefined, right: ProviderAuthenticationBinding | undefined): boolean {
  return left === undefined || right === undefined ? left === right : sameProviderAuthentication(left, right);
}

/** Cancelling, retiring and reading what the runner already holds stay possible after a login change. */
function reachesProvider(operation: HcpConversationRequestPayload["operation"]): boolean {
  switch (operation.kind) {
    case "content": case "input_file": case "retire": return false;
    case "work": return operation.action === "history" || operation.action === "fork" || operation.action === "reconcile";
    default: return true;
  }
}

function nativeProviderHash(provider: ProviderInstanceConfig): string {
  return createHash("sha256").update(JSON.stringify({id: provider.id, driver: provider.driver_kind,
    ...(provider.launch_args.length ? {launch_args: provider.launch_args} : {}),
    executable: provider.executable_path ?? provider.driver_kind, home: provider.home, env: Object.fromEntries(Object.entries(provider.env).sort(([a], [b]) => a.localeCompare(b)))})).digest("hex");
}
function nativeConfigurationBaseHash(payload: HcpSessionStartPayload, provider: ProviderInstanceConfig, toolsets: HarnessMcpToolset[],
  inheritance: import("@harness-control/protocol").HarnessConfigurationInheritance | undefined): string {
  const lease = payload.local_capability_lease;
  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical) : value && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, canonical(child)])) : value;
  return createHash("sha256").update(JSON.stringify({binding: nativeBindingHash({...payload, sandbox_mode: "read_only", approval_policy: "ask", approval_reviewer: "user", execution_profile: "isolated"}, provider, toolsets),
    inheritance: Object.fromEntries(Object.entries(inheritance ?? {}).sort(([a], [b]) => a.localeCompare(b))),
    local_capability_lease: lease ? canonical({actor_id: lease.actor_id, execution_host_id: lease.execution_host_id, policy_version: lease.policy_version,
      capabilities: lease.capabilities.map(grant => ({...grant, scopes: grant.scopes.slice().sort()})).sort((a, b) => a.id.localeCompare(b.id))}) : null})).digest("hex");
}
function nativeConfigurationAuthorityHash(payload: HcpSessionStartPayload, provider: ProviderInstanceConfig,
  inheritance: import("@harness-control/protocol").HarnessConfigurationInheritance | undefined): string {
  return nativeConfigurationBaseHash({...payload, mcp_servers: []}, provider, [], inheritance);
}
function nativeBindingHash(payload: HcpSessionStartPayload, provider: ProviderInstanceConfig, toolsets: HarnessMcpToolset[]): string {
  const scope = {provider: {id: provider.id, driver: provider.driver_kind, executable: provider.executable_path ?? provider.driver_kind,
    ...(provider.launch_args.length ? {launch_args: provider.launch_args} : {}),
    home: provider.home, env: provider.env}, workspace: {id: payload.workspace_id, cwd: payload.cwd},
    sandbox: payload.sandbox_mode, approval: payload.approval_policy,
    ...(payload.sandbox_options ? {sandbox_options: payload.sandbox_options} : {}),
    ...(payload.approval_options ? {approval_options: payload.approval_options} : {}),
    ...(payload.tool_selection ? {tool_selection: payload.tool_selection} : {}),
    ...(payload.policy_control_authority ? {policy_control_authority: {allowed_selections: payload.policy_control_authority.allowed_selections
      .slice().sort((a, b) => `${a.approval_policy}:${a.approval_reviewer}`.localeCompare(`${b.approval_policy}:${b.approval_reviewer}`))}} : {}),
    ...(payload.approval_reviewer === "native_auto" ? {approval_reviewer: payload.approval_reviewer} : {}),
    ...(payload.execution_profile && payload.execution_profile !== "isolated" ? {execution_profile: payload.execution_profile} : {}),
    // Placement is part of the bound value: append and replace of the same text are different configurations.
    ...(payload.instructions ? {instructions: {text: payload.instructions.text, placement: payload.instructions.placement}} : {}),
    attachments: payload.mcp_servers.map(attachment => ({name: attachment.name, transport: attachment.transport,
      ...(attachment.transport === "runner_stdio_profile" ? {profile: attachment.profile_id} : {}),
      allowed: attachment.allowed_tools?.slice().sort(), denied: attachment.denied_tools?.slice().sort()})).sort((a, b) => a.name.localeCompare(b.name)),
    tools: toolsets.map(set => ({name: set.name, tools: [...set.tools].sort((a, b) => a.name.localeCompare(b.name))})).sort((a, b) => a.name.localeCompare(b.name))};
  const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
    : value && typeof value === "object" ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, child]) => [key, sorted(child)])) : value;
  return createHash("sha256").update(JSON.stringify(sorted(scope))).digest("hex");
}

export {
  HarnessAdapterError,
  HarnessAdapterRegistry,
  createDefaultHarnessAdapterRegistry,
  type HarnessAdapter,
  type HarnessAdapterCancelInput,
  type HarnessAdapterConversationInput,
  type HarnessActiveTurnControls,
  type HarnessConversationOperation,
  type HarnessAdapterEvent,
  type HarnessAdapterMcpServer,
  type HarnessAdapterSession,
  type HarnessAdapterStartInput,
  type HarnessAdapterStopInput,
  type HarnessAdapterTurnInput,
} from "./adapters.js";
export type { ProviderDriverStatus } from "../host/provider-registry.js";
