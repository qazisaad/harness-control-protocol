import { harnessSessionSkillsSchema } from "./session-skills.js";
import {harnessImageFilesSchema, harnessOwnedImageInputsSchema, HARNESS_OWNED_IMAGE_MIME_TYPES, HARNESS_OWNED_IMAGE_MAX_COUNT, HARNESS_OWNED_IMAGE_MAX_TOTAL_BYTES, type HarnessImageFileReference, type HarnessOwnedImageInputs} from "./image-files.js";
export * from "./image-files.js";
import { hcpAccountsReadPayloadSchema, hcpAccountsSnapshotPayloadSchema, type HcpAccountsReadPayload, type HcpAccountsSnapshotPayload } from "./accounts.js";
export * from "./accounts.js";
export * from "./provider-authentication.js";
import {providerAuthenticationBindingSchema, providerAuthenticationSchema, type ProviderAuthentication, type ProviderAuthenticationBinding} from "./provider-authentication.js";
import { hcpConversationRequestPayloadSchema, hcpConversationResultPayloadSchema, type HcpConversationRequestPayload, type HcpConversationResultPayload } from "./conversation.js";
import {harnessContentReferenceSchema, type HarnessContentReference} from "./content.js";
export * from "./conversation.js";
export type {NativeConversationHistory} from "./conversation-history.js";
export * from "./content.js";
import {harnessToolSelectionSchema, harnessNativeToolSelectionCapabilitiesSchema, harnessEffectiveToolSelectionSchema, type HarnessToolSelection} from "./tool-selection.js";
export * from "./tool-selection.js";
import {harnessPermissionRulesCapabilitiesSchema} from "./permission-rules.js";
export * from "./permission-rules.js";
import {harnessApprovalOptionsSchema, type HarnessApprovalOptions} from "./approval-options.js";
import {harnessApprovalDecisionLabelsSchema, harnessApprovalDecisionSchema, HARNESS_APPROVAL_DECISIONS, HARNESS_REJECTION_DECISIONS, type HarnessApprovalDecision} from "./native-review.js";
export * from "./approval-options.js";
import {harnessNativePolicyControlAuthoritySchema, nativePolicySelectionKey, type HarnessNativePolicyControlAuthority} from "./policy-control.js";
export * from "./policy-control.js";
import {harnessSandboxOptionsSchema, type HarnessSandboxOptions} from "./sandbox.js";
export * from "./sandbox.js";
import {hcpWorkspaceGitSchema, type HcpWorkspaceGit} from "./git-remote.js";
export * from "./git-remote.js";
import {harnessNativeWorkRecordSchema} from "./native-work.js";
import {harnessNativeGoalRequestSchema, harnessNativeGoalRecordSchema, harnessNativeGoalTranscriptSchema, type HarnessNativeGoalRequest} from "./native-goal.js";
export * from "./native-goal.js";
export * from "./native-work.js";
export * from "./portable-history.js";
import {harnessPortableItemObservationSchema} from "./portable-history.js";
import {harnessTurnFilesSchema, harnessFileInputCapabilitiesSchema, type HarnessTurnFile} from "./input-file.js";
export * from "./input-file.js";
export * from "./session-skills.js";
import {harnessPromptContextSchema, harnessPromptContextPreparedSchema, type HarnessPromptContext} from "./prompt-context.js";
export * from "./prompt-context.js";
import {harnessOutputSchemaSchema, type HarnessOutputSchema} from "./output-schema.js";
export * from "./output-schema.js";
import {
  harnessWorkspaceIsolationSchema,
  harnessWorkspaceIsolationResultSchema,
  hcpWorktreeCleanupRequestPayloadSchema,
  hcpWorktreeCleanupResultPayloadSchema,
  type HarnessWorkspaceIsolation,
  type HarnessWorkspaceIsolationResult,
  type HcpWorktreeCleanupRequestPayload,
  type HcpWorktreeCleanupResultPayload,
} from "./workspace-isolation.js";
export * from "./workspace-isolation.js";
import {harnessNativeFeedbackCapabilitiesSchema} from "./feedback.js";
export * from "./feedback.js";
import {harnessRateLimitObservationSchema} from "./rate-limits.js";
export * from "./rate-limits.js";
import {harnessNativeOutputObservationSchema} from "./native-output.js";
export * from "./native-output.js";
import {harnessNativeRetryObservationSchema} from "./native-retry.js";
export * from "./native-retry.js";
import {harnessRootUsageSnapshotSchema} from "./root-usage.js";
export * from "./root-usage.js";
import { z } from "zod";

import {
  hcpLocalServersUpdatedPayloadSchema, hcpLocalToolCallCancelPayloadSchema, hcpLocalToolCallPayloadSchema, hcpLocalToolCallResultPayloadSchema,
  hcpLocalEventsCommittedPayloadSchema, hcpLocalEventsPayloadSchema, hcpLocalSubscriptionsPayloadSchema,
  type HcpLocalEventsCommittedPayload, type HcpLocalEventsPayload, type HcpLocalSubscriptionsPayload,
  type HcpLocalServersUpdatedPayload, type HcpLocalToolCallCancelPayload, type HcpLocalToolCallPayload, type HcpLocalToolCallResultPayload,
} from "./local-servers.js";
export * from "./local-servers.js";

export const HCP_VERSION = "hcp.v0" as const;
export const HCP_METADATA_MAX_ENCODED_BYTES = 16 * 1024;
export const HCP_PAYLOAD_MAX_ENCODED_BYTES = 1024 * 1024;
export const HCP_MESSAGE_MAX_ENCODED_BYTES = HCP_METADATA_MAX_ENCODED_BYTES + HCP_PAYLOAD_MAX_ENCODED_BYTES + 64 * 1024;

export type HcpVersion = typeof HCP_VERSION;

export const HOST_LIFECYCLE_MESSAGE_TYPES = [
  "host.accounts.read",
  "host.accounts.snapshot",
  "host.hello",
  "host.accepted",
  "host.rejected",
  "host.heartbeat",
  "host.capabilities.updated",
  "host.replay.unavailable",
  "host.events.committed",
  "host.workspaces.request",
  "host.workspaces.result",
  "host.worktree.cleanup.request",
  "host.worktree.cleanup.result",
  "host.providers.setup.request",
  "host.providers.setup.result",
  "host.local_servers.updated",
  "host.local_servers.call",
  "host.local_servers.call_result",
  "host.local_servers.cancel",
  "host.local_servers.subscribe",
  "host.local_servers.events",
  "host.local_servers.events_committed",
] as const;

export const CONTROL_PLANE_COMMAND_MESSAGE_TYPES = [
  "harness.session.start",
  "harness.conversation.request",
  "harness.session.snapshot.request",
  "harness.turn.send",
  "harness.turn.cancel",
  "harness.session.stop",
  "harness.approval.respond",
  "harness.input.respond",
  "tool_servers.detach",
] as const;

export const COMMAND_ACK_MESSAGE_TYPES = ["hcp.command.ack", "hcp.command.nack"] as const;

export const LOCAL_ACTION_MESSAGE_TYPES = [
  "local.action.request",
  "local.action.response",
  "local.action.error",
] as const;

export const RUNTIME_EVENT_MESSAGE_TYPES = ["harness.event"] as const;
export const SESSION_SNAPSHOT_MESSAGE_TYPES = ["harness.session.snapshot", "harness.conversation.result"] as const;

export const KNOWN_HCP_EVENT_TYPES = [
  "session.started",
  "session.configured",
  "settings.effective",
  "settings.options.effective",
  "settings.tools.effective",
  "session.state.changed",
  "session.exited",
  "thread.started",
  "thread.state.changed",
  "thread.metadata.updated",
  "thread.token_usage.updated",
  "thread.realtime.started",
  "thread.realtime.item_added",
  "thread.realtime.audio_delta",
  "thread.realtime.error",
  "thread.realtime.closed",
  "auth.status",
  "account.updated",
  "account.rate_limits.updated",
  "turn.started",
  "turn.completed",
  "turn.failed",
  "turn.aborted",
  "turn.cancelled",
  "turn.plan.updated",
  "turn.proposed.delta",
  "turn.proposed.completed",
  "turn.proposed.observed",
  "turn.diff.updated",
  "item.started",
  "item.updated",
  "item.completed",
  "content.delta",
  "reasoning.delta",
  "command.started",
  "command.completed",
  "local_capability.lease.created",
  "local_capability.lease.revoked",
  "local_capability.lease.expired",
  "local_capability.action.started",
  "local_capability.action.completed",
  "local_capability.action.failed",
  "file_change.started",
  "file_change.completed",
  "mcp_tool.started",
  "mcp_tool.completed",
  "mcp.status.updated",
  "mcp.oauth.completed",
  "approval.requested",
  "approval.resolved",
  "input.requested",
  "input.resolved",
  "request.opened",
  "request.resolved",
  "user_input.requested",
  "user_input.resolved",
  "task.started",
  "task.progress",
  "task.completed",
  "hook.started",
  "hook.progress",
  "hook.completed",
  "tool.progress",
  "tool.summary",
  "model.rerouted",
  "config.warning",
  "deprecation.notice",
  "files.persisted",
  "workspace.preflight.completed",
  "usage.updated",
  "context.updated",
  "context.input.prepared",
  "native.work.updated",
  "native.conversation.replaced",
  "native.execution.admitted",
  "native.execution.completed",
  "native.goal.updated",
  "native.goal.observed",
  "native.work.retired",
  "native.work.owner_lost",
  "native.request.lost",
  "native.output.updated",
  "native.retry.updated",
  "runtime.warning",
  "runtime.error",
] as const;

export type HostLifecycleMessageType = (typeof HOST_LIFECYCLE_MESSAGE_TYPES)[number];
export type ControlPlaneCommandMessageType = (typeof CONTROL_PLANE_COMMAND_MESSAGE_TYPES)[number];
export type CommandAckMessageType = (typeof COMMAND_ACK_MESSAGE_TYPES)[number];
export type LocalActionMessageType = (typeof LOCAL_ACTION_MESSAGE_TYPES)[number];
export type RuntimeEventMessageType = (typeof RUNTIME_EVENT_MESSAGE_TYPES)[number];
export type SessionSnapshotMessageType = (typeof SESSION_SNAPSHOT_MESSAGE_TYPES)[number];
export type KnownHcpEventType = (typeof KNOWN_HCP_EVENT_TYPES)[number];
export type ProviderExtensionEventType = `provider.${string}`;
export type AppExtensionEventType = `extension.${string}`;
export type HcpEventType = KnownHcpEventType | ProviderExtensionEventType | AppExtensionEventType;

export type HcpEnvelope<TType extends string, TPayload> = {
  id: string;
  type: TType;
  version: HcpVersion;
  sent_at: string;
  payload: TPayload;
  metadata?: HcpMetadata;
};

export type HcpMetadata = Record<string, unknown>;

export type HcpError = {
  code: string;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
};

export type HcpCommandAckPayload = {
  command_id: string;
  accepted_at: string;
  duplicate: boolean;
};

export type HcpCommandNackPayload = {
  command_id: string;
  rejected_at: string;
  error: HcpError;
  /** The runner refused the command before it had any effect; nothing needs cleanup. */
  not_applied?: true;
};

export type HcpAckPayload = HcpCommandAckPayload;
export type HcpNackPayload = HcpCommandNackPayload;

export type HostResumeCursor = {
  sessions: Array<{
    session_id: string;
    last_event_sequence: number;
  }>;
};

/**
 * Events the control plane has durably committed, per session. A runner that lists the
 * `committed_event_cursor` capability keeps every later event for replay; it may prune
 * events at or before this cursor. Same shape as `host.accepted.resume`.
 */
export type HcpHostEventsCommittedPayload = HostResumeCursor;

/** Hello capability: the runner accepts `host.events.committed` and retains uncommitted events for replay. */
export const HCP_COMMITTED_EVENT_CURSOR_CAPABILITY = "committed_event_cursor" as const;

export type HostRetainedEventRanges = {
  sessions: Array<{
    session_id: string;
    first_event_sequence: number;
    last_event_sequence: number;
  }>;
};

export type HcpHostHelloPayload = {
  runner_id: string;
  host_id: string;
  runner_version: string;
  supported_protocol_versions: HcpVersion[];
  capabilities: string[];
  retained_events?: HostRetainedEventRanges;
};

export type HcpHostAcceptedPayload = {
  protocol_version: HcpVersion;
  heartbeat_interval_seconds: number;
  /**
   * Opt-in: attach `machine_health` to heartbeats at most this often. Send it only to a runner whose hello
   * lists the `machine_health` capability; omit it to receive no health reports.
   */
  machine_health_interval_seconds?: number;
  /**
   * Opt-in: publish `authentication` on provider snapshots. Send it only to a runner whose hello lists the
   * `provider_authentication_binding` capability; omit it to receive none and to spend no identity probes.
   */
  provider_authentication?: true;
  /**
   * Opt-in: report local MCP servers and accept calls to their tools. Send it only to a runner whose hello lists
   * the `local_servers_v1` capability; omit it to receive no local-server messages.
   */
  local_servers?: true;
  /**
   * Opt-in: receive events of those servers. Needs `local_servers`. Send it only to a runner whose hello lists the
   * `local_server_events_v1` capability; omit it to receive no events and no event fields.
   */
  local_server_events?: true;
  resume?: HostResumeCursor;
};

export type HcpHostRejectedPayload = {
  reason: string;
  supported_protocol_versions?: HcpVersion[];
};

/** A condition the runner judged severe enough to make work fail or stall. `status` is "degraded" while any is present. */
export type HcpMachineHealthCondition = "memory_low" | "disk_low";

/** One filesystem volume holding registered workspaces and/or the runner's own state (`~/.hcp-runner`). */
export type HcpMachineDiskHealth = {
  workspace_ids: string[];
  includes_runner_home: boolean;
  total_bytes: number;
  free_bytes: number;
};

/** A low-frequency sample of the runner host's resources, so out-of-memory or full-disk failures have an explicit cause. */
export type HcpMachineHealth = {
  sampled_at: string;
  /** Absent where the OS has no load average (Windows). */
  cpu?: { load_average_1m: number; logical_cores: number };
  memory: { total_bytes: number; available_bytes: number; pressure: "normal" | "warning" | "critical" };
  disks: HcpMachineDiskHealth[];
  conditions: HcpMachineHealthCondition[];
};

export type HcpHostHeartbeatPayload = {
  host_id: string;
  status: "online" | "degraded" | "draining";
  active_sessions: number;
  /** Only after `host.accepted` set `machine_health_interval_seconds`. */
  machine_health?: HcpMachineHealth;
};

export type LocalCapabilityId = "filesystem" | "git" | "shell" | "dev_server" | "browser" | string;

export type LocalCapabilitySnapshot = {
  id: LocalCapabilityId;
  status: "available" | "unavailable" | "disabled" | "unknown";
  scopes: string[];
  approval_required: boolean;
  message?: string;
};

export type ProviderAuthSnapshot = {
  status: "authenticated" | "unauthenticated" | "unknown";
  type?: string;
  label?: string;
  email?: string;
  /** Command line the machine's user runs in a local terminal to sign in; only with status "unauthenticated". */
  login_command?: string;
};

export type HarnessOptionDescriptor = {
  id: string;
  label: string;
  role?: "reasoning_effort";
  type: "select" | "boolean" | "number" | "string";
  values?: Array<{ value: string; label: string }>;
  default_value?: string | boolean | number;
  current_value?: string | boolean | number;
  prompt_injected_values?: string[];
};

export type HarnessModel = {
  id: string;
  label: string;
  is_default?: boolean;
  capabilities: {
    option_descriptors: HarnessOptionDescriptor[];
    image_input?: boolean;
  };
};

export type HarnessExecutionCapabilities = {
  file_inputs?: z.infer<typeof harnessFileInputCapabilitiesSchema>;
  owned_image_inputs?: HarnessOwnedImageInputs;
  /** The adapter installs `harness.session.start.skills` natively for that session only; omission means it refuses them. */
  session_skills?: boolean;
  prompt_context?: boolean;
  structured_output?: boolean;
  execution_profiles?: HarnessExecutionProfileCapabilities[];
  portable_history?: boolean;
  context_usage?: boolean;
  native_work?: boolean;
  session_events?: boolean;
  /** Instruction placements the adapter can deliver; omission means the adapter accepts no instructions. */
  instruction_placements?: HarnessInstructionPlacement[];
  configuration_inheritance?: HarnessConfigurationInheritance;
  /** Additional supported combinations; omission preserves the declared default behavior. */
  configuration_inheritance_options?: HarnessConfigurationInheritance[];
  streaming: boolean;
  multi_turn: boolean;
  session_continuation: boolean;
  plan_mode?: boolean;
  native_history?: boolean;
  empty_conversation?: boolean;
  live_history_read?: boolean;
  native_history_injection?: boolean;
  history_pagination?: boolean;
  conversation_rollback?: boolean;
  conversation_fork?: boolean;
  active_steering?: boolean;
  manual_compaction?: boolean;
  content_retrieval?: boolean;
  sandbox_modes: Array<"read_only" | "workspace_write" | "danger_full_access">;
  approval_policies: Array<"ask" | "auto_edits" | "full_access">;
};

/** Describes which native configuration sources this execution path permits; omitted fields are unknown. */
export const harnessExecutionProfileIdSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
export const harnessExecutionProfileCapabilitiesSchema = z.object({id: harnessExecutionProfileIdSchema,
  runtime_lifetime: z.enum(["turn", "session"]), native_work: z.boolean(), session_events: z.boolean(),
  required_configuration_inheritance: z.lazy(() => harnessConfigurationInheritanceSchema).optional(),
  /** Successful unload proves closure of this owned physical generation, never retained history. */
  native_owner_closure: z.literal("owned_session").optional(),
  mcp_attachments: z.boolean().optional(),
  /** Startup establishes a native conversation before any root prompt; omission is unknown. */
  empty_conversation: z.boolean().optional(),
  /** Native readback of root model/options and fixed execution policy; omission is unknown. */
  root_settings_readback: z.boolean().optional(),
  native_tool_selection: harnessNativeToolSelectionCapabilitiesSchema.optional(),
  approval_prompt_filter: z.boolean().optional(),
  native_permission_prompting: z.literal("reject_unapproved").optional(),
  native_permission_rules: harnessPermissionRulesCapabilitiesSchema.optional(),
  /** Native proposed-plan deltas and authoritative completed item content, when emitted. */
  native_plan_proposals: z.boolean().optional(),
  /** Complete native proposal input is observed intent, not effective approval or execution completion. */
  native_plan_proposal_observations: z.array(z.literal("tool_input")).min(1).max(1).optional(),
  /** Native summary/content segment pointers and structured completed reasoning, when emitted. */
  native_reasoning_segments: z.boolean().optional(),
  /** Structured native plan observations; tool input is intent, not effective todo state. */
  native_plan_observations: z.array(z.enum(["snapshot", "tool_input"])).min(1).max(2).optional(),
  sandbox_options: z.array(z.enum(["network_access", "writable_roots"])).min(1).max(2).optional(),
  /**
   * How additional writable roots are enforced. `os_sandbox`: the native sandbox
   * contains writes to the primary and listed roots. `native_permissions`: the
   * roots extend the agent's native permission scope only; there is no OS
   * containment, and the selected approval policy still governs prompts.
   */
  writable_roots_enforcement: z.enum(["os_sandbox", "native_permissions"]).optional(),
  native_approval_review: z.boolean().optional(),
  native_approval_feedback: z.literal("rejection").optional(),
  native_goals: z.boolean().optional(),
  native_execution_outcomes: z.boolean().optional(),
  native_goal_observations: z.literal("native_transcript").optional(),
  /** Read-only child transcripts require the current native execution owner. */
  native_work_history: z.literal("live_owner").optional(),
  /** Custody-verified read-only transcript access, independent of physical execution ownership. */
  retained_native_work_history: z.boolean().optional(),
  /** Independent forks of custody-verified child transcripts, never revival of child execution. */
  native_work_fork: z.boolean().optional(),
  native_work_terminal_reconciliation: z.boolean().optional(),
  /** Explicit idle continuation policy/profile replacement, confirmed before any model turn. */
  idle_configuration_transition: z.boolean().optional(),
  /** Authorized idle policy mutation preserves the physical query; it asserts no unchanged history. */
  native_policy_control: z.literal("idle_native_owner").optional(),
  idle_mcp_catalog_transition: z.boolean().optional(),
  /** An explicit app request may submit provider feedback through its live owner. */
  native_feedback: harnessNativeFeedbackCapabilitiesSchema.optional(),
  /** Native account quota frames observed through this session; no account identity is inferred. */
  account_limit_observations: z.literal("native_session").optional(),
  /** Uncorrelated native output is owned by the session, never an invented app turn. */
  native_async_output: z.literal("session").optional(),
  native_retry_observations: z.literal("session").optional(),
  /** Removal from the current idle owner; a later owner has its own explicit selection. */
  mcp_detach: z.literal("idle_session").optional(),
  /** Omission is unknown; consumers must not assume a root interrupt spares background work. */
  root_interrupt_effect: z.enum(["root_only", "owned_work", "unknown"]).optional()}).strict();
export type HarnessExecutionProfileCapabilities = z.infer<typeof harnessExecutionProfileCapabilitiesSchema>;

export const harnessNativePolicyReadbackSchema = z.object({source: z.literal("native"),
  execution_profile: harnessExecutionProfileIdSchema, approval_policy: z.enum(["ask", "auto_edits", "full_access"]),
  approval_options: harnessApprovalOptionsSchema.optional(),
  approval_reviewer: z.enum(["user", "native_auto"]).optional(),
  sandbox_mode: z.enum(["read_only", "workspace_write", "danger_full_access"]), sandbox_options: harnessSandboxOptionsSchema.optional()}).strict();
export type HarnessNativePolicyReadback = z.infer<typeof harnessNativePolicyReadbackSchema>;
export const harnessNativeMcpCatalogReadbackSchema = z.object({source: z.literal("native"),
  attachments: z.array(z.string().min(1).max(512)).max(128).refine(names => new Set(names).size === names.length)}).strict();
export type HarnessNativeMcpCatalogReadback = z.infer<typeof harnessNativeMcpCatalogReadbackSchema>;

export const harnessConfigurationInheritanceSchema = z.object({user_settings: z.boolean().optional(), project_settings: z.boolean().optional(),
  hooks: z.boolean().optional(), mcp_servers: z.boolean().optional(), plugins: z.boolean().optional()}).strict();
export type HarnessConfigurationInheritance = z.infer<typeof harnessConfigurationInheritanceSchema>;

/**
 * Where application instructions go relative to the harness's own native base prompt.
 * - `append`: the text is delivered in addition to the harness's native base prompt, which stays in effect.
 * - `replace`: the text becomes the entire native base/system prompt; the harness's built-in prompt is removed.
 */
export const HARNESS_INSTRUCTION_PLACEMENTS = ["append", "replace"] as const;
export const harnessInstructionPlacementSchema = z.enum(HARNESS_INSTRUCTION_PLACEMENTS);
export type HarnessInstructionPlacement = z.infer<typeof harnessInstructionPlacementSchema>;

/**
 * Application instructions for a native session, separate from user task input. `placement` must be one of the
 * provider's advertised `execution_capabilities.instruction_placements`; the runner rejects any other placement.
 */
export const harnessInstructionsSchema = z.object({text: z.string().min(1).max(128 * 1024),
  placement: harnessInstructionPlacementSchema}).strict();
export type HarnessInstructions = z.infer<typeof harnessInstructionsSchema>;

export type HarnessProviderSnapshot = {
  execution_capabilities?: HarnessExecutionCapabilities;
  provider_instance_id: string;
  driver_kind: string;
  display_name?: string;
  vendor?: string;
  accent_color?: string;
  enabled: boolean;
  installed: boolean;
  version?: string;
  status: "ready" | "unavailable" | "unauthenticated" | "disabled" | "error" | "unknown";
  availability: "available" | "unavailable";
  message?: string;
  checked_at?: string;
  continuation_group_key?: string;
  auth?: ProviderAuthSnapshot;
  /** Verified login identity for execution binding; present only after `host.accepted.provider_authentication`. */
  authentication?: ProviderAuthentication;
  models: HarnessModel[];
  hidden_models?: string[];
  model_order?: string[];
  favorite_models?: string[];
  local_capabilities?: LocalCapabilityId[];
  version_advisory?: {
    level: "info" | "warning" | "blocking";
    message: string;
  } | null;
  update_state?: {
    available: boolean;
    latest_version?: string;
    command?: string;
  } | null;
};

export type HcpWorkspaceSnapshot = {
  display_name?: string;
  id: string;
  path: string;
  /** Operator-declared remote from runner configuration. */
  git_remote?: string;
  /** Runner-observed git state; omission means unknown or not a repository. */
  git?: HcpWorkspaceGit;
};

export type HcpMcpStdioProfileSnapshot = {
  id: string;
  provider_instance_ids: string[];
  allowed_tools?: string[];
  denied_tools?: string[];
};

export type HcpHostCapabilitiesUpdatedPayload = {
  providers: HarnessProviderSnapshot[];
  local_capabilities: LocalCapabilitySnapshot[];
  workspaces: HcpWorkspaceSnapshot[];
  workspace_management?: HcpWorkspaceManagement;
  provider_setup?: HcpProviderSetup;
  mcp_stdio_profiles?: HcpMcpStdioProfileSnapshot[];
};

export type HcpHostReplayUnavailablePayload = {
  session_id: string;
  requested_after_sequence: number;
  reason: "no_retained_events" | "cursor_outside_retention";
  retained_range?: {
    first_event_sequence: number;
    last_event_sequence: number;
  };
};

export type HarnessProviderReference = {
  execution_host_id: string;
  provider_instance_id: string;
  driver_kind: string;
  continuation_group_key?: string;
};

export type HarnessModelSelection = {
  model: string;
  options?: Array<{
    id: string;
    value: string | boolean | number;
  }>;
};

export type WorkspacePreflight = {
  workspace_id: string;
  /** Compared with {@link normalizeGitRemote}, so SSH and HTTPS forms match. */
  expected_git_remote?: string;
  /** Oldest parentless commit; identifies a repository even without a remote. */
  expected_root_commit?: string;
  expected_branch?: string;
  allow_dirty_worktree?: boolean;
  required_paths?: string[];
};

export type WorkspacePreflightCompleted = {
  workspace_id: string;
  cwd: string;
  branch?: string;
  commit?: string;
  root_commit?: string;
  dirty?: boolean;
  remote?: string;
  result: "passed" | "failed" | "warning";
  message?: string;
};

export type CommandPolicy = {
  allowed_executables?: string[];
  denied_executables?: string[];
  argv_patterns?: string[];
  cwd_policy: "selected_workspace_only";
  env_policy: "minimal" | "allowlisted";
  allow_shell: boolean;
  timeout_seconds: number;
  network_policy: "inherit" | "disabled" | "allowlisted";
};

export type LocalCapabilityGrant = {
  id: LocalCapabilityId;
  scopes: string[];
  approval_policy?: "ask" | "auto_edits" | "full_access";
  command_policy?: CommandPolicy;
  max_calls?: number;
};

export type LocalCapabilityLease = {
  lease_id: string;
  actor_id?: string;
  hcp_session_id: string;
  execution_host_id: string;
  provider_instance_id: string;
  workspace_id: string;
  issued_at: string;
  expires_at: string;
  policy_version: string;
  capabilities: LocalCapabilityGrant[];
};

export type McpProofOfPossession = {
  scheme: "runner_signed_request";
  key_id: string;
  required_headers: string[];
};

export type StreamableHttpMcpServerAttachment = {
  name: string;
  transport: "streamable_http";
  url: string;
  headers: Record<string, string>;
  lease_id: string;
  proof_of_possession: McpProofOfPossession;
  expires_at?: string;
  allowed_tools?: string[];
  denied_tools?: string[];
};

export type RunnerStdioMcpProfileAttachment = {
  name: string;
  transport: "runner_stdio_profile";
  profile_id: string;
  allowed_tools?: string[];
  denied_tools?: string[];
};

export type McpServerAttachment = StreamableHttpMcpServerAttachment | RunnerStdioMcpProfileAttachment;

export type HcpSessionStartPayload = {
  /**
   * The login this session must run as, copied from a provider snapshot. The runner proves it before every
   * provider use and refuses the session or turn otherwise; it is never ignored or downgraded. Omission is
   * explicit unprotected use.
   */
  required_authentication?: ProviderAuthenticationBinding;
  expected_native_reference?: string;
  policy_control_authority?: HarnessNativePolicyControlAuthority;
  conversation_transition?: {transition_id: string; expected_history_hash: string; change?: "policy" | "mcp_catalog"};
  execution_profile?: string;
  instructions?: HarnessInstructions;
  configuration_inheritance?: HarnessConfigurationInheritance;
  session_id: string;
  workspace_id: string;
  provider_instance_id: string;
  driver_kind: string;
  continuation_group_key?: string;
  cwd: string;
  sandbox_mode: "read_only" | "workspace_write" | "danger_full_access";
  sandbox_options?: HarnessSandboxOptions;
  approval_policy: "ask" | "auto_edits" | "full_access";
  tool_selection?: HarnessToolSelection;
  approval_options?: HarnessApprovalOptions;
  approval_reviewer?: "user" | "native_auto";
  continue_session: boolean;
  model_selection: HarnessModelSelection;
  workspace_preflight?: WorkspacePreflight;
  workspace_isolation?: HarnessWorkspaceIsolation;
  local_capability_lease?: LocalCapabilityLease;
  mcp_servers: McpServerAttachment[];
  /** Installed for this session only; not part of the native continuation binding. */
  skills?: import("./session-skills.js").HarnessSessionSkills;
  first_turn?: { turn_id: string; input: string; not_after: string; mode?: "execute" | "plan"; images?: HcpImageInput[]; image_files?: HarnessImageFileReference[]; files?: HarnessTurnFile[]; context?: HarnessPromptContext; output_schema?: HarnessOutputSchema };
};

export type HcpSessionSnapshotRequestPayload = {
  session_id: string;
};

export type HcpTurnSendPayload = {
  session_id: string;
  turn_id: string;
  input: string;
  action?: "prompt" | "compact";
  goal?: HarnessNativeGoalRequest;
  mode?: "execute" | "plan";
  images?: HcpImageInput[];
  image_files?: HarnessImageFileReference[];
  files?: HarnessTurnFile[];
  context?: HarnessPromptContext;
  output_schema?: HarnessOutputSchema;
  model_selection?: HarnessModelSelection;
};

export type HcpTurnCancelPayload = {
  session_id: string;
  turn_id: string;
  reason?: string;
};

export type HcpSessionStopPayload = {
  session_id: string;
  reason?: string;
  cleanup_worktree?: boolean;
};

export type HcpApprovalResponsePayload = {
  request_id: string;
  session_id: string;
  turn_id: string;
  action_hash: string;
  decision: HarnessApprovalDecision;
  actor_id: string;
  feedback?: string;
};

export type HcpInputResponsePayload = {
  request_id: string;
  session_id: string;
  actor_id: string;
  value?: unknown;
  cancelled?: boolean;
} & ({request_scope?: "turn"; turn_id: string} | {request_scope: "session"; turn_id?: never});

export type ToolServersDetachPayload = {
  session_id: string;
  names: string[];
  reason?: string;
};

export const LOCAL_ACTION_TYPES = [
  "local.filesystem.read",
  "local.filesystem.list",
  "local.filesystem.write",
  "local.filesystem.patch",
  "local.git.status",
  "local.git.diff",
  "local.shell.exec",
  "local.dev_server.start",
  "local.dev_server.stop",
] as const;

export type LocalActionType = (typeof LOCAL_ACTION_TYPES)[number];
export type LocalActionProtocolCapabilityId = "filesystem" | "git" | "shell" | "dev_server";

export type LocalActionAttribution = {
  session_id: string;
  turn_id: string;
  workspace_id: string;
  provider_instance_id: string;
};

export type LocalActionLeaseBinding = {
  lease_id: string;
  capability_id: LocalActionProtocolCapabilityId;
  scope: string;
  hcp_session_id: string;
  execution_host_id: string;
  provider_instance_id: string;
  workspace_id: string;
  expires_at?: string;
};

export type LocalActionSandboxRequirements = {
  mode: HcpSessionStartPayload["sandbox_mode"];
  workspace_root: string;
  cwd: string;
  requires_workspace_containment: boolean;
};

export type LocalActionOutputLimits = {
  content_bytes?: number;
  entries?: number;
  status_bytes?: number;
  diff_bytes?: number;
  stdout_bytes?: number;
  stderr_bytes?: number;
};

export type LocalActionCancellation = {
  cancellable: boolean;
  timeout_ms?: number;
  token?: string;
};

export type LocalActionApprovalBinding =
  | {
      status: "not_required";
    }
  | {
      status: "approved";
      request_id: string;
      action_hash: string;
      decision: "accept" | "accept_for_session";
      actor_id: string;
      approved_at: string;
    };

export type LocalActionAuditMapping = {
  started_event_type: "local_capability.action.started";
  completed_event_type: "local_capability.action.completed";
  failed_event_type: "local_capability.action.failed";
};

export type LocalActionAuditEventRef = {
  event_type:
    | "local_capability.action.started"
    | "local_capability.action.completed"
    | "local_capability.action.failed";
  sequence?: number;
};

export type LocalActionResponseAuditEvents = {
  started?: LocalActionAuditEventRef;
  completed: LocalActionAuditEventRef;
};

export type LocalActionErrorAuditEvents = {
  started?: LocalActionAuditEventRef;
  failed: LocalActionAuditEventRef;
};

export type LocalFilesystemReadInput = {
  path: string;
  encoding?: "utf8" | "base64";
  range?: {
    start?: number;
    length?: number;
  };
};

export type LocalFilesystemListInput = {
  path: string;
  recursive?: boolean;
  include_hidden?: boolean;
  max_depth?: number;
};

export type LocalFilesystemWriteInput = {
  path: string;
  content: string;
  encoding?: "utf8" | "base64";
  mode: "create" | "overwrite";
  create_parents: boolean;
  expected_base_hash?: string;
};

export type LocalFilesystemPatchInput = {
  path: string;
  expected_base_hash: string;
  patch: {
    format: "unified_diff";
    content: string;
  };
  create_if_missing?: boolean;
};

export type LocalGitStatusInput = {
  porcelain_version: "v1" | "v2";
  include_branch?: boolean;
};

export type LocalGitDiffInput = {
  paths?: string[];
  staged?: boolean;
  base_ref?: string;
};

export type LocalShellExecInput = {
  executable: string;
  argv: string[];
  cwd: string;
  use_shell: boolean;
  env?: Record<string, string>;
  stdin?: string;
};

export type LocalDevServerStartInput = {
  server_id: string;
  executable: string;
  argv: string[];
  cwd: string;
  host: "127.0.0.1" | "localhost";
  port: number;
  use_shell: boolean;
  env?: Record<string, string>;
  readiness?: {
    url?: string;
    timeout_ms: number;
  };
};

export type LocalDevServerStopInput = {
  server_id: string;
  signal?: "SIGTERM" | "SIGKILL";
  timeout_ms?: number;
};

export type LocalActionRequestBase<TAction extends LocalActionType, TInput> = {
  request_id: string;
  action: TAction;
  issued_at: string;
  attribution: LocalActionAttribution;
  lease: LocalActionLeaseBinding;
  sandbox: LocalActionSandboxRequirements;
  approval: LocalActionApprovalBinding;
  output_limits: LocalActionOutputLimits;
  cancellation: LocalActionCancellation;
  audit: LocalActionAuditMapping;
  input: TInput;
};

export type LocalFilesystemReadRequestPayload = LocalActionRequestBase<"local.filesystem.read", LocalFilesystemReadInput>;
export type LocalFilesystemListRequestPayload = LocalActionRequestBase<"local.filesystem.list", LocalFilesystemListInput>;
export type LocalFilesystemWriteRequestPayload = LocalActionRequestBase<"local.filesystem.write", LocalFilesystemWriteInput>;
export type LocalFilesystemPatchRequestPayload = LocalActionRequestBase<"local.filesystem.patch", LocalFilesystemPatchInput>;
export type LocalGitStatusRequestPayload = LocalActionRequestBase<"local.git.status", LocalGitStatusInput>;
export type LocalGitDiffRequestPayload = LocalActionRequestBase<"local.git.diff", LocalGitDiffInput>;
export type LocalShellExecRequestPayload = LocalActionRequestBase<"local.shell.exec", LocalShellExecInput>;
export type LocalDevServerStartRequestPayload = LocalActionRequestBase<"local.dev_server.start", LocalDevServerStartInput>;
export type LocalDevServerStopRequestPayload = LocalActionRequestBase<"local.dev_server.stop", LocalDevServerStopInput>;

export type LocalActionRequestPayload =
  | LocalFilesystemReadRequestPayload
  | LocalFilesystemListRequestPayload
  | LocalFilesystemWriteRequestPayload
  | LocalFilesystemPatchRequestPayload
  | LocalGitStatusRequestPayload
  | LocalGitDiffRequestPayload
  | LocalShellExecRequestPayload
  | LocalDevServerStartRequestPayload
  | LocalDevServerStopRequestPayload;

export type LocalFilesystemReadOutput = {
  path: string;
  content: string;
  encoding: "utf8" | "base64";
  hash: string;
  truncated?: boolean;
};

export type LocalFilesystemListOutput = {
  path: string;
  entries: Array<{
    name: string;
    type: "file" | "directory" | "other";
  }>;
  truncated?: boolean;
};

export type LocalFilesystemWriteOutput = {
  path: string;
  bytes_written: number;
  new_hash: string;
};

export type LocalFilesystemPatchOutput = {
  path: string;
  changed: boolean;
  new_hash: string;
};

export type LocalGitStatusOutput = {
  porcelain: string;
  branch?: string;
  truncated?: boolean;
};

export type LocalGitDiffOutput = {
  diff: string;
  truncated?: boolean;
};

export type LocalShellExecOutput = {
  executable: string;
  argv: string[];
  cwd: string;
  exit_code: number | null;
  signal?: string | null;
  stdout: string;
  stderr: string;
  timed_out: boolean;
  stdout_truncated?: boolean;
  stderr_truncated?: boolean;
};

export type LocalDevServerStartOutput = {
  server_id: string;
  pid: number;
  host: string;
  port: number;
  cwd: string;
  started_at: string;
  url?: string;
};

export type LocalDevServerStopOutput = {
  server_id: string;
  stopped_at: string;
};

export type LocalActionResponseBase<TAction extends LocalActionType, TOutput> = {
  request_id: string;
  action: TAction;
  status: "completed";
  completed_at: string;
  attribution: LocalActionAttribution;
  lease: LocalActionLeaseBinding;
  output: TOutput;
  audit_events: LocalActionResponseAuditEvents;
};

export type LocalActionResponsePayload =
  | LocalActionResponseBase<"local.filesystem.read", LocalFilesystemReadOutput>
  | LocalActionResponseBase<"local.filesystem.list", LocalFilesystemListOutput>
  | LocalActionResponseBase<"local.filesystem.write", LocalFilesystemWriteOutput>
  | LocalActionResponseBase<"local.filesystem.patch", LocalFilesystemPatchOutput>
  | LocalActionResponseBase<"local.git.status", LocalGitStatusOutput>
  | LocalActionResponseBase<"local.git.diff", LocalGitDiffOutput>
  | LocalActionResponseBase<"local.shell.exec", LocalShellExecOutput>
  | LocalActionResponseBase<"local.dev_server.start", LocalDevServerStartOutput>
  | LocalActionResponseBase<"local.dev_server.stop", LocalDevServerStopOutput>;

export type LocalActionErrorCode =
  | "local_capability_lease_missing"
  | "local_capability_lease_expired"
  | "local_capability_lease_revoked"
  | "local_capability_session_mismatch"
  | "local_capability_workspace_mismatch"
  | "local_capability_provider_mismatch"
  | "local_capability_scope_not_granted"
  | "local_capability_sandbox_denied"
  | "local_capability_approval_required"
  | "local_capability_approval_mismatch"
  | "local_capability_path_denied"
  | "local_capability_expected_hash_mismatch"
  | "local_capability_output_limit_exceeded"
  | "local_capability_timeout"
  | "local_capability_cancelled"
  | "local_capability_command_denied"
  | "local_capability_process_failed"
  | "local_capability_dev_server_exists"
  | "local_capability_dev_server_not_found"
  | "local_capability_action_failed";

export type LocalActionError = {
  code: LocalActionErrorCode;
  message: string;
  retryable: boolean;
  details?: Record<string, unknown>;
};

export type LocalActionErrorPayload = {
  request_id: string;
  action: LocalActionType;
  status: "failed" | "cancelled" | "timed_out";
  failed_at: string;
  attribution: LocalActionAttribution;
  lease?: LocalActionLeaseBinding;
  error: LocalActionError;
  audit_events: LocalActionErrorAuditEvents;
};

export type HarnessUsageSnapshot = {
  scope?: "turn" | "conversation";
  status?: "complete" | "partial" | "unavailable";
  actor?: "root";
  native_reference?: string;
  native_execution_reference?: string;
  source?: string;
  cached_input_tokens?: number;
  cache_creation_input_tokens?: number;
  reasoning_output_tokens?: number;
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  cost_usd?: number;
};

export type HarnessContextUsage = z.infer<typeof harnessContextUsageSchema>;

export type HarnessTurnFinalOutput = {
  context?: HarnessContextUsage;
  content_ref?: HarnessContentReference;
  final_text?: string;
  final_text_truncated?: boolean;
  final_text_ref?: HarnessContentReference;
  structured_output?: unknown;
  diff_summary?: string;
  changed_files?: Array<{path: string; change_type: "added" | "modified" | "deleted" | "renamed"}>;
  artifact_refs?: Array<{id: string; kind: "diff" | "file" | "log" | "image" | "other"; label?: string; size_bytes?: number}>;
  usage?: HarnessUsageSnapshot;
  exit_reason?: string;
  /** The turn ended before the native agent recorded its user prompt; the control plane may resend that prompt. */
  prompt_dropped?: true;
};

export type HcpExtensionEventData = {
  summary?: string;
  fields?: Record<string, unknown>;
};

export type HcpKnownEventData = Record<string, unknown>;

export type HcpRawDiagnosticPayload = {
  source: string;
  payload: Record<string, unknown>;
};

export type HcpHarnessEventPayload = {
  session_id: string;
  turn_id?: string;
  sequence: number;
  event_type: HcpEventType;
  created_at: string;
  data: HcpKnownEventData | HcpExtensionEventData;
  raw?: HcpRawDiagnosticPayload;
};

type HcpSessionSnapshotBase = {
  command_id: string;
  session_id: string;
  generated_at: string;
  from_sequence: number;
  through_sequence: number;
  events: HcpHarnessEventPayload[];
  tombstones: Array<{
    entity_type: "session" | "turn" | "item";
    entity_id: string;
    deleted_at: string;
  }>;
};

export type HcpSessionSnapshotPayload =
  | (HcpSessionSnapshotBase & {
      completeness: "complete";
      omission_semantics: "replace";
      from_sequence: 1;
    })
  | (HcpSessionSnapshotBase & {
      completeness: "partial";
      omission_semantics: "preserve";
      reason: "retention_gap" | "size_limit";
    });

const nonEmptyStringSchema = z.string().min(1);
const timestampSchema = z.string().datetime({ offset: true });
const metadataSchema = z.record(z.string(), z.unknown());
const unknownRecordSchema = z.record(z.string(), z.unknown());
const stringRecordSchema = z.record(z.string(), z.string());
const harnessOptionValueSchema = z.union([z.string(), z.boolean(), z.number()]);
const streamableHttpUrlSchema = z.string().url().refine(
  (value: string): boolean => {
    try {
      const url: URL = new URL(value);
      return url.protocol === "http:" || url.protocol === "https:";
    } catch (error: unknown) {
      if (error instanceof TypeError) {
        return false;
      }
      throw error;
    }
  },
  { message: "Streamable HTTP MCP attachment URLs must use http or https." },
);

export const hcpVersionSchema = z.literal(HCP_VERSION);

export const HCP_CANONICAL_ERROR_CODES = [
  "auth_required",
  "quota_exceeded",
  "rate_limited",
  "native_history_unusable",
  "model_unavailable",
  "sandbox_refused",
  "worktree_busy",
  "provider_internal",
] as const;

export const hcpCanonicalErrorCodeSchema = z.enum(HCP_CANONICAL_ERROR_CODES);
export type HcpCanonicalErrorCode = z.infer<typeof hcpCanonicalErrorCodeSchema>;

export const hcpErrorSchema = z
  .object({
    code: nonEmptyStringSchema,
    message: nonEmptyStringSchema,
    retryable: z.boolean(),
    details: unknownRecordSchema.optional(),
  })
  .strict();

export const hcpCommandAckPayloadSchema = z
  .object({
    command_id: nonEmptyStringSchema,
    accepted_at: timestampSchema,
    duplicate: z.boolean(),
  })
  .strict();

export const hcpCommandNackPayloadSchema = z
  .object({
    command_id: nonEmptyStringSchema,
    rejected_at: timestampSchema,
    error: hcpErrorSchema,
    /** The runner refused the command before it had any effect; nothing needs cleanup. */
    not_applied: z.literal(true).optional(),
  })
  .strict();

export const hcpAckPayloadSchema = hcpCommandAckPayloadSchema;
export const hcpNackPayloadSchema = hcpCommandNackPayloadSchema;

export const hcpHostResumeCursorSchema = z
  .object({
    sessions: z
      .array(
        z
          .object({
            session_id: nonEmptyStringSchema,
            last_event_sequence: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .default([]),
  })
  .strict();

export const hcpHostEventsCommittedPayloadSchema = hcpHostResumeCursorSchema;

export const hcpHostRetainedEventRangesSchema = z
  .object({
    sessions: z
      .array(
        z
          .object({
            session_id: nonEmptyStringSchema,
            first_event_sequence: z.number().int().positive(),
            last_event_sequence: z.number().int().positive(),
          })
          .strict()
          .refine((range): boolean => range.first_event_sequence <= range.last_event_sequence, {
            message: "Retained event range must not end before it starts.",
          }),
      )
      .default([]),
  })
  .strict();

export const hcpHostHelloPayloadSchema = z
  .object({
    runner_id: nonEmptyStringSchema,
    host_id: nonEmptyStringSchema,
    runner_version: nonEmptyStringSchema,
    supported_protocol_versions: z.array(hcpVersionSchema).min(1),
    capabilities: z.array(nonEmptyStringSchema),
    retained_events: hcpHostRetainedEventRangesSchema.optional(),
  })
  .strict();

export const hcpHostAcceptedPayloadSchema = z
  .object({
    protocol_version: hcpVersionSchema,
    heartbeat_interval_seconds: z.number().int().positive(),
    // Health sampling may spawn a short OS query; the floor keeps it a low-frequency report.
    machine_health_interval_seconds: z.number().int().min(60).max(86_400).optional(),
    provider_authentication: z.literal(true).optional(),
    local_servers: z.literal(true).optional(),
    local_server_events: z.literal(true).optional(),
    resume: hcpHostResumeCursorSchema.optional(),
  })
  .strict()
  .refine(accepted => !accepted.local_server_events || accepted.local_servers, "local_server_events needs local_servers.")
  .meta({ dependentRequired: { local_server_events: ["local_servers"] } });

export const hcpHostRejectedPayloadSchema = z
  .object({
    reason: nonEmptyStringSchema,
    supported_protocol_versions: z.array(hcpVersionSchema).optional(),
  })
  .strict();

const byteCountSchema = z.number().int().nonnegative();

export const hcpMachineHealthSchema = z
  .object({
    sampled_at: timestampSchema,
    cpu: z.object({ load_average_1m: z.number().nonnegative(), logical_cores: z.number().int().positive() }).strict().optional(),
    memory: z.object({
      total_bytes: byteCountSchema,
      available_bytes: byteCountSchema,
      pressure: z.enum(["normal", "warning", "critical"]),
    }).strict(),
    disks: z.array(z.object({
      workspace_ids: z.array(nonEmptyStringSchema).max(128),
      includes_runner_home: z.boolean(),
      total_bytes: byteCountSchema,
      free_bytes: byteCountSchema,
    }).strict()).max(129),
    conditions: z.array(z.enum(["memory_low", "disk_low"])).max(2),
  })
  .strict();

export const hcpHostHeartbeatPayloadSchema = z
  .object({
    host_id: nonEmptyStringSchema,
    status: z.enum(["online", "degraded", "draining"]),
    active_sessions: z.number().int().nonnegative(),
    machine_health: hcpMachineHealthSchema.optional(),
  })
  .strict();

export const localCapabilitySnapshotSchema = z
  .object({
    id: nonEmptyStringSchema,
    status: z.enum(["available", "unavailable", "disabled", "unknown"]),
    scopes: z.array(nonEmptyStringSchema),
    approval_required: z.boolean(),
    message: nonEmptyStringSchema.optional(),
  })
  .strict();

export const providerAuthSnapshotSchema = z
  .object({
    status: z.enum(["authenticated", "unauthenticated", "unknown"]),
    type: nonEmptyStringSchema.optional(),
    label: nonEmptyStringSchema.optional(),
    email: nonEmptyStringSchema.optional(),
    login_command: z.string().min(1).max(4096).optional(),
  })
  .strict()
  .refine(auth => auth.login_command === undefined || auth.status === "unauthenticated", {
    message: "A login command is only published for an unauthenticated provider.", path: ["login_command"],
  });

export const harnessOptionDescriptorSchema = z
  .object({
    id: nonEmptyStringSchema,
    label: nonEmptyStringSchema,
    role: z.enum(["reasoning_effort"]).optional(),
    type: z.enum(["select", "boolean", "number", "string"]),
    values: z
      .array(
        z
          .object({
            value: z.string(),
            label: nonEmptyStringSchema,
          })
          .strict(),
      )
      .optional(),
    default_value: harnessOptionValueSchema.optional(),
    current_value: harnessOptionValueSchema.optional(),
    prompt_injected_values: z.array(z.string()).optional(),
  })
  .strict();

export const harnessModelSchema = z
  .object({
    id: nonEmptyStringSchema,
    label: nonEmptyStringSchema,
    is_default: z.boolean().optional(),
    capabilities: z
      .object({
        option_descriptors: z.array(harnessOptionDescriptorSchema),
        image_input: z.boolean().optional(),
      })
      .strict(),
  })
  .strict();

export const harnessProviderSnapshotSchema = z
  .object({
    execution_capabilities: z.object({
      execution_profiles: z.array(harnessExecutionProfileCapabilitiesSchema).min(1).max(16).refine(profiles => new Set(profiles.map(profile => profile.id)).size === profiles.length, "Execution profiles must have unique identities.").optional(),
      native_work: z.boolean().optional(),
      context_usage: z.boolean().optional(),
      portable_history: z.boolean().optional(),
      session_events: z.boolean().optional(),
      instruction_placements: z.array(harnessInstructionPlacementSchema).min(1).max(2)
        .refine(placements => new Set(placements).size === placements.length, "Instruction placements must be unique.")
        .meta({uniqueItems: true}).optional(),
      configuration_inheritance_options: z.array(harnessConfigurationInheritanceSchema).min(1).max(16).optional(),
      configuration_inheritance: harnessConfigurationInheritanceSchema.optional(),
      streaming: z.boolean(),
      multi_turn: z.boolean(),
      session_continuation: z.boolean(),
      plan_mode: z.boolean().optional(),
      native_history: z.boolean().optional(),
      empty_conversation: z.boolean().optional(),
      file_inputs: harnessFileInputCapabilitiesSchema.optional(),
      owned_image_inputs: harnessOwnedImageInputsSchema.optional(),
      session_skills: z.boolean().optional(),
      prompt_context: z.boolean().optional(),
      structured_output: z.boolean().optional(),
      live_history_read: z.boolean().optional(),
      native_history_injection: z.boolean().optional(),
      history_pagination: z.boolean().optional(),
      conversation_rollback: z.boolean().optional(),
      conversation_fork: z.boolean().optional(),
      active_steering: z.boolean().optional(),
      manual_compaction: z.boolean().optional(),
      content_retrieval: z.boolean().optional(),
      sandbox_modes: z.array(z.enum(["read_only", "workspace_write", "danger_full_access"])),
      approval_policies: z.array(z.enum(["ask", "auto_edits", "full_access"])),
    }).strict().optional(),
    provider_instance_id: nonEmptyStringSchema,
    driver_kind: nonEmptyStringSchema,
    display_name: nonEmptyStringSchema.optional(),
    vendor: nonEmptyStringSchema.optional(),
    accent_color: nonEmptyStringSchema.optional(),
    enabled: z.boolean(),
    installed: z.boolean(),
    version: nonEmptyStringSchema.optional(),
    status: z.enum(["ready", "unavailable", "unauthenticated", "disabled", "error", "unknown"]),
    availability: z.enum(["available", "unavailable"]),
    message: nonEmptyStringSchema.optional(),
    checked_at: timestampSchema.optional(),
    continuation_group_key: nonEmptyStringSchema.optional(),
    auth: providerAuthSnapshotSchema.optional(),
    authentication: providerAuthenticationSchema.optional(),
    models: z.array(harnessModelSchema),
    hidden_models: z.array(z.string()).optional(),
    model_order: z.array(z.string()).optional(),
    favorite_models: z.array(z.string()).optional(),
    local_capabilities: z.array(nonEmptyStringSchema).optional(),
    version_advisory: z
      .object({
        level: z.enum(["info", "warning", "blocking"]),
        message: nonEmptyStringSchema,
      })
      .strict()
      .nullable()
      .optional(),
    update_state: z
      .object({
        available: z.boolean(),
        latest_version: nonEmptyStringSchema.optional(),
        command: nonEmptyStringSchema.optional(),
      })
      .strict()
      .nullable()
      .optional(),
  })
  .strict()
  .refine(provider => provider.authentication?.status !== "observed"
    || provider.authentication.binding.provider_instance_id === provider.provider_instance_id, {
    message: "An authentication binding belongs to its own provider instance.", path: ["authentication", "binding", "provider_instance_id"],
  });

export const hcpWorkspaceSchema = z
  .object({
    id: nonEmptyStringSchema,
    path: nonEmptyStringSchema,
    git_remote: nonEmptyStringSchema.optional(),
    git: hcpWorkspaceGitSchema.optional(),
    display_name: z.string().trim().min(1).max(100).optional(),
  })
  .strict();

export const hcpMcpStdioProfileSnapshotSchema = z
  .object({
    id: nonEmptyStringSchema,
    provider_instance_ids: z.array(nonEmptyStringSchema),
    allowed_tools: z.array(nonEmptyStringSchema).optional(),
    denied_tools: z.array(nonEmptyStringSchema).optional(),
  })
  .strict();

export const hcpWorkspaceManagementSchema = z.object({
  revision: z.string().min(1).max(100),
  allowed_roots: z.array(z.string().min(1).max(4096)).max(32),
  directory_browsing: z.literal(true).optional(),
}).strict();
export type HcpWorkspaceManagement = z.infer<typeof hcpWorkspaceManagementSchema>;
export const hcpWorkspaceOperationSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("list") }).strict(),
  z.object({ kind: z.literal("browse"), path: z.string().min(1).max(4096).optional(), cursor: z.string().min(1).max(4096).optional() }).strict(),
  z.object({ kind: z.literal("add"), path: z.string().min(1).max(4096), display_name: z.string().trim().min(1).max(100) }).strict(),
  z.object({ kind: z.literal("rename"), id: z.string().min(1).max(200), display_name: z.string().trim().min(1).max(100) }).strict(),
  z.object({ kind: z.literal("remove"), id: z.string().min(1).max(200) }).strict(),
]);
export type HcpWorkspaceOperation = z.infer<typeof hcpWorkspaceOperationSchema>;
export const hcpWorkspacesRequestPayloadSchema = z.object({
  expected_revision: z.string().min(1).max(100),
  expires_at: timestampSchema,
  operation: hcpWorkspaceOperationSchema,
}).strict();
export type HcpWorkspacesRequestPayload = z.infer<typeof hcpWorkspacesRequestPayloadSchema>;
export const hcpWorkspacesResultPayloadSchema = z.object({
  request_id: nonEmptyStringSchema,
  outcome: z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("success") }).strict(),
    z.object({ kind: z.literal("directory"), path: z.string().min(1).max(4096), parent: z.string().min(1).max(4096).optional(),
      entries: z.array(z.object({ name: z.string().min(1).max(4096), path: z.string().min(1).max(4096) }).strict()).max(200),
      next_cursor: z.string().min(1).max(4096).optional(),
    }).strict(),
    z.object({ kind: z.literal("error"), message: z.string().min(1).max(1000) }).strict(),
  ]),
  management: hcpWorkspaceManagementSchema,
  workspaces: z.array(hcpWorkspaceSchema).max(128),
}).strict();
export type HcpWorkspacesResultPayload = z.infer<typeof hcpWorkspacesResultPayloadSchema>;

/** Coding agents the runner can install from its own release table; the app names one, never a package, version or path. */
export const HCP_PROVIDER_SETUP_AGENTS = ["claude", "codex", "opencode"] as const;
export const hcpProviderSetupAgentSchema = z.enum(HCP_PROVIDER_SETUP_AGENTS);
export type HcpProviderSetupAgent = z.infer<typeof hcpProviderSetupAgentSchema>;
/** Remote setup policy published in capabilities. An empty list means the machine's user has not allowed remote setup. */
export const hcpProviderSetupSchema = z.object({
  agents: z.array(z.object({agent: hcpProviderSetupAgentSchema, version: z.string().min(1).max(100)}).strict())
    .max(HCP_PROVIDER_SETUP_AGENTS.length)
    .refine(agents => new Set(agents.map(entry => entry.agent)).size === agents.length, "Provider setup agents must be unique."),
}).strict();
export type HcpProviderSetup = z.infer<typeof hcpProviderSetupSchema>;
export const hcpProviderSetupRequestPayloadSchema = z.object({
  agent: hcpProviderSetupAgentSchema,
  action: z.enum(["install", "update"]),
  expires_at: timestampSchema,
}).strict();
export type HcpProviderSetupRequestPayload = z.infer<typeof hcpProviderSetupRequestPayloadSchema>;
export const hcpProviderSetupOutcomeSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("installed"),
    version: z.string().min(1).max(100),
    /** False when the agent already reported this version and nothing was installed or reconfigured. */
    changed: z.boolean(),
    status: harnessProviderSnapshotSchema.shape.status,
    login_command: z.string().min(1).max(4096).optional(),
  }).strict().refine(outcome => outcome.login_command === undefined || outcome.status === "unauthenticated", {
    message: "A login command is only returned for an unauthenticated provider.", path: ["login_command"],
  }),
  z.object({
    kind: z.literal("refused"),
    reason: z.enum(["remote_setup_disabled", "agent_not_allowed", "already_installed", "request_expired", "unsupported_platform", "request_id_reused"]),
    message: z.string().min(1).max(1000),
  }).strict(),
  z.object({
    kind: z.literal("failed"),
    reason: z.enum(["install_failed", "verification_failed", "configuration_failed"]),
    message: z.string().min(1).max(1000),
  }).strict(),
]);
export type HcpProviderSetupOutcome = z.infer<typeof hcpProviderSetupOutcomeSchema>;
export const hcpProviderSetupResultPayloadSchema = z.object({
  request_id: nonEmptyStringSchema,
  agent: hcpProviderSetupAgentSchema,
  action: hcpProviderSetupRequestPayloadSchema.shape.action,
  outcome: hcpProviderSetupOutcomeSchema,
}).strict();
export type HcpProviderSetupResultPayload = z.infer<typeof hcpProviderSetupResultPayloadSchema>;

export const hcpHostCapabilitiesUpdatedPayloadSchema = z
  .object({
    providers: z.array(harnessProviderSnapshotSchema),
    local_capabilities: z.array(localCapabilitySnapshotSchema),
    workspaces: z.array(hcpWorkspaceSchema),
    workspace_management: hcpWorkspaceManagementSchema.optional(),
    provider_setup: hcpProviderSetupSchema.optional(),
    mcp_stdio_profiles: z.array(hcpMcpStdioProfileSnapshotSchema).optional(),
  })
  .strict();

export const hcpHostReplayUnavailablePayloadSchema = z
  .object({
    session_id: nonEmptyStringSchema,
    requested_after_sequence: z.number().int().nonnegative(),
    reason: z.enum(["no_retained_events", "cursor_outside_retention"]),
    retained_range: z
      .object({
        first_event_sequence: z.number().int().positive(),
        last_event_sequence: z.number().int().positive(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const harnessProviderReferenceSchema = z
  .object({
    execution_host_id: nonEmptyStringSchema,
    provider_instance_id: nonEmptyStringSchema,
    driver_kind: nonEmptyStringSchema,
    continuation_group_key: nonEmptyStringSchema.optional(),
  })
  .strict();

export const harnessModelSelectionSchema = z
  .object({
    model: nonEmptyStringSchema,
    options: z
      .array(
        z
          .object({
            id: nonEmptyStringSchema,
            value: harnessOptionValueSchema,
          })
          .strict(),
      )
      .optional(),
  })
  .strict();

export const workspacePreflightSchema = z
  .object({
    workspace_id: nonEmptyStringSchema,
    expected_git_remote: nonEmptyStringSchema.optional(),
    expected_root_commit: z.string().regex(/^[0-9a-f]{40,64}$/).optional(),
    expected_branch: nonEmptyStringSchema.optional(),
    allow_dirty_worktree: z.boolean().optional(),
    required_paths: z.array(nonEmptyStringSchema).optional(),
  })
  .strict();

export const workspacePreflightCompletedSchema = z
  .object({
    workspace_id: nonEmptyStringSchema,
    cwd: nonEmptyStringSchema,
    branch: nonEmptyStringSchema.optional(),
    commit: nonEmptyStringSchema.optional(),
    root_commit: z.string().regex(/^[0-9a-f]{40,64}$/).optional(),
    dirty: z.boolean().optional(),
    remote: nonEmptyStringSchema.optional(),
    result: z.enum(["passed", "failed", "warning"]),
    message: nonEmptyStringSchema.optional(),
  })
  .strict();

export const commandPolicySchema = z
  .object({
    allowed_executables: z.array(nonEmptyStringSchema).optional(),
    denied_executables: z.array(nonEmptyStringSchema).optional(),
    argv_patterns: z.array(nonEmptyStringSchema).optional(),
    cwd_policy: z.literal("selected_workspace_only"),
    env_policy: z.enum(["minimal", "allowlisted"]),
    allow_shell: z.boolean(),
    timeout_seconds: z.number().int().positive(),
    network_policy: z.enum(["inherit", "disabled", "allowlisted"]),
  })
  .strict();

export const localCapabilityGrantSchema = z
  .object({
    id: nonEmptyStringSchema,
    scopes: z.array(nonEmptyStringSchema),
    approval_policy: z.enum(["ask", "auto_edits", "full_access"]).optional(),
    command_policy: commandPolicySchema.optional(),
    max_calls: z.number().int().positive().optional(),
  })
  .strict();

export const localCapabilityLeaseSchema = z
  .object({
    lease_id: nonEmptyStringSchema,
    actor_id: nonEmptyStringSchema.optional(),
    hcp_session_id: nonEmptyStringSchema,
    execution_host_id: nonEmptyStringSchema,
    provider_instance_id: nonEmptyStringSchema,
    workspace_id: nonEmptyStringSchema,
    issued_at: timestampSchema,
    expires_at: timestampSchema,
    policy_version: nonEmptyStringSchema,
    capabilities: z.array(localCapabilityGrantSchema),
  })
  .strict();

export const mcpProofOfPossessionSchema = z
  .object({
    scheme: z.literal("runner_signed_request"),
    key_id: nonEmptyStringSchema,
    required_headers: z.array(nonEmptyStringSchema).min(1),
  })
  .strict();

export const streamableHttpMcpServerAttachmentSchema = z
  .object({
    name: nonEmptyStringSchema,
    transport: z.literal("streamable_http"),
    url: streamableHttpUrlSchema,
    headers: stringRecordSchema,
    lease_id: nonEmptyStringSchema,
    proof_of_possession: mcpProofOfPossessionSchema,
    expires_at: timestampSchema.optional(),
    allowed_tools: z.array(nonEmptyStringSchema).optional(),
    denied_tools: z.array(nonEmptyStringSchema).optional(),
  })
  .strict();

export const runnerStdioMcpProfileAttachmentSchema = z
  .object({
    name: nonEmptyStringSchema,
    transport: z.literal("runner_stdio_profile"),
    profile_id: nonEmptyStringSchema,
    allowed_tools: z.array(nonEmptyStringSchema).optional(),
    denied_tools: z.array(nonEmptyStringSchema).optional(),
  })
  .strict();

export const mcpServerAttachmentSchema = z.discriminatedUnion("transport", [
  streamableHttpMcpServerAttachmentSchema,
  runnerStdioMcpProfileAttachmentSchema,
]);

export const HARNESS_IMAGE_MAX_BYTES = 384 * 1024;
export const HARNESS_IMAGE_MIME_TYPES = HARNESS_OWNED_IMAGE_MIME_TYPES;
export const hcpImageInputSchema = z.object({mime_type: z.enum(HARNESS_IMAGE_MIME_TYPES),
  data_base64: z.string().min(4).max(HARNESS_IMAGE_MAX_BYTES * 4 / 3).regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)}).strict();
export type HcpImageInput = z.infer<typeof hcpImageInputSchema>;
/** An observed root configuration does not rewrite the settings of already running work. */
export const harnessEffectiveSettingsSchema = z.object({scope: z.literal("root"), source: z.literal("native"),
  model_selection: harnessModelSelectionSchema, mode: z.enum(["execute", "plan"]),
  approval_options: harnessApprovalOptionsSchema.optional(),
  approval_reviewer: z.enum(["user", "native_auto"]).optional(),
  approval_policy: z.enum(["ask", "auto_edits", "full_access"]),
  sandbox_mode: z.enum(["read_only", "workspace_write", "danger_full_access"]), sandbox_options: harnessSandboxOptionsSchema.optional()}).strict();
export type HarnessEffectiveSettings = z.infer<typeof harnessEffectiveSettingsSchema>;
/** Native model-option evidence does not imply policy or sandbox readback. */
export const harnessEffectiveModelOptionsSchema = z.object({scope: z.literal("root"), source: z.literal("native"),
  model_selection: harnessModelSelectionSchema}).strict();
export type HarnessEffectiveModelOptions = z.infer<typeof harnessEffectiveModelOptionsSchema>;
const harnessImagesSchema = z.array(hcpImageInputSchema).min(1).max(4).refine(images =>
  images.reduce((bytes, image) => bytes + image.data_base64.length, 0) <= HARNESS_IMAGE_MAX_BYTES * 4 / 3, "Image aggregate exceeds the transport limit.");

function validateImageAdmission(input: {images?: HcpImageInput[] | undefined; image_files?: HarnessImageFileReference[] | undefined}, ctx: z.RefinementCtx): void {
  const inline = input.images ?? [], owned = input.image_files ?? [];
  const bytes = inline.reduce((sum, image) => sum + image.data_base64.length / 4 * 3 - (image.data_base64.endsWith("==") ? 2 : image.data_base64.endsWith("=") ? 1 : 0), 0) + owned.reduce((sum, image) => sum + image.byte_length, 0);
  if (inline.length + owned.length > HARNESS_OWNED_IMAGE_MAX_COUNT || bytes > HARNESS_OWNED_IMAGE_MAX_TOTAL_BYTES)
    ctx.addIssue({code: "custom", message: "Combined native images exceed their count or byte bound."});
}

export const hcpSessionStartPayloadSchema = z
  .object({
    required_authentication: providerAuthenticationBindingSchema.optional(),
    expected_native_reference: nonEmptyStringSchema.max(512).optional(),
    policy_control_authority: harnessNativePolicyControlAuthoritySchema.optional(),
    conversation_transition: z.object({transition_id: z.string().min(1).max(512), expected_history_hash: z.string().regex(/^[a-f0-9]{64}$/),
      change: z.enum(["policy", "mcp_catalog"]).optional()}).strict().optional(),
    instructions: harnessInstructionsSchema.optional(),
    execution_profile: harnessExecutionProfileIdSchema.optional(),
    configuration_inheritance: harnessConfigurationInheritanceSchema.optional(),
    session_id: nonEmptyStringSchema,
    workspace_id: nonEmptyStringSchema,
    provider_instance_id: nonEmptyStringSchema,
    driver_kind: nonEmptyStringSchema,
    continuation_group_key: nonEmptyStringSchema.optional(),
    cwd: nonEmptyStringSchema,
    sandbox_mode: z.enum(["read_only", "workspace_write", "danger_full_access"]),
    sandbox_options: harnessSandboxOptionsSchema.optional(),
    approval_policy: z.enum(["ask", "auto_edits", "full_access"]),
    continue_session: z.boolean(),
    tool_selection: harnessToolSelectionSchema.optional(),
    approval_options: harnessApprovalOptionsSchema.optional(),
  approval_reviewer: z.enum(["user", "native_auto"]).optional(),
    model_selection: harnessModelSelectionSchema,
    workspace_preflight: workspacePreflightSchema.optional(),
    workspace_isolation: harnessWorkspaceIsolationSchema.optional(),
    local_capability_lease: localCapabilityLeaseSchema.optional(),
    mcp_servers: z.array(mcpServerAttachmentSchema),
    /** Installed for this session only; not part of the native continuation binding. */
    skills: harnessSessionSkillsSchema.optional(),
    first_turn: z.object({
      turn_id: nonEmptyStringSchema,
      input: z.string(),
      not_after: timestampSchema,
      mode: z.enum(["execute", "plan"]).optional(),
      images: harnessImagesSchema.optional(),
      image_files: harnessImageFilesSchema.optional(),
      files: harnessTurnFilesSchema.optional(),
      context: harnessPromptContextSchema.optional(),
      output_schema: harnessOutputSchemaSchema.optional(),
    }).strict().superRefine((value, ctx) => {
      validateImageAdmission(value, ctx);
      if (value.output_schema && value.mode === "plan") {
        ctx.addIssue({ code: "custom", path: ["output_schema"], message: "Structured output schema requires Execute mode." });
      }
    }).optional(),
  })
  .strict().superRefine((value, ctx) => {
    if (value.required_authentication && value.required_authentication.provider_instance_id !== value.provider_instance_id)
      ctx.addIssue({code: "custom", path: ["required_authentication", "provider_instance_id"], message: "The required authentication belongs to another provider instance."});
    if (value.expected_native_reference && (!value.continue_session || !value.continuation_group_key || value.first_turn))
      ctx.addIssue({code: "custom", path: ["expected_native_reference"], message: "Expected native identity requires an explicit no-model retained continuation."});
    if (value.policy_control_authority) {
      if (value.execution_profile !== "interactive" || !value.continuation_group_key)
        ctx.addIssue({code: "custom", path: ["policy_control_authority"], message: "Native policy controls require an interactive retained conversation."});
      const initial = `${value.approval_policy}:${value.approval_reviewer ?? "user"}`;
      if (!value.policy_control_authority.allowed_selections.some(selection => nativePolicySelectionKey(selection) === initial))
        ctx.addIssue({code: "custom", path: ["policy_control_authority"], message: "The initial policy must be inside its explicit control authority."});
    }
    if (value.conversation_transition && (!value.continue_session || !value.continuation_group_key || value.first_turn))
      ctx.addIssue({code: "custom", message: "A conversation transition requires explicit continuation and cannot include a model turn."});
    if (value.workspace_isolation?.cleanup === "delete_on_exit" && value.continuation_group_key)
      ctx.addIssue({code: "custom", path: ["workspace_isolation", "cleanup"], message: "Cannot combine delete_on_exit worktree cleanup with a retained continuation_group_key."});
  });

export const hcpSessionSnapshotRequestPayloadSchema = z
  .object({
    session_id: nonEmptyStringSchema,
  })
  .strict();

export const hcpTurnSendPayloadSchema = z
  .object({
    session_id: nonEmptyStringSchema,
    turn_id: nonEmptyStringSchema,
    input: z.string(),
    action: z.enum(["prompt", "compact"]).optional(),
    goal: harnessNativeGoalRequestSchema.optional(),
    mode: z.enum(["execute", "plan"]).optional(),
    images: harnessImagesSchema.optional(),
    image_files: harnessImageFilesSchema.optional(),
    files: harnessTurnFilesSchema.optional(),
    context: harnessPromptContextSchema.optional(),
    output_schema: harnessOutputSchemaSchema.optional(),
    model_selection: harnessModelSelectionSchema.optional(),
  })
  .strict().superRefine((value, ctx) => {
    validateImageAdmission(value, ctx);
    if (value.action === "compact" && (value.goal || value.input !== "" || value.images?.length || value.image_files?.length || value.files?.length || value.context || value.output_schema || value.mode === "plan"))
      ctx.addIssue({code: "custom", message: "Compaction accepts no prompt, images, files, context, output_schema or Plan mode."});
    if (value.goal?.action === "resume" && (value.input !== "" || value.images?.length || value.image_files?.length || value.files?.length || value.context || value.output_schema))
      ctx.addIssue({code: "custom", message: "Native goal resumption accepts no new prompt, context or output_schema."});
    if (value.goal && value.mode === "plan") ctx.addIssue({code: "custom", message: "Native goal admission requires Execute mode."});
    if (value.output_schema && value.mode === "plan")
      ctx.addIssue({code: "custom", path: ["output_schema"], message: "Structured output schema requires Execute mode."});
  });

export const hcpTurnCancelPayloadSchema = z
  .object({
    session_id: nonEmptyStringSchema,
    turn_id: nonEmptyStringSchema,
    reason: nonEmptyStringSchema.optional(),
  })
  .strict();

export const hcpSessionStopPayloadSchema = z
  .object({
    session_id: nonEmptyStringSchema,
    reason: nonEmptyStringSchema.optional(),
    cleanup_worktree: z.boolean().optional(),
  })
  .strict();

const rejectionFeedbackContract = {allOf: [{if: {required: ["feedback"]},
  then: {properties: {decision: {enum: [...HARNESS_REJECTION_DECISIONS]}}}}]};
function refineRejectionFeedback(value: {decision: HarnessApprovalDecision; feedback?: string | undefined}, context: z.RefinementCtx): void {
  if (value.feedback !== undefined && !HARNESS_REJECTION_DECISIONS.includes(value.decision))
    context.addIssue({code: "custom", path: ["feedback"], message: "Feedback requires a rejection decision."});
}
export const hcpApprovalResponsePayloadSchema = z.object({
  request_id: nonEmptyStringSchema, session_id: nonEmptyStringSchema, turn_id: nonEmptyStringSchema,
  action_hash: nonEmptyStringSchema, decision: harnessApprovalDecisionSchema,
  actor_id: nonEmptyStringSchema, feedback: z.string().min(1).max(8192).optional(),
}).strict().superRefine(refineRejectionFeedback).meta(rejectionFeedbackContract);

const inputResponseFieldsSchema = z
  .object({
    request_id: nonEmptyStringSchema,
    session_id: nonEmptyStringSchema,
    actor_id: nonEmptyStringSchema,
    value: z.unknown().optional(),
    cancelled: z.boolean().optional(),
  })
  .strict();
export const hcpInputResponsePayloadSchema = z.union([
  inputResponseFieldsSchema.extend({turn_id: nonEmptyStringSchema, request_scope: z.literal("turn").optional()}),
  inputResponseFieldsSchema.extend({request_scope: z.literal("session")}),
]);

export const toolServersDetachPayloadSchema = z
  .object({
    session_id: nonEmptyStringSchema,
    names: z.array(nonEmptyStringSchema).min(1),
    reason: nonEmptyStringSchema.optional(),
  })
  .strict();

const localActionProtocolCapabilityIdSchema = z.enum(["filesystem", "git", "shell", "dev_server"]);
const localActionTypeSchema = z.enum(LOCAL_ACTION_TYPES);
const localActionErrorCodeSchema = z.enum([
  "local_capability_lease_missing",
  "local_capability_lease_expired",
  "local_capability_lease_revoked",
  "local_capability_session_mismatch",
  "local_capability_workspace_mismatch",
  "local_capability_provider_mismatch",
  "local_capability_scope_not_granted",
  "local_capability_sandbox_denied",
  "local_capability_approval_required",
  "local_capability_approval_mismatch",
  "local_capability_path_denied",
  "local_capability_expected_hash_mismatch",
  "local_capability_output_limit_exceeded",
  "local_capability_timeout",
  "local_capability_cancelled",
  "local_capability_command_denied",
  "local_capability_process_failed",
  "local_capability_dev_server_exists",
  "local_capability_dev_server_not_found",
  "local_capability_action_failed",
]);

const localActionAttributionSchema = z
  .object({
    session_id: nonEmptyStringSchema,
    turn_id: nonEmptyStringSchema,
    workspace_id: nonEmptyStringSchema,
    provider_instance_id: nonEmptyStringSchema,
  })
  .strict();

const localActionLeaseBindingSchema = z
  .object({
    lease_id: nonEmptyStringSchema,
    capability_id: localActionProtocolCapabilityIdSchema,
    scope: nonEmptyStringSchema,
    hcp_session_id: nonEmptyStringSchema,
    execution_host_id: nonEmptyStringSchema,
    provider_instance_id: nonEmptyStringSchema,
    workspace_id: nonEmptyStringSchema,
    expires_at: timestampSchema.optional(),
  })
  .strict();

const localFilesystemReadLeaseBindingSchema = localActionLeaseBindingSchema.extend({
  capability_id: z.literal("filesystem"),
  scope: z.literal("workspace_read"),
});
const localFilesystemWriteLeaseBindingSchema = localActionLeaseBindingSchema.extend({
  capability_id: z.literal("filesystem"),
  scope: z.literal("workspace_write"),
});
const localGitReadLeaseBindingSchema = localActionLeaseBindingSchema.extend({
  capability_id: z.literal("git"),
  scope: z.literal("workspace_read"),
});
const localShellLeaseBindingSchema = localActionLeaseBindingSchema.extend({
  capability_id: z.literal("shell"),
  scope: z.literal("workspace"),
});
const localDevServerLeaseBindingSchema = localActionLeaseBindingSchema.extend({
  capability_id: z.literal("dev_server"),
  scope: z.literal("workspace"),
});

const localActionSandboxRequirementsSchema = z
  .object({
    mode: z.enum(["read_only", "workspace_write", "danger_full_access"]),
    workspace_root: nonEmptyStringSchema,
    cwd: nonEmptyStringSchema,
    requires_workspace_containment: z.literal(true),
  })
  .strict();

const localActionOutputLimitsSchema = z
  .object({
    content_bytes: z.number().int().positive().optional(),
    entries: z.number().int().positive().optional(),
    status_bytes: z.number().int().positive().optional(),
    diff_bytes: z.number().int().positive().optional(),
    stdout_bytes: z.number().int().positive().optional(),
    stderr_bytes: z.number().int().positive().optional(),
  })
  .strict();

const localFilesystemReadOutputLimitsSchema = localActionOutputLimitsSchema.extend({
  content_bytes: z.number().int().positive(),
});
const localFilesystemListOutputLimitsSchema = localActionOutputLimitsSchema.extend({
  entries: z.number().int().positive(),
});
const localGitStatusOutputLimitsSchema = localActionOutputLimitsSchema.extend({
  status_bytes: z.number().int().positive(),
});
const localGitDiffOutputLimitsSchema = localActionOutputLimitsSchema.extend({
  diff_bytes: z.number().int().positive(),
});
const localShellOutputLimitsSchema = localActionOutputLimitsSchema.extend({
  stdout_bytes: z.number().int().positive(),
  stderr_bytes: z.number().int().positive(),
});

const localActionCancellationSchema = z
  .object({
    cancellable: z.boolean(),
    timeout_ms: z.number().int().positive().optional(),
    token: nonEmptyStringSchema.optional(),
  })
  .strict();

const localActionApprovalBindingSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("not_required"),
    })
    .strict(),
  z
    .object({
      status: z.literal("approved"),
      request_id: nonEmptyStringSchema,
      action_hash: nonEmptyStringSchema,
      decision: z.enum(["accept", "accept_for_session"]),
      actor_id: nonEmptyStringSchema,
      approved_at: timestampSchema,
    })
    .strict(),
]);

const localActionApprovedBindingSchema = z
  .object({
    status: z.literal("approved"),
    request_id: nonEmptyStringSchema,
    action_hash: nonEmptyStringSchema,
    decision: z.enum(["accept", "accept_for_session"]),
    actor_id: nonEmptyStringSchema,
    approved_at: timestampSchema,
  })
  .strict();

const localActionAuditMappingSchema = z
  .object({
    started_event_type: z.literal("local_capability.action.started"),
    completed_event_type: z.literal("local_capability.action.completed"),
    failed_event_type: z.literal("local_capability.action.failed"),
  })
  .strict();

const localActionAuditEventRefSchema = z
  .object({
    event_type: z.enum([
      "local_capability.action.started",
      "local_capability.action.completed",
      "local_capability.action.failed",
    ]),
    sequence: z.number().int().positive().optional(),
  })
  .strict();

const localActionStartedAuditEventRefSchema = localActionAuditEventRefSchema.extend({
  event_type: z.literal("local_capability.action.started"),
});
const localActionCompletedAuditEventRefSchema = localActionAuditEventRefSchema.extend({
  event_type: z.literal("local_capability.action.completed"),
});
const localActionFailedAuditEventRefSchema = localActionAuditEventRefSchema.extend({
  event_type: z.literal("local_capability.action.failed"),
});

const localActionResponseAuditEventsSchema = z
  .object({
    started: localActionStartedAuditEventRefSchema.optional(),
    completed: localActionCompletedAuditEventRefSchema,
  })
  .strict();

const localActionErrorAuditEventsSchema = z
  .object({
    started: localActionStartedAuditEventRefSchema.optional(),
    failed: localActionFailedAuditEventRefSchema,
  })
  .strict();

const localFilesystemReadInputSchema = z
  .object({
    path: nonEmptyStringSchema,
    encoding: z.enum(["utf8", "base64"]).optional(),
    range: z
      .object({
        start: z.number().int().nonnegative().optional(),
        length: z.number().int().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

const localFilesystemListInputSchema = z
  .object({
    path: nonEmptyStringSchema,
    recursive: z.boolean().optional(),
    include_hidden: z.boolean().optional(),
    max_depth: z.number().int().positive().optional(),
  })
  .strict();

const localFilesystemWriteInputSchema = z
  .object({
    path: nonEmptyStringSchema,
    content: z.string(),
    encoding: z.enum(["utf8", "base64"]).optional(),
    mode: z.enum(["create", "overwrite"]),
    create_parents: z.boolean(),
    expected_base_hash: nonEmptyStringSchema.optional(),
  })
  .strict()
  .superRefine((input, context) => {
    if (input.mode === "overwrite" && input.expected_base_hash === undefined) {
      context.addIssue({
        code: "custom",
        path: ["expected_base_hash"],
        message: "Filesystem overwrite requests must bind an expected base hash.",
      });
    }
  });

const localFilesystemPatchInputSchema = z
  .object({
    path: nonEmptyStringSchema,
    expected_base_hash: nonEmptyStringSchema,
    patch: z
      .object({
        format: z.literal("unified_diff"),
        content: nonEmptyStringSchema,
      })
      .strict(),
    create_if_missing: z.boolean().optional(),
  })
  .strict();

const localGitStatusInputSchema = z
  .object({
    porcelain_version: z.enum(["v1", "v2"]),
    include_branch: z.boolean().optional(),
  })
  .strict();

const localGitDiffInputSchema = z
  .object({
    paths: z.array(nonEmptyStringSchema).optional(),
    staged: z.boolean().optional(),
    base_ref: nonEmptyStringSchema.optional(),
  })
  .strict();

const localShellExecInputSchema = z
  .object({
    executable: nonEmptyStringSchema,
    argv: z.array(z.string()),
    cwd: nonEmptyStringSchema,
    use_shell: z.boolean(),
    env: stringRecordSchema.optional(),
    stdin: z.string().optional(),
  })
  .strict();

const localDevServerStartInputSchema = z
  .object({
    server_id: nonEmptyStringSchema,
    executable: nonEmptyStringSchema,
    argv: z.array(z.string()),
    cwd: nonEmptyStringSchema,
    host: z.enum(["127.0.0.1", "localhost"]),
    port: z.number().int().min(1).max(65_535),
    use_shell: z.boolean(),
    env: stringRecordSchema.optional(),
    readiness: z
      .object({
        url: nonEmptyStringSchema.optional(),
        timeout_ms: z.number().int().positive(),
      })
      .strict()
      .optional(),
  })
  .strict();

const localDevServerStopInputSchema = z
  .object({
    server_id: nonEmptyStringSchema,
    signal: z.enum(["SIGTERM", "SIGKILL"]).optional(),
    timeout_ms: z.number().int().positive().optional(),
  })
  .strict();

const localActionRequestSharedShape = {
  request_id: nonEmptyStringSchema,
  issued_at: timestampSchema,
  attribution: localActionAttributionSchema,
  lease: localActionLeaseBindingSchema,
  sandbox: localActionSandboxRequirementsSchema,
  approval: localActionApprovalBindingSchema,
  output_limits: localActionOutputLimitsSchema,
  cancellation: localActionCancellationSchema,
  audit: localActionAuditMappingSchema,
};

export const localFilesystemReadRequestPayloadSchema = z
  .object({
    ...localActionRequestSharedShape,
    action: z.literal("local.filesystem.read"),
    lease: localFilesystemReadLeaseBindingSchema,
    output_limits: localFilesystemReadOutputLimitsSchema,
    input: localFilesystemReadInputSchema,
  })
  .strict();
export const localFilesystemListRequestPayloadSchema = z
  .object({
    ...localActionRequestSharedShape,
    action: z.literal("local.filesystem.list"),
    lease: localFilesystemReadLeaseBindingSchema,
    output_limits: localFilesystemListOutputLimitsSchema,
    input: localFilesystemListInputSchema,
  })
  .strict();
export const localFilesystemWriteRequestPayloadSchema = z
  .object({
    ...localActionRequestSharedShape,
    action: z.literal("local.filesystem.write"),
    lease: localFilesystemWriteLeaseBindingSchema,
    input: localFilesystemWriteInputSchema,
  })
  .strict();
export const localFilesystemPatchRequestPayloadSchema = z
  .object({
    ...localActionRequestSharedShape,
    action: z.literal("local.filesystem.patch"),
    lease: localFilesystemWriteLeaseBindingSchema,
    input: localFilesystemPatchInputSchema,
  })
  .strict();
export const localGitStatusRequestPayloadSchema = z
  .object({
    ...localActionRequestSharedShape,
    action: z.literal("local.git.status"),
    lease: localGitReadLeaseBindingSchema,
    output_limits: localGitStatusOutputLimitsSchema,
    input: localGitStatusInputSchema,
  })
  .strict();
export const localGitDiffRequestPayloadSchema = z
  .object({
    ...localActionRequestSharedShape,
    action: z.literal("local.git.diff"),
    lease: localGitReadLeaseBindingSchema,
    output_limits: localGitDiffOutputLimitsSchema,
    input: localGitDiffInputSchema,
  })
  .strict();
export const localShellExecRequestPayloadSchema = z
  .object({
    ...localActionRequestSharedShape,
    action: z.literal("local.shell.exec"),
    lease: localShellLeaseBindingSchema,
    approval: localActionApprovedBindingSchema,
    output_limits: localShellOutputLimitsSchema,
    input: localShellExecInputSchema,
  })
  .strict();
export const localDevServerStartRequestPayloadSchema = z
  .object({
    ...localActionRequestSharedShape,
    action: z.literal("local.dev_server.start"),
    lease: localDevServerLeaseBindingSchema,
    approval: localActionApprovedBindingSchema,
    input: localDevServerStartInputSchema,
  })
  .strict();
export const localDevServerStopRequestPayloadSchema = z
  .object({
    ...localActionRequestSharedShape,
    action: z.literal("local.dev_server.stop"),
    lease: localDevServerLeaseBindingSchema,
    input: localDevServerStopInputSchema,
  })
  .strict();

export const localActionRequestPayloadSchema = z
  .discriminatedUnion("action", [
    localFilesystemReadRequestPayloadSchema,
    localFilesystemListRequestPayloadSchema,
    localFilesystemWriteRequestPayloadSchema,
    localFilesystemPatchRequestPayloadSchema,
    localGitStatusRequestPayloadSchema,
    localGitDiffRequestPayloadSchema,
    localShellExecRequestPayloadSchema,
    localDevServerStartRequestPayloadSchema,
    localDevServerStopRequestPayloadSchema,
  ])
  .superRefine(refineLocalActionContract);

const localFilesystemReadOutputSchema = z
  .object({
    path: nonEmptyStringSchema,
    content: z.string(),
    encoding: z.enum(["utf8", "base64"]),
    hash: nonEmptyStringSchema,
    truncated: z.boolean().optional(),
  })
  .strict();

const localFilesystemListOutputSchema = z
  .object({
    path: nonEmptyStringSchema,
    entries: z.array(
      z
        .object({
          name: nonEmptyStringSchema,
          type: z.enum(["file", "directory", "other"]),
        })
        .strict(),
    ),
    truncated: z.boolean().optional(),
  })
  .strict();

const localFilesystemWriteOutputSchema = z
  .object({
    path: nonEmptyStringSchema,
    bytes_written: z.number().int().nonnegative(),
    new_hash: nonEmptyStringSchema,
  })
  .strict();

const localFilesystemPatchOutputSchema = z
  .object({
    path: nonEmptyStringSchema,
    changed: z.boolean(),
    new_hash: nonEmptyStringSchema,
  })
  .strict();

const localGitStatusOutputSchema = z
  .object({
    porcelain: z.string(),
    branch: nonEmptyStringSchema.optional(),
    truncated: z.boolean().optional(),
  })
  .strict();

const localGitDiffOutputSchema = z
  .object({
    diff: z.string(),
    truncated: z.boolean().optional(),
  })
  .strict();

const localShellExecOutputSchema = z
  .object({
    executable: nonEmptyStringSchema,
    argv: z.array(z.string()),
    cwd: nonEmptyStringSchema,
    exit_code: z.number().int().nullable(),
    signal: z.string().nullable().optional(),
    stdout: z.string(),
    stderr: z.string(),
    timed_out: z.boolean(),
    stdout_truncated: z.boolean().optional(),
    stderr_truncated: z.boolean().optional(),
  })
  .strict();

const localDevServerStartOutputSchema = z
  .object({
    server_id: nonEmptyStringSchema,
    pid: z.number().int().positive(),
    host: nonEmptyStringSchema,
    port: z.number().int().min(1).max(65_535),
    cwd: nonEmptyStringSchema,
    started_at: timestampSchema,
    url: nonEmptyStringSchema.optional(),
  })
  .strict();

const localDevServerStopOutputSchema = z
  .object({
    server_id: nonEmptyStringSchema,
    stopped_at: timestampSchema,
  })
  .strict();

const localActionResponseSharedShape = {
  request_id: nonEmptyStringSchema,
  status: z.literal("completed"),
  completed_at: timestampSchema,
  attribution: localActionAttributionSchema,
  lease: localActionLeaseBindingSchema,
  audit_events: localActionResponseAuditEventsSchema,
};

export const localActionResponsePayloadSchema = z
  .discriminatedUnion("action", [
    z
      .object({
        ...localActionResponseSharedShape,
        action: z.literal("local.filesystem.read"),
        lease: localFilesystemReadLeaseBindingSchema,
        output: localFilesystemReadOutputSchema,
      })
      .strict(),
    z
      .object({
        ...localActionResponseSharedShape,
        action: z.literal("local.filesystem.list"),
        lease: localFilesystemReadLeaseBindingSchema,
        output: localFilesystemListOutputSchema,
      })
      .strict(),
    z
      .object({
        ...localActionResponseSharedShape,
        action: z.literal("local.filesystem.write"),
        lease: localFilesystemWriteLeaseBindingSchema,
        output: localFilesystemWriteOutputSchema,
      })
      .strict(),
    z
      .object({
        ...localActionResponseSharedShape,
        action: z.literal("local.filesystem.patch"),
        lease: localFilesystemWriteLeaseBindingSchema,
        output: localFilesystemPatchOutputSchema,
      })
      .strict(),
    z
      .object({
        ...localActionResponseSharedShape,
        action: z.literal("local.git.status"),
        lease: localGitReadLeaseBindingSchema,
        output: localGitStatusOutputSchema,
      })
      .strict(),
    z
      .object({
        ...localActionResponseSharedShape,
        action: z.literal("local.git.diff"),
        lease: localGitReadLeaseBindingSchema,
        output: localGitDiffOutputSchema,
      })
      .strict(),
    z
      .object({
        ...localActionResponseSharedShape,
        action: z.literal("local.shell.exec"),
        lease: localShellLeaseBindingSchema,
        output: localShellExecOutputSchema,
      })
      .strict(),
    z
      .object({
        ...localActionResponseSharedShape,
        action: z.literal("local.dev_server.start"),
        lease: localDevServerLeaseBindingSchema,
        output: localDevServerStartOutputSchema,
      })
      .strict(),
    z
      .object({
        ...localActionResponseSharedShape,
        action: z.literal("local.dev_server.stop"),
        lease: localDevServerLeaseBindingSchema,
        output: localDevServerStopOutputSchema,
      })
      .strict(),
  ])
  .superRefine(refineLocalActionContract);

export const localActionErrorSchema = z
  .object({
    code: localActionErrorCodeSchema,
    message: nonEmptyStringSchema,
    retryable: z.boolean(),
    details: unknownRecordSchema.optional(),
  })
  .strict();

export const localActionErrorPayloadSchema = z
  .object({
    request_id: nonEmptyStringSchema,
    action: localActionTypeSchema,
    status: z.enum(["failed", "cancelled", "timed_out"]),
    failed_at: timestampSchema,
    attribution: localActionAttributionSchema,
    lease: localActionLeaseBindingSchema.optional(),
    error: localActionErrorSchema,
    audit_events: localActionErrorAuditEventsSchema,
  })
  .strict()
  .superRefine(refineLocalActionErrorContract);

type LocalActionContractPayload = {
  action: LocalActionType;
  attribution: z.output<typeof localActionAttributionSchema>;
  lease: z.output<typeof localActionLeaseBindingSchema>;
  sandbox?: z.output<typeof localActionSandboxRequirementsSchema>;
  approval?: z.output<typeof localActionApprovalBindingSchema>;
  output_limits?: z.output<typeof localActionOutputLimitsSchema>;
};

type LocalActionErrorContractPayload = {
  action: LocalActionType;
  attribution: z.output<typeof localActionAttributionSchema>;
  lease?: z.output<typeof localActionLeaseBindingSchema> | undefined;
  error: z.output<typeof localActionErrorSchema>;
};

function refineLocalActionContract(payload: LocalActionContractPayload, context: z.RefinementCtx): void {
  if (payload.attribution.session_id !== payload.lease.hcp_session_id) {
    addLocalActionIssue(context, ["lease", "hcp_session_id"], "Local action lease session must match request attribution.");
  }
  if (payload.attribution.workspace_id !== payload.lease.workspace_id) {
    addLocalActionIssue(context, ["lease", "workspace_id"], "Local action lease workspace must match request attribution.");
  }
  if (payload.attribution.provider_instance_id !== payload.lease.provider_instance_id) {
    addLocalActionIssue(context, ["lease", "provider_instance_id"], "Local action lease provider must match request attribution.");
  }

  const expectedBinding: { capabilityId: LocalActionProtocolCapabilityId; scope: string } =
    localActionExpectedBinding(payload.action);
  if (payload.lease.capability_id !== expectedBinding.capabilityId) {
    addLocalActionIssue(context, ["lease", "capability_id"], `Action '${payload.action}' must use the ${expectedBinding.capabilityId} capability.`);
  }
  if (payload.lease.scope !== expectedBinding.scope) {
    addLocalActionIssue(context, ["lease", "scope"], `Action '${payload.action}' must use the ${expectedBinding.scope} scope.`);
  }

  if (payload.sandbox !== undefined && !payload.sandbox.requires_workspace_containment) {
    addLocalActionIssue(context, ["sandbox", "requires_workspace_containment"], "Local actions must require workspace containment.");
  }
  if (payload.approval !== undefined && localActionRequiresApproval(payload.action) && payload.approval.status !== "approved") {
    addLocalActionIssue(context, ["approval"], `Action '${payload.action}' requires an approved action hash binding.`);
  }
  if (payload.output_limits !== undefined) {
    refineLocalActionOutputLimits(payload.action, payload.output_limits, context);
  }
}

function refineLocalActionErrorContract(payload: LocalActionErrorContractPayload, context: z.RefinementCtx): void {
  if (localActionErrorMayHaveRejectedBinding(payload.error.code)) {
    return;
  }
  if (payload.lease === undefined) {
    addLocalActionIssue(context, ["lease"], `Error code '${payload.error.code}' requires a validated lease binding.`);
    return;
  }
  refineLocalActionContract(
    {
      action: payload.action,
      attribution: payload.attribution,
      lease: payload.lease,
    },
    context,
  );
}

function addLocalActionIssue(context: z.RefinementCtx, path: Array<string | number>, message: string): void {
  context.addIssue({
    code: "custom",
    path,
    message,
  });
}

function localActionErrorMayHaveRejectedBinding(code: LocalActionErrorCode): boolean {
  switch (code) {
    case "local_capability_lease_missing":
    case "local_capability_lease_expired":
    case "local_capability_lease_revoked":
    case "local_capability_session_mismatch":
    case "local_capability_workspace_mismatch":
    case "local_capability_provider_mismatch":
    case "local_capability_scope_not_granted":
      return true;
    case "local_capability_sandbox_denied":
    case "local_capability_approval_required":
    case "local_capability_approval_mismatch":
    case "local_capability_path_denied":
    case "local_capability_expected_hash_mismatch":
    case "local_capability_output_limit_exceeded":
    case "local_capability_timeout":
    case "local_capability_cancelled":
    case "local_capability_command_denied":
    case "local_capability_process_failed":
    case "local_capability_dev_server_exists":
    case "local_capability_dev_server_not_found":
    case "local_capability_action_failed":
      return false;
  }
}

function localActionExpectedBinding(action: LocalActionType): { capabilityId: LocalActionProtocolCapabilityId; scope: string } {
  switch (action) {
    case "local.filesystem.read":
    case "local.filesystem.list":
      return { capabilityId: "filesystem", scope: "workspace_read" };
    case "local.filesystem.write":
    case "local.filesystem.patch":
      return { capabilityId: "filesystem", scope: "workspace_write" };
    case "local.git.status":
    case "local.git.diff":
      return { capabilityId: "git", scope: "workspace_read" };
    case "local.shell.exec":
      return { capabilityId: "shell", scope: "workspace" };
    case "local.dev_server.start":
    case "local.dev_server.stop":
      return { capabilityId: "dev_server", scope: "workspace" };
  }
}

function localActionRequiresApproval(action: LocalActionType): boolean {
  return action === "local.shell.exec" || action === "local.dev_server.start";
}

function refineLocalActionOutputLimits(
  action: LocalActionType,
  outputLimits: z.output<typeof localActionOutputLimitsSchema>,
  context: z.RefinementCtx,
): void {
  switch (action) {
    case "local.filesystem.read":
      requireLocalActionOutputLimit(outputLimits.content_bytes, "content_bytes", action, context);
      return;
    case "local.filesystem.list":
      requireLocalActionOutputLimit(outputLimits.entries, "entries", action, context);
      return;
    case "local.git.diff":
      requireLocalActionOutputLimit(outputLimits.diff_bytes, "diff_bytes", action, context);
      return;
    case "local.git.status":
      requireLocalActionOutputLimit(outputLimits.status_bytes, "status_bytes", action, context);
      return;
    case "local.shell.exec":
      requireLocalActionOutputLimit(outputLimits.stdout_bytes, "stdout_bytes", action, context);
      requireLocalActionOutputLimit(outputLimits.stderr_bytes, "stderr_bytes", action, context);
      return;
    case "local.filesystem.write":
    case "local.filesystem.patch":
    case "local.dev_server.start":
    case "local.dev_server.stop":
      return;
  }
}

function requireLocalActionOutputLimit(
  value: number | undefined,
  field: keyof z.output<typeof localActionOutputLimitsSchema>,
  action: LocalActionType,
  context: z.RefinementCtx,
): void {
  if (value === undefined) {
    addLocalActionIssue(context, ["output_limits", field], `Action '${action}' requires output limit '${field}'.`);
  }
}

const harnessContextUsageBaseSchema = z.object({
  source: z.string().min(1).max(128), observed_at: z.string().datetime({offset: true}), selection: harnessModelSelectionSchema,
  measurement_scope: z.enum(["last_request", "retained_conversation"]),
});
export const harnessContextUsageSchema = z.discriminatedUnion("status", [
  harnessContextUsageBaseSchema.extend({status: z.enum(["measured", "estimated"]),
    used_tokens: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    capacity_tokens: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional()}).strict(),
  harnessContextUsageBaseSchema.extend({status: z.literal("unavailable"), reason: z.string().min(1).max(512).optional()}).strict(),
]);

/**
 * The context HCP carried into a replacement native conversation. `full` replays every
 * retained item as conversation messages; `partial` replays messages but omits items the
 * new conversation cannot accept (for example encrypted reasoning or tool records);
 * `empty` carries nothing, either because nothing usable was retained (`native_history`)
 * or because no history source exists (`none`).
 */
export const harnessNativeHistorySeedSchema = z.object({
  fidelity: z.enum(["full", "partial", "empty"]),
  source: z.enum(["native_history", "none"]),
  message_count: z.number().int().nonnegative().max(100_000),
  omitted_item_count: z.number().int().nonnegative().max(1_000_000),
}).strict().refine(seed => seed.fidelity === "empty"
  ? seed.message_count === 0 && (seed.source === "native_history" || seed.omitted_item_count === 0)
  : seed.source === "native_history" && seed.message_count > 0 && (seed.fidelity === "full") === (seed.omitted_item_count === 0),
  "Seed fidelity must match its history source and its retained and omitted counts.");
export type HarnessNativeHistorySeed = z.infer<typeof harnessNativeHistorySeedSchema>;

/**
 * HCP replaced a retained native conversation whose history the provider can no longer
 * continue. The continuation key now binds `native_reference`; `previous_native_reference`
 * is retired. Emitted once per durable replacement, before the turn is retried on it.
 */
export const harnessNativeConversationReplacementSchema = z.object({
  reason: z.enum(["encrypted_content_rejected", "session_missing"]),
  previous_native_reference: nonEmptyStringSchema.max(512),
  native_reference: nonEmptyStringSchema.max(512),
  seed: harnessNativeHistorySeedSchema,
}).strict().refine(value => value.native_reference !== value.previous_native_reference, "A replacement needs a new native conversation.");
export type HarnessNativeConversationReplacement = z.infer<typeof harnessNativeConversationReplacementSchema>;

const legacyHarnessUsageSnapshotSchema = z
  .object({
    scope: z.enum(["turn", "conversation"]).optional(),
    status: z.enum(["complete", "partial"]).optional(),
    source: z.string().min(1).max(128).optional(),
    cached_input_tokens: z.number().int().nonnegative().optional(),
    cache_creation_input_tokens: z.number().int().nonnegative().optional(),
    reasoning_output_tokens: z.number().int().nonnegative().optional(),
    input_tokens: z.number().int().nonnegative().optional(),
    output_tokens: z.number().int().nonnegative().optional(),
    total_tokens: z.number().int().nonnegative().optional(),
    cost_usd: z.number().nonnegative().optional(),
  })
  .strict();

export const harnessUsageSnapshotSchema = z.union([legacyHarnessUsageSnapshotSchema, harnessRootUsageSnapshotSchema]);

export const harnessTurnFinalOutputSchema = z
  .object({
    context: harnessContextUsageSchema.optional(),
    final_text: z.string().optional(),
    final_text_truncated: z.boolean().optional(),
    final_text_ref: harnessContentReferenceSchema.optional(),
    content_ref: harnessContentReferenceSchema.optional(),
    structured_output: z.unknown().optional(),
    diff_summary: z.string().optional(),
    changed_files: z
      .array(
        z
          .object({
            path: nonEmptyStringSchema,
            change_type: z.enum(["added", "modified", "deleted", "renamed"]),
          })
          .strict(),
      )
      .optional(),
    artifact_refs: z
      .array(
        z
          .object({
            id: nonEmptyStringSchema,
            kind: z.enum(["diff", "file", "log", "image", "other"]),
            label: nonEmptyStringSchema.optional(),
            size_bytes: z.number().int().nonnegative().optional(),
          })
          .strict(),
      )
      .optional(),
    usage: harnessUsageSnapshotSchema.optional(),
    exit_reason: nonEmptyStringSchema.optional(),
    prompt_dropped: z.literal(true).optional(),
  })
  .strict();

export const hcpExtensionEventDataSchema = z
  .object({
    summary: z.string().optional(),
    fields: unknownRecordSchema.optional(),
  })
  .strict();

export const hcpKnownEventDataSchema = z
  .object({
    summary: z.string().optional(),
    message: z.string().optional(),
    details: unknownRecordSchema.optional(),
  })
  .strict();

export const hcpRawDiagnosticPayloadSchema = z
  .object({
    source: nonEmptyStringSchema,
    payload: unknownRecordSchema,
  })
  .strict();

const sessionEventDataSchema = z
  .object({
    policy_revision: z.number().int().min(0).max(1024).optional(),
    native_reference: z.string().min(1).max(4096).optional(),
    native_policy_readback: harnessNativePolicyReadbackSchema.optional(),
    native_mcp_catalog_readback: harnessNativeMcpCatalogReadbackSchema.optional(),
    mode: z.enum(["execute", "plan"]).optional(),
    configuration_inheritance: harnessConfigurationInheritanceSchema.optional(),
    execution_profile: harnessExecutionProfileIdSchema.optional(),
    provider_instance_id: nonEmptyStringSchema.optional(),
    driver_kind: nonEmptyStringSchema.optional(),
    workspace_id: nonEmptyStringSchema.optional(),
    cwd: nonEmptyStringSchema.optional(),
    workspace_isolation: harnessWorkspaceIsolationResultSchema.optional(),
    sandbox_mode: z.enum(["read_only", "workspace_write", "danger_full_access"]).optional(),
    state: nonEmptyStringSchema.optional(),
    reason: z.string().optional(),
    exit_code: z.number().int().optional(),
    model_selection: harnessModelSelectionSchema.optional(),
    mcp_server_count: z.number().int().nonnegative().optional(),
    native_conversation_ready: z.literal(true).optional(),
    /** The login the runner verified and holds this session to; absent on an unprotected session. */
    provider_authentication: providerAuthenticationBindingSchema.optional(),
    local_capabilities: z.array(nonEmptyStringSchema).optional(),
    message: z.string().optional(),
  })
  .strict();

const threadEventDataSchema = z
  .object({
    thread_id: nonEmptyStringSchema.optional(),
    state: nonEmptyStringSchema.optional(),
    metadata: unknownRecordSchema.optional(),
    usage: harnessUsageSnapshotSchema.optional(),
    item: z.unknown().optional(),
    audio_delta: z.string().optional(),
    error: hcpErrorSchema.optional(),
  })
  .strict();

const accountEventDataSchema = z
  .object({
    provider_instance_id: nonEmptyStringSchema.optional(),
    status: nonEmptyStringSchema.optional(),
    auth: providerAuthSnapshotSchema.optional(),
    account: unknownRecordSchema.optional(),
    rate_limits: unknownRecordSchema.optional(),
    observation: harnessRateLimitObservationSchema.optional(),
    message: z.string().optional(),
  })
  .strict();

const turnLifecycleEventDataSchema = z
  .object({
    turn_id: nonEmptyStringSchema.optional(),
    provider_instance_id: nonEmptyStringSchema.optional(),
    input_length: z.number().int().nonnegative().optional(),
    model_selection: harnessModelSelectionSchema.optional(),
    status: nonEmptyStringSchema.optional(),
    plan: z.unknown().optional(),
    delta: z.string().optional(),
    item_id: nonEmptyStringSchema.max(512).optional(),
    native_execution_reference: nonEmptyStringSchema.max(512).optional(),
    diff_summary: z.string().optional(),
    content_ref: harnessContentReferenceSchema.optional(),
    error: hcpErrorSchema.optional(),
  })
  .strict();

/** Array positions locate observed steps; they are not provider-issued item identities. */
export const harnessNativePlanStepSchema = z.object({index: z.number().int().min(0).max(4095), text: z.string(),
  status: z.enum(["pending", "running", "completed", "cancelled", "unknown"]), native_status: nonEmptyStringSchema.max(128),
  active_form: z.string().optional(), priority: nonEmptyStringSchema.max(128).optional()}).strict();
export const harnessNativePlanStepsSchema = z.array(harnessNativePlanStepSchema).max(4096);
const nativePlanStepsValueSchema = z.union([harnessNativePlanStepsSchema,
  z.object({truncated: z.literal(true), summary: z.string(), content_ref: harnessContentReferenceSchema.optional()}).strict()]);
const nativePlanObservationBaseSchema = z.object({source: z.literal("native"), kind: z.enum(["execution_plan", "todo_list"]),
  native_reference: nonEmptyStringSchema.max(512), native_execution_reference: nonEmptyStringSchema.max(512).optional(),
  steps: nativePlanStepsValueSchema, explanation: z.union([z.string(),
    z.object({truncated: z.literal(true), summary: z.string(), content_ref: harnessContentReferenceSchema.optional()}).strict()]).optional()}).strict();
export const harnessNativePlanObservationSchema = z.discriminatedUnion("observation", [
  nativePlanObservationBaseSchema.extend({observation: z.literal("snapshot"), native_item_reference: nonEmptyStringSchema.max(512).optional()}),
  nativePlanObservationBaseSchema.extend({observation: z.literal("tool_input"), native_item_reference: nonEmptyStringSchema.max(512)})]);
export const harnessTurnPlanUpdatedEventDataSchema = turnLifecycleEventDataSchema.extend({native_plan: harnessNativePlanObservationSchema.optional()});
export type HarnessNativePlanStep = z.infer<typeof harnessNativePlanStepSchema>;
export type HarnessNativePlanObservation = z.infer<typeof harnessNativePlanObservationSchema>;

/** Experimental native plan deltas are previews; completed native content is authoritative. */
export const harnessProposedPlanDeltaSchema = z.object({item_id: nonEmptyStringSchema.max(512), native_execution_reference: nonEmptyStringSchema.max(512), delta: z.string().max(32768)}).strict();
export const harnessProposedPlanCompletedSchema = z.object({item_id: nonEmptyStringSchema.max(512),
  native_execution_reference: nonEmptyStringSchema.max(512),
  plan: z.union([z.string(), z.object({truncated: z.literal(true), summary: z.string(), content_ref: harnessContentReferenceSchema.optional()}).strict()]),
  status: z.literal("completed")}).strict();
export type HarnessProposedPlanDelta = z.infer<typeof harnessProposedPlanDeltaSchema>;
export type HarnessProposedPlanCompleted = z.infer<typeof harnessProposedPlanCompletedSchema>;

/** Complete observed native tool input; it neither completes an item nor accepts a proposal. */
export const harnessNativePlanProposalInputSchema = z.object({source: z.literal("native"), observation: z.literal("tool_input"),
  native_reference: nonEmptyStringSchema.max(512), native_item_reference: nonEmptyStringSchema.max(512),
  request_reference: nonEmptyStringSchema.max(512).optional(), native_execution_reference: nonEmptyStringSchema.max(512).optional(),
  plan: z.union([z.string(), z.object({truncated: z.literal(true), summary: z.string(), content_ref: harnessContentReferenceSchema.optional()}).strict()]),
}).strict();
export type HarnessNativePlanProposalInput = z.infer<typeof harnessNativePlanProposalInputSchema>;

/** Exact location inside a native message, without inventing a provider-issued item ID. */
export const harnessNativeTextPartReferenceSchema = z.object({message_reference: nonEmptyStringSchema.max(512),
  index: z.number().int().min(0).max(4095)}).strict();
export type HarnessNativeTextPartReference = z.infer<typeof harnessNativeTextPartReferenceSchema>;
export const harnessNativeReasoningSegmentSchema = z.object({kind: z.enum(["summary", "content"]),
  index: z.number().int().min(0).max(4095)}).strict();
export const harnessNativeReasoningContentSchema = z.object({summary: z.array(z.string()).max(4096),
  content: z.array(z.string()).max(4096)}).strict();
export type HarnessNativeReasoningSegment = z.infer<typeof harnessNativeReasoningSegmentSchema>;
export type HarnessNativeReasoningContent = z.infer<typeof harnessNativeReasoningContentSchema>;

export const harnessItemEventDataSchema = z
  .object({
    item_id: nonEmptyStringSchema.optional(),
    /** Actual native message containing this item, when reported. */
    message_id: nonEmptyStringSchema.max(512).optional(),
    item_type: nonEmptyStringSchema.optional(),
    native_part: harnessNativeTextPartReferenceSchema.optional(),
    native_execution_reference: nonEmptyStringSchema.max(512).optional(),
    status: nonEmptyStringSchema.optional(),
    content: z.unknown().optional(),
    summary: z.string().optional(),
    portable: harnessPortableItemObservationSchema.optional(),
  })
  .strict();

export type HarnessItemEventData = z.infer<typeof harnessItemEventDataSchema>;

export const harnessTextDeltaEventDataSchema = z
  .object({
    stream_kind: nonEmptyStringSchema.optional(),
    item_id: nonEmptyStringSchema.max(512).optional(),
    message_id: nonEmptyStringSchema.max(512).optional(),
    /** Native block location; never an application-minted physical item ID. */
    native_part: harnessNativeTextPartReferenceSchema.optional(),
    native_execution_reference: nonEmptyStringSchema.max(512).optional(),
    native_segment: harnessNativeReasoningSegmentSchema.optional(),
    delta: z.string(),
  })
  .strict().superRefine((value, context) => {
    if (value.native_segment && !value.item_id) context.addIssue({code: "custom", path: ["item_id"], message: "Native reasoning segments require their actual item identity."});
  }).meta({dependentRequired: {native_segment: ["item_id"]}});
export type HarnessTextDeltaEventData = z.infer<typeof harnessTextDeltaEventDataSchema>;

const commandEventDataSchema = z
  .object({
    command_id: nonEmptyStringSchema.optional(),
    command: z.string().optional(),
    argv: z.array(z.string()).optional(),
    cwd: nonEmptyStringSchema.optional(),
    status: nonEmptyStringSchema.optional(),
    exit_code: z.number().int().optional(),
    duration_ms: z.number().nonnegative().optional(),
    output: z.unknown().optional(),
    error: hcpErrorSchema.optional(),
  })
  .strict();

const localCapabilityLeaseEventDataSchema = z
  .object({
    lease_id: nonEmptyStringSchema,
    workspace_id: nonEmptyStringSchema,
    provider_instance_id: nonEmptyStringSchema,
    status: z.enum(["created", "started", "revoked", "expired"]),
    capability_ids: z.array(nonEmptyStringSchema).optional(),
    reason: z.string().optional(),
  })
  .strict();

const localCapabilityActionEventDataSchema = z
  .object({
    lease_id: nonEmptyStringSchema,
    workspace_id: nonEmptyStringSchema,
    provider_instance_id: nonEmptyStringSchema,
    capability_id: nonEmptyStringSchema,
    action: nonEmptyStringSchema,
    status: z.enum(["started", "completed", "failed"]),
    duration_ms: z.number().nonnegative().optional(),
    input: z.unknown().optional(),
    output: z.unknown().optional(),
    error: hcpErrorSchema.optional(),
  })
  .strict();

const mcpToolEventDataSchema = z
  .object({
    server_name: nonEmptyStringSchema.optional(),
    attachment: nonEmptyStringSchema.optional(),
    tool_name: nonEmptyStringSchema,
    status: z.enum(["started", "completed", "failed"]).optional(),
    input_summary: z.unknown().optional(),
    output_summary: z.unknown().optional(),
    arguments: z.unknown().optional(),
    result: z.unknown().optional(),
    duration_ms: z.number().nonnegative().optional(),
    error: hcpErrorSchema.optional(),
  })
  .strict();

const mcpStatusEventDataSchema = z
  .object({
    server_name: nonEmptyStringSchema.optional(),
    attachment: nonEmptyStringSchema.optional(),
    status: nonEmptyStringSchema.optional(),
    message: z.string().optional(),
    oauth_state: nonEmptyStringSchema.optional(),
  })
  .strict();

/** Provider identity is observational; it never restores a lost callback owner. */
// These validators also serve public consumers that narrow generic event data by event type.
const nativeRequestIdentityFields = z.object({source: z.literal("native"),
  native_reference: z.string().min(1).max(512), request_reference: z.string().min(1).max(512).optional(),
  message_reference: z.string().min(1).max(512).optional(), call_reference: z.string().min(1).max(512).optional(),
  item_reference: z.string().min(1).max(512).optional(), execution_reference: z.string().min(1).max(512).optional()}).strict();
export const harnessNativeRequestIdentitySchema = z.union([
  nativeRequestIdentityFields.extend({request_reference: z.string().min(1).max(512)}),
  nativeRequestIdentityFields.extend({call_reference: z.string().min(1).max(512)}),
  nativeRequestIdentityFields.extend({item_reference: z.string().min(1).max(512)}),
]);
export type HarnessNativeRequestIdentity = z.infer<typeof harnessNativeRequestIdentitySchema>;

export const harnessApprovalRequestedEventDataSchema = z
  .object({
    native_request: harnessNativeRequestIdentitySchema.optional(),
    native_work_id: z.string().min(1).max(512).optional(),
    request_id: nonEmptyStringSchema,
    session_id: nonEmptyStringSchema,
    turn_id: nonEmptyStringSchema,
    workspace_id: nonEmptyStringSchema,
    provider_instance_id: nonEmptyStringSchema,
    driver_kind: nonEmptyStringSchema,
    request_type: z.enum(["command", "file_read", "file_change", "permissions", "mcp_tool", "other"]),
    risk_class: z.enum(["low", "medium", "high"]),
    action: z.unknown(),
    action_hash: nonEmptyStringSchema,
    rejection_feedback_supported: z.literal(true).optional(),
    allowed_decisions: z.array(harnessApprovalDecisionSchema).min(1),
    decision_labels: harnessApprovalDecisionLabelsSchema.optional(),
    expires_at: timestampSchema,
    display: z
      .object({
        title: nonEmptyStringSchema,
        detail: z.string().optional(),
      })
      .strict(),
    display_details: unknownRecordSchema.optional(),
  })
  .strict()
  // A label describes an offered decision only.
  .refine(value => Object.keys(value.decision_labels ?? {}).every(decision => value.allowed_decisions.includes(decision as HarnessApprovalDecision)),
    {path: ["decision_labels"], message: "Decision labels must name allowed decisions."})
  .meta({allOf: HARNESS_APPROVAL_DECISIONS.map(decision => ({if: {required: ["decision_labels"], properties: {decision_labels: {required: [decision]}}},
    then: {properties: {allowed_decisions: {contains: {const: decision}}}}}))});

export const harnessApprovalResolvedEventDataSchema = z
  .object({
    native_request: harnessNativeRequestIdentitySchema.optional(),
    native_work_id: z.string().min(1).max(512).optional(),
    request_id: nonEmptyStringSchema,
    session_id: nonEmptyStringSchema,
    turn_id: nonEmptyStringSchema,
    action_hash: nonEmptyStringSchema,
    decision: harnessApprovalDecisionSchema,
    actor_id: nonEmptyStringSchema,
    feedback: z.string().min(1).max(8192).optional(),
    resolved_at: timestampSchema.optional(),
  })
  .strict().superRefine(refineRejectionFeedback).meta(rejectionFeedbackContract);

const inputRequestedFieldsSchema = z
  .object({
    native_request: harnessNativeRequestIdentitySchema.optional(),
    request_id: nonEmptyStringSchema,
    session_id: nonEmptyStringSchema,
    prompt: z.string(),
    input_kind: z.enum(["text", "choice", "multi_choice", "form"]),
    form_schema: z.record(z.string(), z.json()).optional(),
    choices: z
      .array(
        z
          .object({
            id: nonEmptyStringSchema,
            label: nonEmptyStringSchema,
            description: z.string().optional(),
          })
          .strict(),
      )
      .optional(),
    required: z.boolean(),
    expires_at: timestampSchema.optional(),
    redaction: z.enum(["none", "secret"]),
  })
  .strict();
export const harnessInputRequestedEventDataSchema = z.union([
  inputRequestedFieldsSchema.extend({turn_id: nonEmptyStringSchema, request_scope: z.literal("turn").optional(), native_work_id: z.string().min(1).max(512).optional()}),
  inputRequestedFieldsSchema.extend({request_scope: z.literal("session")}),
]);

const inputResolvedFieldsSchema = z
  .object({
    native_request: harnessNativeRequestIdentitySchema.optional(),
    request_id: nonEmptyStringSchema,
    session_id: nonEmptyStringSchema,
    actor_id: nonEmptyStringSchema.optional(),
    cancelled: z.boolean().optional(),
    value: z.unknown().optional(),
    resolved_at: timestampSchema.optional(),
  })
  .strict();
export const harnessInputResolvedEventDataSchema = z.union([
  inputResolvedFieldsSchema.extend({turn_id: nonEmptyStringSchema, request_scope: z.literal("turn").optional(), native_work_id: z.string().min(1).max(512).optional()}),
  inputResolvedFieldsSchema.extend({request_scope: z.literal("session")}),
]);

const requestEventDataSchema = z
  .object({
    request_id: nonEmptyStringSchema.optional(),
    session_id: nonEmptyStringSchema.optional(),
    turn_id: nonEmptyStringSchema.optional(),
    request_type: nonEmptyStringSchema.optional(),
    status: nonEmptyStringSchema.optional(),
    summary: z.string().optional(),
    resolved_at: timestampSchema.optional(),
  })
  .strict();

const taskEventDataSchema = z
  .object({
    task_id: nonEmptyStringSchema.optional(),
    status: nonEmptyStringSchema.optional(),
    summary: z.string().optional(),
    progress: z.number().min(0).max(1).optional(),
    output: z.unknown().optional(),
    error: hcpErrorSchema.optional(),
  })
  .strict();

const hookEventDataSchema = z
  .object({
    hook_id: nonEmptyStringSchema.optional(),
    name: nonEmptyStringSchema.optional(),
    status: nonEmptyStringSchema.optional(),
    summary: z.string().optional(),
    progress: z.number().min(0).max(1).optional(),
    output: z.unknown().optional(),
    error: hcpErrorSchema.optional(),
  })
  .strict();

const toolEventDataSchema = z
  .object({
    tool_name: nonEmptyStringSchema.optional(),
    status: nonEmptyStringSchema.optional(),
    summary: z.string().optional(),
    progress: z.number().min(0).max(1).optional(),
  })
  .strict();

const modelReroutedEventDataSchema = z
  .object({
    native_work_id: z.string().min(1).max(512).optional(),
    from_model: nonEmptyStringSchema.optional(),
    to_model: nonEmptyStringSchema.optional(),
    reason: z.string().optional(),
  })
  .strict();

const filesPersistedEventDataSchema = z
  .object({
    artifact_refs: harnessTurnFinalOutputSchema.shape.artifact_refs.optional(),
    changed_files: harnessTurnFinalOutputSchema.shape.changed_files.optional(),
  })
  .strict();

const runtimeDiagnosticEventDataSchema = z
  .object({
    code: nonEmptyStringSchema.optional(),
    message: z.string().optional(),
    summary: z.string().optional(),
    details: unknownRecordSchema.optional(),
    event: nonEmptyStringSchema.optional(),
    attachment: nonEmptyStringSchema.optional(),
    url: nonEmptyStringSchema.optional(),
    headers: stringRecordSchema.optional(),
  })
  .strict();

const turnTerminalEventDataSchema = z
  .object({
    status: nonEmptyStringSchema.optional(),
    final_output: harnessTurnFinalOutputSchema,
    error: hcpErrorSchema.optional(),
  })
  .strict();

function schemaForKnownEventType(eventType: KnownHcpEventType): z.ZodType<unknown> {
  if (eventType.startsWith("local_capability.lease.")) {
    return localCapabilityLeaseEventDataSchema;
  }
  if (eventType.startsWith("local_capability.action.")) {
    return localCapabilityActionEventDataSchema;
  }
  if (eventType.startsWith("mcp_tool.")) {
    return mcpToolEventDataSchema;
  }
  if (eventType.startsWith("mcp.")) {
    return mcpStatusEventDataSchema;
  }
  if (eventType === "session.exited") return sessionEventDataSchema.extend({native_owner_closed: z.literal(true).optional()});
  if (eventType.startsWith("session.")) {
    return sessionEventDataSchema;
  }
  if (eventType.startsWith("thread.")) {
    return threadEventDataSchema;
  }
  if (eventType.startsWith("account.") || eventType === "auth.status") {
    return accountEventDataSchema;
  }
  if (eventType === "workspace.preflight.completed") {
    return workspacePreflightCompletedSchema;
  }
  if (eventType === "runtime.warning" || eventType === "runtime.error") {
    return runtimeDiagnosticEventDataSchema;
  }
  // A completed turn necessarily delivered its prompt.
  if (eventType === "turn.completed") return turnTerminalEventDataSchema.refine(data => data.final_output.prompt_dropped === undefined,
    {message: "A completed turn cannot report a dropped prompt.", path: ["final_output", "prompt_dropped"]});
  if (
    eventType === "turn.failed" ||
    eventType === "turn.aborted" ||
    eventType === "turn.cancelled"
  ) {
    return turnTerminalEventDataSchema;
  }
  if (eventType === "turn.proposed.observed") return harnessNativePlanProposalInputSchema;
  if (eventType === "turn.plan.updated") return harnessTurnPlanUpdatedEventDataSchema;
  if (eventType.startsWith("turn.")) {
    if (eventType === "turn.proposed.delta") return z.union([
      turnLifecycleEventDataSchema.omit({item_id: true, native_execution_reference: true}), harnessProposedPlanDeltaSchema]);
    if (eventType === "turn.proposed.completed") return z.union([
      turnLifecycleEventDataSchema.omit({item_id: true, native_execution_reference: true}), harnessProposedPlanCompletedSchema]);
    return turnLifecycleEventDataSchema;
  }
  if (eventType.startsWith("item.")) {
    return harnessItemEventDataSchema;
  }
  if (eventType === "content.delta" || eventType === "reasoning.delta") {
    return harnessTextDeltaEventDataSchema;
  }
  if (eventType.startsWith("command.") || eventType.startsWith("file_change.")) {
    return commandEventDataSchema;
  }
  if (eventType === "approval.requested") {
    return harnessApprovalRequestedEventDataSchema;
  }
  if (eventType === "approval.resolved") {
    return harnessApprovalResolvedEventDataSchema;
  }
  if (eventType === "input.requested" || eventType === "user_input.requested") {
    return harnessInputRequestedEventDataSchema;
  }
  if (eventType === "input.resolved" || eventType === "user_input.resolved") {
    return harnessInputResolvedEventDataSchema;
  }
  if (eventType.startsWith("request.")) {
    return requestEventDataSchema;
  }
  if (eventType.startsWith("task.")) {
    return taskEventDataSchema;
  }
  if (eventType.startsWith("hook.")) {
    return hookEventDataSchema;
  }
  if (eventType.startsWith("tool.")) {
    return toolEventDataSchema;
  }
  if (eventType === "model.rerouted") {
    return modelReroutedEventDataSchema;
  }
  if (eventType === "files.persisted") {
    return filesPersistedEventDataSchema;
  }
  if (eventType === "usage.updated") {
    return harnessUsageSnapshotSchema;
  }
  if (eventType === "context.updated") return harnessContextUsageSchema;
  if (eventType === "context.input.prepared") return harnessPromptContextPreparedSchema;
  if (eventType === "settings.effective") return harnessEffectiveSettingsSchema;
  if (eventType === "settings.options.effective") return harnessEffectiveModelOptionsSchema;
  if (eventType === "settings.tools.effective") return harnessEffectiveToolSelectionSchema;
  if (eventType === "native.work.updated") return z.object({work: harnessNativeWorkRecordSchema}).strict();
  if (eventType === "native.conversation.replaced") return harnessNativeConversationReplacementSchema;
  if (eventType === "native.goal.observed") return harnessNativeGoalTranscriptSchema;
  if (eventType === "native.goal.updated") return harnessNativeGoalRecordSchema;
  if (eventType === "native.execution.admitted") return z.object({source: z.literal("native"), scope: z.literal("root"),
    admission_id: z.string().min(1).max(512), native_reference: z.string().min(1).max(512),
    native_execution_reference: z.string().min(1).max(512), goal_admission_id: z.string().min(1).max(512).optional()}).strict();
  if (eventType === "native.execution.completed") return z.object({source: z.literal("native"), scope: z.literal("root"),
    admission_id: z.string().min(1).max(512), native_reference: z.string().min(1).max(512),
    native_execution_reference: z.string().min(1).max(512), goal_admission_id: z.string().min(1).max(512).optional(),
    status: z.enum(["completed", "interrupted", "failed"]), final_output: harnessTurnFinalOutputSchema.optional()}).strict();
  if (eventType === "native.output.updated") return z.object({output: harnessNativeOutputObservationSchema}).strict();
  if (eventType === "native.retry.updated") return z.object({retry: harnessNativeRetryObservationSchema}).strict();
  if (eventType === "native.work.retired") return z.object({work_id: z.string().min(1).max(512), revision: z.number().int().positive()}).strict();
  if (eventType === "native.work.owner_lost") return z.object({reason: z.enum(["native_exit", "transport_lost", "runtime_error"]), closure_unconfirmed: z.literal(true).optional()}).strict();
  if (eventType === "native.request.lost") {
    const fields = z.object({request_id: nonEmptyStringSchema, session_id: nonEmptyStringSchema,
      native_request: harnessNativeRequestIdentitySchema.optional(),
      reason: z.enum(["interrupted", "expired", "owner_closed"]), lost_at: timestampSchema}).strict();
    return z.union([
      fields.extend({turn_id: nonEmptyStringSchema, request_scope: z.literal("turn").optional(), request_kind: z.enum(["approval", "input"]), native_work_id: z.string().min(1).max(512).optional()}),
      fields.extend({request_scope: z.literal("session"), request_kind: z.literal("input")}),
    ]);
  }
  if (eventType === "config.warning" || eventType === "deprecation.notice") {
    return runtimeDiagnosticEventDataSchema;
  }

  return hcpKnownEventDataSchema;
}

export const knownHcpEventDataSchemas = Object.freeze(
  Object.fromEntries(
    KNOWN_HCP_EVENT_TYPES.map((eventType: KnownHcpEventType): [KnownHcpEventType, z.ZodType<unknown>] => [
      eventType,
      schemaForKnownEventType(eventType),
    ]),
  ),
) as Readonly<Record<KnownHcpEventType, z.ZodType<unknown>>>;

export function isKnownHcpEventType(value: string): value is KnownHcpEventType {
  return (KNOWN_HCP_EVENT_TYPES as readonly string[]).includes(value);
}

export function isHcpEventType(value: string): value is HcpEventType {
  return isKnownHcpEventType(value) || value.startsWith("provider.") || value.startsWith("extension.");
}

function enforceEnvelopeSizeLimits(
  envelope: { payload?: unknown; metadata?: HcpMetadata | undefined },
  context: z.RefinementCtx,
): void {
  const payloadBytes: number = encodedJsonByteLength(envelope.payload);
  if (payloadBytes > HCP_PAYLOAD_MAX_ENCODED_BYTES) {
    context.addIssue({
      code: "custom",
      path: ["payload"],
      message: `HCP payload exceeds ${HCP_PAYLOAD_MAX_ENCODED_BYTES} encoded bytes.`,
    });
  }
  if (envelope.metadata !== undefined) {
    const metadataBytes: number = encodedJsonByteLength(envelope.metadata);
    if (metadataBytes > HCP_METADATA_MAX_ENCODED_BYTES) {
      context.addIssue({
        code: "custom",
        path: ["metadata"],
        message: `HCP metadata exceeds ${HCP_METADATA_MAX_ENCODED_BYTES} encoded bytes.`,
      });
    }
  }
}

function encodedJsonByteLength(value: unknown): number {
  return new TextEncoder().encode(JSON.stringify(value) ?? "null").byteLength;
}

export const hcpEventTypeSchema = z.string().refine(isHcpEventType, {
  message: "Event type must be a known HCP event, provider.* event, or extension.* event.",
});

export const hcpHarnessEventPayloadSchema = z
  .object({
    session_id: nonEmptyStringSchema,
    turn_id: nonEmptyStringSchema.optional(),
    sequence: z.number().int().positive(),
    event_type: hcpEventTypeSchema,
    created_at: timestampSchema,
    data: z.unknown(),
    raw: hcpRawDiagnosticPayloadSchema.optional(),
  })
  .strict()
  .superRefine((payload, context) => {
    const eventType: string = payload.event_type;
    if (["native.output.updated", "native.retry.updated", "native.goal.observed"].includes(eventType) && payload.turn_id !== undefined)
      context.addIssue({code: "custom", path: ["turn_id"], message: "Unattributed native session observations cannot claim an originating app turn."});
    if (["settings.effective", "settings.options.effective", "context.input.prepared", "native.execution.admitted", "native.execution.completed", "native.goal.updated"].includes(eventType) && payload.turn_id === undefined)
      context.addIssue({code: "custom", path: ["turn_id"], message: "Root settings and prepared context require their admitted HCP turn identity."});
    const dataSchema: z.ZodType<unknown> = isKnownHcpEventType(eventType)
      ? knownHcpEventDataSchemas[eventType]
      : hcpExtensionEventDataSchema;
    const dataResult = dataSchema.safeParse(payload.data);
    if (!dataResult.success) {
      for (const issue of dataResult.error.issues) {
        context.addIssue({
          ...issue,
          path: ["data", ...issue.path],
        });
      }
    }
    if (dataResult.success && ["input.requested", "input.resolved", "user_input.requested", "user_input.resolved", "native.request.lost"].includes(eventType)
        && (dataResult.data as {request_scope?: string}).request_scope === "session" && payload.turn_id !== undefined)
      context.addIssue({code: "custom", path: ["turn_id"], message: "Session-owned native input cannot claim an originating turn."});
    if (eventType.startsWith("local_capability.action.") && payload.turn_id === undefined) {
      context.addIssue({
        code: "custom",
        path: ["turn_id"],
        message: "Local capability action events must include turn_id for attribution.",
      });
    }
  });

const hcpSessionSnapshotTombstoneSchema = z
  .object({
    entity_type: z.enum(["session", "turn", "item"]),
    entity_id: nonEmptyStringSchema,
    deleted_at: timestampSchema,
  })
  .strict();

const hcpSessionSnapshotBaseShape = {
  command_id: nonEmptyStringSchema,
  session_id: nonEmptyStringSchema,
  generated_at: timestampSchema,
  through_sequence: z.number().int().positive(),
  events: z.array(hcpHarnessEventPayloadSchema).min(1),
  tombstones: z.array(hcpSessionSnapshotTombstoneSchema),
};

export const hcpSessionSnapshotPayloadSchema = z
  .discriminatedUnion("completeness", [
    z
      .object({
        ...hcpSessionSnapshotBaseShape,
        completeness: z.literal("complete"),
        omission_semantics: z.literal("replace"),
        from_sequence: z.literal(1),
      })
      .strict(),
    z
      .object({
        ...hcpSessionSnapshotBaseShape,
        completeness: z.literal("partial"),
        omission_semantics: z.literal("preserve"),
        reason: z.enum(["retention_gap", "size_limit"]),
        from_sequence: z.number().int().positive(),
      })
      .strict(),
  ])
  .superRefine((snapshot, context) => {
    if (snapshot.through_sequence < snapshot.from_sequence) {
      context.addIssue({
        code: "custom",
        path: ["through_sequence"],
        message: "Snapshot range must not end before it starts.",
      });
    }
    for (let index = 0; index < snapshot.events.length; index += 1) {
      const event = snapshot.events[index];
      const expectedSequence: number = snapshot.from_sequence + index;
      if (event?.session_id !== snapshot.session_id) {
        context.addIssue({
          code: "custom",
          path: ["events", index, "session_id"],
          message: "Snapshot events must belong to the requested session.",
        });
      }
      if (event?.sequence !== expectedSequence) {
        context.addIssue({
          code: "custom",
          path: ["events", index, "sequence"],
          message: "Snapshot events must form one contiguous sequence.",
        });
      }
    }
    if (snapshot.events.at(-1)?.sequence !== snapshot.through_sequence) {
      context.addIssue({
        code: "custom",
        path: ["through_sequence"],
        message: "Snapshot through_sequence must equal the final event sequence.",
      });
    }
  });

export const hcpEnvelopeSchema = z
  .object({
    id: nonEmptyStringSchema,
    type: nonEmptyStringSchema,
    version: hcpVersionSchema,
    sent_at: timestampSchema,
    payload: z.unknown(),
    metadata: metadataSchema.optional(),
  })
  .strict()
  .superRefine(enforceEnvelopeSizeLimits);

export function hcpTypedEnvelopeSchema<TType extends string, TPayload extends z.ZodType>(
  type: TType,
  payloadSchema: TPayload,
) {
  return z
    .object({
      id: nonEmptyStringSchema,
      type: z.literal(type),
      version: hcpVersionSchema,
      sent_at: timestampSchema,
      payload: payloadSchema,
      metadata: metadataSchema.optional(),
    })
    .strict()
    .superRefine(enforceEnvelopeSizeLimits);
}

export const hcpCommandAckMessageSchema = hcpTypedEnvelopeSchema("hcp.command.ack", hcpCommandAckPayloadSchema);
export const hcpCommandNackMessageSchema = hcpTypedEnvelopeSchema("hcp.command.nack", hcpCommandNackPayloadSchema);
export const hcpAckMessageSchema = hcpCommandAckMessageSchema;
export const hcpNackMessageSchema = hcpCommandNackMessageSchema;
export const hcpHostHelloMessageSchema = hcpTypedEnvelopeSchema("host.hello", hcpHostHelloPayloadSchema);
export const hcpHostAcceptedMessageSchema = hcpTypedEnvelopeSchema("host.accepted", hcpHostAcceptedPayloadSchema);
export const hcpHostRejectedMessageSchema = hcpTypedEnvelopeSchema("host.rejected", hcpHostRejectedPayloadSchema);
export const hcpHostHeartbeatMessageSchema = hcpTypedEnvelopeSchema("host.heartbeat", hcpHostHeartbeatPayloadSchema);
export const hcpHostCapabilitiesUpdatedMessageSchema = hcpTypedEnvelopeSchema(
  "host.capabilities.updated",
  hcpHostCapabilitiesUpdatedPayloadSchema,
);
export const hcpHostReplayUnavailableMessageSchema = hcpTypedEnvelopeSchema(
  "host.replay.unavailable",
  hcpHostReplayUnavailablePayloadSchema,
);
export const hcpHostEventsCommittedMessageSchema = hcpTypedEnvelopeSchema(
  "host.events.committed",
  hcpHostEventsCommittedPayloadSchema,
);
export const hcpSessionStartMessageSchema = hcpTypedEnvelopeSchema(
  "harness.session.start",
  hcpSessionStartPayloadSchema,
);
export const hcpSessionSnapshotRequestMessageSchema = hcpTypedEnvelopeSchema(
  "harness.session.snapshot.request",
  hcpSessionSnapshotRequestPayloadSchema,
);
export const hcpSessionSnapshotMessageSchema = hcpTypedEnvelopeSchema(
  "harness.session.snapshot",
  hcpSessionSnapshotPayloadSchema,
);
export const hcpTurnSendMessageSchema = hcpTypedEnvelopeSchema("harness.turn.send", hcpTurnSendPayloadSchema);
export const hcpTurnCancelMessageSchema = hcpTypedEnvelopeSchema("harness.turn.cancel", hcpTurnCancelPayloadSchema);
export const hcpSessionStopMessageSchema = hcpTypedEnvelopeSchema("harness.session.stop", hcpSessionStopPayloadSchema);
export const hcpApprovalRespondMessageSchema = hcpTypedEnvelopeSchema(
  "harness.approval.respond",
  hcpApprovalResponsePayloadSchema,
);
export const hcpInputRespondMessageSchema = hcpTypedEnvelopeSchema(
  "harness.input.respond",
  hcpInputResponsePayloadSchema,
);
export const toolServersDetachMessageSchema = hcpTypedEnvelopeSchema(
  "tool_servers.detach",
  toolServersDetachPayloadSchema,
);
export const localActionRequestMessageSchema = hcpTypedEnvelopeSchema(
  "local.action.request",
  localActionRequestPayloadSchema,
);
export const localActionResponseMessageSchema = hcpTypedEnvelopeSchema(
  "local.action.response",
  localActionResponsePayloadSchema,
);
export const localActionErrorMessageSchema = hcpTypedEnvelopeSchema(
  "local.action.error",
  localActionErrorPayloadSchema,
);
export const hcpHarnessEventMessageSchema = hcpTypedEnvelopeSchema("harness.event", hcpHarnessEventPayloadSchema);

export const hcpWorkspacesRequestMessageSchema = hcpTypedEnvelopeSchema("host.workspaces.request", hcpWorkspacesRequestPayloadSchema);
export const hcpWorkspacesResultMessageSchema = hcpTypedEnvelopeSchema("host.workspaces.result", hcpWorkspacesResultPayloadSchema);
export const hcpWorktreeCleanupRequestMessageSchema = hcpTypedEnvelopeSchema("host.worktree.cleanup.request", hcpWorktreeCleanupRequestPayloadSchema);
export const hcpWorktreeCleanupResultMessageSchema = hcpTypedEnvelopeSchema("host.worktree.cleanup.result", hcpWorktreeCleanupResultPayloadSchema);
export const hcpProviderSetupRequestMessageSchema = hcpTypedEnvelopeSchema("host.providers.setup.request", hcpProviderSetupRequestPayloadSchema);
export const hcpProviderSetupResultMessageSchema = hcpTypedEnvelopeSchema("host.providers.setup.result", hcpProviderSetupResultPayloadSchema);
export const hcpLocalServersUpdatedMessageSchema = hcpTypedEnvelopeSchema("host.local_servers.updated", hcpLocalServersUpdatedPayloadSchema);
export const hcpLocalToolCallMessageSchema = hcpTypedEnvelopeSchema("host.local_servers.call", hcpLocalToolCallPayloadSchema);
export const hcpLocalToolCallResultMessageSchema = hcpTypedEnvelopeSchema("host.local_servers.call_result", hcpLocalToolCallResultPayloadSchema);
export const hcpLocalToolCallCancelMessageSchema = hcpTypedEnvelopeSchema("host.local_servers.cancel", hcpLocalToolCallCancelPayloadSchema);
export const hcpLocalSubscriptionsMessageSchema = hcpTypedEnvelopeSchema("host.local_servers.subscribe", hcpLocalSubscriptionsPayloadSchema);
export const hcpLocalEventsMessageSchema = hcpTypedEnvelopeSchema("host.local_servers.events", hcpLocalEventsPayloadSchema);
export const hcpLocalEventsCommittedMessageSchema = hcpTypedEnvelopeSchema("host.local_servers.events_committed", hcpLocalEventsCommittedPayloadSchema);

export const hcpAccountsReadMessageSchema = hcpTypedEnvelopeSchema("host.accounts.read", hcpAccountsReadPayloadSchema);
export const hcpAccountsSnapshotMessageSchema = hcpTypedEnvelopeSchema("host.accounts.snapshot", hcpAccountsSnapshotPayloadSchema);
export const hcpConversationRequestMessageSchema = hcpTypedEnvelopeSchema("harness.conversation.request", hcpConversationRequestPayloadSchema);
export const hcpConversationResultMessageSchema = hcpTypedEnvelopeSchema("harness.conversation.result", hcpConversationResultPayloadSchema);

export const hcpMessageSchema = z.discriminatedUnion("type", [
  hcpConversationRequestMessageSchema, hcpConversationResultMessageSchema,
  hcpAccountsReadMessageSchema,
  hcpAccountsSnapshotMessageSchema,
  hcpWorkspacesRequestMessageSchema,
  hcpWorkspacesResultMessageSchema,
  hcpWorktreeCleanupRequestMessageSchema,
  hcpWorktreeCleanupResultMessageSchema,
  hcpProviderSetupRequestMessageSchema,
  hcpProviderSetupResultMessageSchema,
  hcpLocalServersUpdatedMessageSchema,
  hcpLocalToolCallMessageSchema,
  hcpLocalToolCallResultMessageSchema,
  hcpLocalToolCallCancelMessageSchema,
  hcpLocalSubscriptionsMessageSchema,
  hcpLocalEventsMessageSchema,
  hcpLocalEventsCommittedMessageSchema,
  hcpCommandAckMessageSchema,
  hcpCommandNackMessageSchema,
  hcpHostHelloMessageSchema,
  hcpHostAcceptedMessageSchema,
  hcpHostRejectedMessageSchema,
  hcpHostHeartbeatMessageSchema,
  hcpHostCapabilitiesUpdatedMessageSchema,
  hcpHostReplayUnavailableMessageSchema,
  hcpHostEventsCommittedMessageSchema,
  hcpSessionStartMessageSchema,
  hcpSessionSnapshotRequestMessageSchema,
  hcpSessionSnapshotMessageSchema,
  hcpTurnSendMessageSchema,
  hcpTurnCancelMessageSchema,
  hcpSessionStopMessageSchema,
  hcpApprovalRespondMessageSchema,
  hcpInputRespondMessageSchema,
  toolServersDetachMessageSchema,
  localActionRequestMessageSchema,
  localActionResponseMessageSchema,
  localActionErrorMessageSchema,
  hcpHarnessEventMessageSchema,
]);

export type HcpCommandAckMessage = HcpEnvelope<"hcp.command.ack", HcpCommandAckPayload>;
export type HcpCommandNackMessage = HcpEnvelope<"hcp.command.nack", HcpCommandNackPayload>;
export type HcpAckMessage = HcpCommandAckMessage;
export type HcpNackMessage = HcpCommandNackMessage;
export type HcpHostHelloMessage = HcpEnvelope<"host.hello", HcpHostHelloPayload>;
export type HcpHostAcceptedMessage = HcpEnvelope<"host.accepted", HcpHostAcceptedPayload>;
export type HcpHostRejectedMessage = HcpEnvelope<"host.rejected", HcpHostRejectedPayload>;
export type HcpHostHeartbeatMessage = HcpEnvelope<"host.heartbeat", HcpHostHeartbeatPayload>;
export type HcpHostCapabilitiesUpdatedMessage = HcpEnvelope<
  "host.capabilities.updated",
  HcpHostCapabilitiesUpdatedPayload
>;
export type HcpHostReplayUnavailableMessage = HcpEnvelope<
  "host.replay.unavailable",
  HcpHostReplayUnavailablePayload
>;
export type HcpHostEventsCommittedMessage = HcpEnvelope<"host.events.committed", HcpHostEventsCommittedPayload>;
export type HcpSessionStartMessage = HcpEnvelope<"harness.session.start", HcpSessionStartPayload>;
export type HcpSessionSnapshotRequestMessage = HcpEnvelope<
  "harness.session.snapshot.request",
  HcpSessionSnapshotRequestPayload
>;
export type HcpSessionSnapshotMessage = HcpEnvelope<"harness.session.snapshot", HcpSessionSnapshotPayload>;
export type HcpTurnSendMessage = HcpEnvelope<"harness.turn.send", HcpTurnSendPayload>;
export type HcpTurnCancelMessage = HcpEnvelope<"harness.turn.cancel", HcpTurnCancelPayload>;
export type HcpSessionStopMessage = HcpEnvelope<"harness.session.stop", HcpSessionStopPayload>;
export type HcpApprovalRespondMessage = HcpEnvelope<"harness.approval.respond", HcpApprovalResponsePayload>;
export type HcpInputRespondMessage = HcpEnvelope<"harness.input.respond", HcpInputResponsePayload>;
export type ToolServersDetachMessage = HcpEnvelope<"tool_servers.detach", ToolServersDetachPayload>;
export type LocalActionRequestMessage = HcpEnvelope<"local.action.request", LocalActionRequestPayload>;
export type LocalActionResponseMessage = HcpEnvelope<"local.action.response", LocalActionResponsePayload>;
export type LocalActionErrorMessage = HcpEnvelope<"local.action.error", LocalActionErrorPayload>;
export type HcpHarnessEventMessage = HcpEnvelope<"harness.event", HcpHarnessEventPayload>;

export type HcpMessage =
  | HcpEnvelope<"host.accounts.read", HcpAccountsReadPayload>
  | HcpEnvelope<"host.accounts.snapshot", HcpAccountsSnapshotPayload>
  | HcpEnvelope<"host.workspaces.request", HcpWorkspacesRequestPayload>
  | HcpEnvelope<"host.workspaces.result", HcpWorkspacesResultPayload>
  | HcpEnvelope<"host.worktree.cleanup.request", HcpWorktreeCleanupRequestPayload>
  | HcpEnvelope<"host.worktree.cleanup.result", HcpWorktreeCleanupResultPayload>
  | HcpEnvelope<"host.providers.setup.request", HcpProviderSetupRequestPayload>
  | HcpEnvelope<"host.providers.setup.result", HcpProviderSetupResultPayload>
  | HcpEnvelope<"host.local_servers.updated", HcpLocalServersUpdatedPayload>
  | HcpEnvelope<"host.local_servers.call", HcpLocalToolCallPayload>
  | HcpEnvelope<"host.local_servers.call_result", HcpLocalToolCallResultPayload>
  | HcpEnvelope<"host.local_servers.cancel", HcpLocalToolCallCancelPayload>
  | HcpEnvelope<"host.local_servers.subscribe", HcpLocalSubscriptionsPayload>
  | HcpEnvelope<"host.local_servers.events", HcpLocalEventsPayload>
  | HcpEnvelope<"host.local_servers.events_committed", HcpLocalEventsCommittedPayload>
  | HcpCommandAckMessage
  | HcpCommandNackMessage
  | HcpHostHelloMessage
  | HcpHostAcceptedMessage
  | HcpHostRejectedMessage
  | HcpHostHeartbeatMessage
  | HcpHostCapabilitiesUpdatedMessage
  | HcpHostReplayUnavailableMessage
  | HcpHostEventsCommittedMessage
  | HcpSessionStartMessage
  | HcpSessionSnapshotRequestMessage
  | HcpSessionSnapshotMessage
  | HcpTurnSendMessage
  | HcpTurnCancelMessage
  | HcpSessionStopMessage
  | HcpApprovalRespondMessage
  | HcpInputRespondMessage
  | ToolServersDetachMessage
  | LocalActionRequestMessage
  | LocalActionResponseMessage
  | LocalActionErrorMessage
  | HcpEnvelope<"harness.conversation.request", HcpConversationRequestPayload>
  | HcpEnvelope<"harness.conversation.result", HcpConversationResultPayload>
  | HcpHarnessEventMessage;

export type HcpKnownMessageType = HcpMessage["type"];

export function parseHcpEnvelope(input: unknown): HcpEnvelope<string, unknown> {
  return hcpEnvelopeSchema.parse(input) as HcpEnvelope<string, unknown>;
}

export function parseHcpMessage(input: unknown): HcpMessage {
  return hcpMessageSchema.parse(input) as HcpMessage;
}

export function parseJsonHcpMessage(input: string): HcpMessage {
  const parsed: unknown = JSON.parse(input);
  return parseHcpMessage(parsed);
}

export function createHcpEnvelope<TType extends HcpKnownMessageType, TPayload>(
  type: TType,
  payload: TPayload,
  metadata?: HcpMetadata,
): HcpEnvelope<TType, TPayload> {
  return {
    id: crypto.randomUUID(),
    type,
    version: HCP_VERSION,
    sent_at: new Date().toISOString(),
    payload,
    ...(metadata ? { metadata } : {}),
  };
}

export function parseHcpHostHelloPayload(input: unknown): HcpHostHelloPayload {
  return hcpHostHelloPayloadSchema.parse(input) as HcpHostHelloPayload;
}

export function parseHcpHostAcceptedPayload(input: unknown): HcpHostAcceptedPayload {
  return hcpHostAcceptedPayloadSchema.parse(input) as HcpHostAcceptedPayload;
}

export function parseHcpHostRejectedPayload(input: unknown): HcpHostRejectedPayload {
  return hcpHostRejectedPayloadSchema.parse(input) as HcpHostRejectedPayload;
}

export function parseHcpHostHeartbeatPayload(input: unknown): HcpHostHeartbeatPayload {
  return hcpHostHeartbeatPayloadSchema.parse(input) as HcpHostHeartbeatPayload;
}

export function parseHcpHostCapabilitiesUpdatedPayload(input: unknown): HcpHostCapabilitiesUpdatedPayload {
  return hcpHostCapabilitiesUpdatedPayloadSchema.parse(input) as HcpHostCapabilitiesUpdatedPayload;
}

export function parseHcpHostReplayUnavailablePayload(input: unknown): HcpHostReplayUnavailablePayload {
  return hcpHostReplayUnavailablePayloadSchema.parse(input) as HcpHostReplayUnavailablePayload;
}

export function parseHarnessProviderSnapshot(input: unknown): HarnessProviderSnapshot {
  return harnessProviderSnapshotSchema.parse(input) as HarnessProviderSnapshot;
}

export function parseLocalCapabilityLease(input: unknown): LocalCapabilityLease {
  return localCapabilityLeaseSchema.parse(input) as LocalCapabilityLease;
}

export function parseMcpServerAttachment(input: unknown): McpServerAttachment {
  return mcpServerAttachmentSchema.parse(input) as McpServerAttachment;
}

export function parseHcpSessionStartPayload(input: unknown): HcpSessionStartPayload {
  return hcpSessionStartPayloadSchema.parse(input) as HcpSessionStartPayload;
}

export function parseHcpSessionSnapshotRequestPayload(input: unknown): HcpSessionSnapshotRequestPayload {
  return hcpSessionSnapshotRequestPayloadSchema.parse(input) as HcpSessionSnapshotRequestPayload;
}

export function parseHcpSessionSnapshotPayload(input: unknown): HcpSessionSnapshotPayload {
  return hcpSessionSnapshotPayloadSchema.parse(input) as HcpSessionSnapshotPayload;
}

export function parseHcpTurnSendPayload(input: unknown): HcpTurnSendPayload {
  return hcpTurnSendPayloadSchema.parse(input) as HcpTurnSendPayload;
}

export function parseLocalActionRequestPayload(input: unknown): LocalActionRequestPayload {
  return localActionRequestPayloadSchema.parse(input) as LocalActionRequestPayload;
}

export function parseLocalActionResponsePayload(input: unknown): LocalActionResponsePayload {
  return localActionResponsePayloadSchema.parse(input) as LocalActionResponsePayload;
}

export function parseLocalActionErrorPayload(input: unknown): LocalActionErrorPayload {
  return localActionErrorPayloadSchema.parse(input) as LocalActionErrorPayload;
}

export function parseHcpHarnessEventPayload(input: unknown): HcpHarnessEventPayload {
  return hcpHarnessEventPayloadSchema.parse(input) as HcpHarnessEventPayload;
}

export {
  HcpSessionEventReducer,
  type HcpEventApplyResult,
  type HcpSnapshotApplyResult,
} from "./session-reducer.js";

export * from "./pairing.js";

export * from "./mcp-review.js";
export * from "./native-review.js";

export type HarnessApprovalRequestedEventData = z.infer<typeof harnessApprovalRequestedEventDataSchema>;
export type HarnessApprovalResolvedEventData = z.infer<typeof harnessApprovalResolvedEventDataSchema>;
export type HarnessInputRequestedEventData = z.infer<typeof harnessInputRequestedEventDataSchema>;
export type HarnessInputResolvedEventData = z.infer<typeof harnessInputResolvedEventDataSchema>;

export * from "./history-media.js";
