import { createHash, randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { join } from "node:path";

import {
  HCP_PAYLOAD_MAX_ENCODED_BYTES,
  hcpCommandNackPayloadSchema,
  hcpHarnessEventPayloadSchema,
  hcpSessionSnapshotPayloadSchema,
  localActionErrorPayloadSchema,
  localActionRequestPayloadSchema,
  localActionResponsePayloadSchema,
  type HcpHarnessEventPayload,
  type HcpNackPayload,
  type HcpSessionSnapshotPayload,
  hcpConversationResultPayloadSchema, type HcpConversationResultPayload,
  hcpProviderSetupResultPayloadSchema, type HcpProviderSetupResultPayload,
  harnessNativeWorkRecordSchema,
  isNativeWorkTerminal,
  localToolCallOutcomeSchema, type LocalToolCallOutcome,
  localEventItemSchema, type LocalEventItem,
  localSubscriptionSchema, type LocalSubscription,
  harnessNativeGoalRecordSchema,
  harnessApprovalOptionsSchema,
  harnessNativeGoalResultSchema,
  harnessNativeHistorySeedSchema,
  harnessNativeConversationReplacementSchema,
  providerAuthenticationBindingSchema,
  type HostResumeCursor,
  type HostRetainedEventRanges,
  type LocalActionErrorPayload,
  type LocalActionRequestPayload,
  type LocalActionResponsePayload,
} from "@harness-control/protocol";
import { z } from "zod";
import {nativeWorkCustodySchema} from "./native-work-custody.js";
import {nativePolicyControlReceiptSchema, nativePolicyControlReceiptsSchema, type NativePolicyControlReceipt} from "./native-policy-control.js";
export {nativePolicyControlReceiptSchema, type NativePolicyControlReceipt} from "./native-policy-control.js";
export {nativeWorkCustodySchema, type NativeWorkCustody} from "./native-work-custody.js";
import {isDeepStrictEqual} from "node:util";
import {JournaledStateFile, type RecordSection, type StateChange} from "./journal.js";
import { persistedMcpReviewSchema, validateMcpTransition, type PersistedMcpReview } from "./mcp-review.js";

const DEFAULT_RECEIPT_RETENTION_MS = 24 * 60 * 60 * 1000;
const DEFAULT_EVENT_RETENTION_PER_SESSION = 512;
// Hard bound for events a committing control plane has not confirmed yet. Streaming deltas are
// frequent, so this covers several minutes of a disconnected turn while keeping the state file bounded.
const DEFAULT_MAX_UNCOMMITTED_EVENTS_PER_SESSION = 8192;

export type PersistedCommandReceipt =
  | {
      payloadHash: string;
      outcome: "ack";
      settledAt: string;
      snapshotPayload?: HcpSessionSnapshotPayload;
      conversationPayload?: HcpConversationResultPayload;
    }
  | {
      payloadHash: string;
      outcome: "nack";
      settledAt: string;
      nackPayload: HcpNackPayload;
    };

export type PersistedLocalActionReceipt =
  | {
      payloadHash: string;
      requestPayload: LocalActionRequestPayload;
      outcome: "response";
      settledAt: string;
      payload: LocalActionResponsePayload;
    }
  | {
      payloadHash: string;
      requestPayload: LocalActionRequestPayload;
      outcome: "error";
      settledAt: string;
      payload: LocalActionErrorPayload;
    };

/** A settled remote provider setup; a repeated request id receives this result instead of a second install. */
export type PersistedProviderSetupReceipt = {
  payloadHash: string;
  settledAt: string;
  result: HcpProviderSetupResultPayload;
};

/** The one saved answer for a local tool call. It is `unknown` from just before the server is called until it answers. */
export type PersistedLocalCall = {
  /** Absent when the call was cancelled before it arrived; that answer holds for any content. */
  payloadHash?: string | undefined;
  settledAt: string;
  outcome: LocalToolCallOutcome;
  resultBytes: number;
};
const persistedLocalCallSchema = z.object({
  payloadHash: z.string().min(1).optional(),
  settledAt: z.string().datetime({ offset: true }),
  outcome: localToolCallOutcomeSchema,
  resultBytes: z.number().int().nonnegative(),
}).strict();
/** Folding the journal rewrites the whole file, so saved results stay small. */
const MAX_LOCAL_RESULT_BYTES = 16 * 1024 * 1024;

const localServerStateSchema = z.object({
  state_id: z.string().min(1),
  /** The app connection the saved calls, subscriptions and events belong to. */
  credential_id: z.string().min(1).optional(),
  /** Of the newest recorded event. It outlives the event, so a sequence is never used twice. */
  last_sequence: z.number().int().nonnegative().default(0),
}).strict();
type LocalServerState = z.infer<typeof localServerStateSchema>;
const LOCAL_SERVER_STATE_KEY = "current";

const persistedLocalSubscriptionSchema = z.object({
  subscription: localSubscriptionSchema,
  /** Where the server continues. Absent: never subscribed yet. Null: this event type cannot resume. */
  cursor: z.string().nullable().optional(),
  /** Events recorded since `cursor`. The server repeats them when it continues from there. */
  recorded: z.array(z.string()),
}).strict();
export type PersistedLocalSubscription = z.infer<typeof persistedLocalSubscriptionSchema>;
/** A server may put many events behind one cursor. The app removes a duplicate beyond this. */
const MAX_RECORDED_IDS = 1_000;

type Unnumbered<T> = T extends unknown ? Omit<T, "sequence" | "subscription_id"> : never;
/** An event, or the note that events are missing. `event_id` on a gap names the event it stands for. */
export type LocalEventRecord = Unnumbered<Extract<LocalEventItem, {kind: "event"}>>
  | (Unnumbered<Extract<LocalEventItem, {kind: "gap"}>> & {event_id?: string});

type RunnerStateData = {
  version: 1;
  events: Record<string, HcpHarnessEventPayload[]>;
  commandReceipts: Record<string, PersistedCommandReceipt>;
  localActionReceipts: Record<string, PersistedLocalActionReceipt>;
  providerSetupReceipts: Record<string, PersistedProviderSetupReceipt>;
  mcpReviews: Record<string, PersistedMcpReview>;
  nativeConversations: Record<string, NativeConversation>;
  nativeWork: Record<string, NativeWorkState>;
  providerAuthentications: Record<string, ProviderAuthenticationRecord>;
  localCalls: Record<string, PersistedLocalCall>;
  localServerState: Record<string, LocalServerState>;
  localSubscriptions: Record<string, PersistedLocalSubscription>;
  /** Not confirmed by the app yet. The key is the sequence, so JavaScript itself keeps them in order. */
  localEvents: Record<string, LocalEventItem>;
  exitedSessions: Record<string, true>;
};

// Validate every own key without dropping special JavaScript property names.
const nativeWorkDictionarySchema = z.unknown().transform((input, context): Record<string, z.infer<typeof harnessNativeWorkRecordSchema>> => {
  const result = Object.create(null) as Record<string, z.infer<typeof harnessNativeWorkRecordSchema>>;
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    context.addIssue({code: "custom", message: "Expected a native-work dictionary."}); return result;
  }
  for (const [key, value] of Object.entries(input)) {
    const parsed = harnessNativeWorkRecordSchema.safeParse(value);
    if (!parsed.success || parsed.data.work_id !== key) {
      context.addIssue({code: "custom", path: [key], message: "Invalid native-work dictionary entry."}); continue;
    }
    result[key] = parsed.data;
  }
  return result;
});
const nativeWorkStateSchema = z.object({scope: z.object({provider_instance_id: z.string(), provider_binding_hash: z.string(),
  workspace_id: z.string(), cwd: z.string(), execution_binding_hash: z.string(), execution_profile: z.string().optional(),
  conversation_key: z.string().min(1).max(512).optional(), provider_authentication: providerAuthenticationBindingSchema.optional()}).strict(),
  items: nativeWorkDictionarySchema, retired: nativeWorkDictionarySchema.default({}),
  /** Earlier admissions retain their exact execution binding when an idle policy changes. */
  execution_bindings: z.array(z.object({kind: z.enum(["root", "work"]), admission_id: z.string().min(1).max(512),
    binding_hash: z.string().min(1).max(512)}).strict()).max(2176)
    .refine(values => new Set(values.map(value => `${value.kind}:${value.admission_id}`)).size === values.length).optional(),
  custody: z.record(z.string(), nativeWorkCustodySchema).optional(),
  goals: z.array(z.object({admission_id: z.string().min(1).max(512), origin_turn_id: z.string().min(1).max(512),
    native_reference: z.string().min(1).max(512), objective: z.string().min(1).max(128 * 1024),
    token_budget: z.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
    expected_native_created_at: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER).optional(),
    phase: z.enum(["pending", "confirmed"]), snapshot: harnessNativeGoalRecordSchema.optional()}).strict()).max(128)
    .refine(values => new Set(values.map(value => value.admission_id)).size === values.length && values.every(value =>
      value.phase === "pending" ? !value.snapshot : value.snapshot?.admission_id === value.admission_id
      && value.snapshot.origin_turn_id === value.origin_turn_id && value.snapshot.native_reference === value.native_reference
      && value.snapshot.objective === value.objective && value.snapshot.token_budget === value.token_budget
      && (value.expected_native_created_at === undefined || value.snapshot.native_created_at === value.expected_native_created_at)), "Invalid native goal admission.").optional(),
  root_executions: z.array(z.object({admission_id: z.string().min(1).max(512), origin_turn_id: z.string().min(1).max(512),
    native_reference: z.string().min(1).max(512), goal_admission_id: z.string().min(1).max(512).optional(),
    native_execution_reference: z.string().min(1).max(512).optional(),
    requires_terminal_proof: z.literal(true).optional(), phase_status: z.enum(["completed", "interrupted", "failed"]).optional()}).strict().refine(value => !value.phase_status || !!value.native_execution_reference, "Native completion requires acknowledged execution identity.")).max(1024)
    .refine(values => new Set(values.map(value => value.admission_id)).size === values.length, "Duplicate native execution admission.").optional(),
  reconciliations: z.array(z.object({command_id: z.string().min(1).max(512), request_hash: z.string().regex(/^[a-f0-9]{64}$/),
    result: hcpConversationResultPayloadSchema}).strict()).max(1024).refine(values =>
      new Set(values.map(value => value.command_id)).size === values.length && values.every(value =>
        value.result.command_id === value.command_id && value.result.operation === "work" && value.result.work?.action === "reconcile"),
    "Invalid native reconciliation receipt.").optional(),
  forks: z.array(z.object({command_id: z.string().min(1).max(512), request_hash: z.string().regex(/^[a-f0-9]{64}$/),
    work_id: z.string().min(1).max(512), phase: z.enum(["pending", "completed"]),
    result: hcpConversationResultPayloadSchema.optional()}).strict()).max(1024).refine(values =>
      new Set(values.map(value => value.command_id)).size === values.length
      && values.every(value => value.phase === "completed" ? value.result?.command_id === value.command_id
        && value.result.operation === "work" && value.result.work?.action === "fork" && value.result.work.work_id === value.work_id : !value.result),
    "Invalid native child fork receipt.").optional(),
  closure_unconfirmed: z.literal(true).optional()}).strict();
export type NativeWorkState = z.infer<typeof nativeWorkStateSchema>;

const nativeHistoryReplacementIntentSchema = z.object({turn_id: z.string().min(1).max(512),
  reason: z.enum(["encrypted_content_rejected", "session_missing"]), source_native_thread_id: z.string().min(1).max(512)}).strict();
/**
 * Durable proof that HCP replaced an unusable native history. `pending` is written before
 * any native conversation is created; only `completeNativeHistoryReplacement` moves the
 * binding to `replacement_native_thread_id`, atomically with its public event.
 */
const nativeHistoryReplacementSchema = z.discriminatedUnion("phase", [
  nativeHistoryReplacementIntentSchema.extend({phase: z.literal("pending")}).strict(),
  nativeHistoryReplacementIntentSchema.extend({phase: z.literal("completed"), replacement_native_thread_id: z.string().min(1).max(512),
    native_fresh: z.literal(true).optional(), seed: harnessNativeHistorySeedSchema}).strict()
    .refine(value => value.replacement_native_thread_id !== value.source_native_thread_id, "A history replacement needs a new native conversation."),
]);
export type NativeHistoryReplacementIntent = z.infer<typeof nativeHistoryReplacementIntentSchema>;
export type NativeHistoryReplacementCompletion = {replacement_native_thread_id: string; native_fresh?: true;
  seed: z.infer<typeof harnessNativeHistorySeedSchema>};

/** One replacement per failure cause per turn: a retried turn that fails the same way keeps its failure. */
export function nativeHistoryReplacementSpent(conversation: NativeConversation, intent: Pick<NativeHistoryReplacementIntent, "turn_id" | "reason">): boolean {
  const prior = conversation.history_replacement;
  return prior?.phase === "completed" && prior.turn_id === intent.turn_id && prior.reason === intent.reason;
}

const nativeConversationSchema = z.object({native_thread_id: z.string().min(1), binding_hash: z.string().regex(/^[a-f0-9]{64}$/),
  policy_controls: nativePolicyControlReceiptsSchema.optional(),
  goal_controls: z.array(z.object({command_id: z.string().min(1).max(512), request_hash: z.string().regex(/^[a-f0-9]{64}$/),
    source_session_id: z.string().min(1).max(512), native_thread_id: z.string().min(1).max(512), action: z.enum(["pause", "clear"]),
    native_created_at: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER), phase: z.enum(["pending", "completed"]),
    result: harnessNativeGoalResultSchema.optional()}).strict().refine(value => value.phase === "pending" ? !value.result
      : value.result?.action === value.action && value.result.native_reference === value.native_thread_id
        && value.result.target_native_created_at === value.native_created_at,
    "Invalid native goal control receipt.")).max(1024).refine(values => new Set(values.map(value => value.command_id)).size === values.length,
      "Native goal controls require unique command identities.").optional(),
  feedback_submissions: z.array(z.object({command_id: z.string().min(1).max(512), request_hash: z.string().regex(/^[a-f0-9]{64}$/),
    source_session_id: z.string().min(1).max(512), native_thread_id: z.string().min(1).max(512),
    classification: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/), include_diagnostics: z.boolean(),
    phase: z.enum(["pending", "completed"]), result: z.object({source: z.literal("native"), feedback_id: z.string().min(1).max(512),
      classification: z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/), diagnostics_requested: z.boolean()}).strict().optional(),
  }).strict().refine(value => value.phase === "completed" ? value.result?.classification === value.classification
    && value.result.diagnostics_requested === value.include_diagnostics : value.result === undefined, "Invalid feedback dispatch receipt."))
    .max(1024).refine(value => new Set(value.map(item => item.command_id)).size === value.length, "Feedback dispatch identities must be unique.").optional(),
  configuration_base_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  configuration_authority_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  configuration_transitions: z.array(z.object({transition_id: z.string().min(1).max(512),
    change: z.enum(["policy", "mcp_catalog"]).optional(),
    source_binding_hash: z.string().regex(/^[a-f0-9]{64}$/), target_binding_hash: z.string().regex(/^[a-f0-9]{64}$/),
    expected_history_hash: z.string().regex(/^[a-f0-9]{64}$/), target_session_id: z.string().min(1).max(512),
    phase: z.enum(["pending", "completed"])}).strict()).max(1024).refine(value => new Set(value.map(item => item.transition_id)).size === value.length,
      "Configuration transitions must have unique identities.").optional(),
  updated_at: z.string().datetime({offset: true}), last_session_id: z.string(), provider_instance_id: z.string(), provider_binding_hash: z.string(), workspace_id: z.string(), cwd: z.string(),
  fresh: z.literal(true).optional(),
  /** The login this conversation is bound to for life; absent for unprotected use. */
  provider_authentication: providerAuthenticationBindingSchema.optional(),
  approval_policy: z.enum(["ask", "auto_edits", "full_access"]).optional(),
  approval_reviewer: z.enum(["user", "native_auto"]).optional(),
  approval_options: harnessApprovalOptionsSchema.optional(),
  injections: z.array(z.discriminatedUnion("phase", [
    z.object({command_id: z.string().min(1).max(512), request_hash: z.string().regex(/^[a-f0-9]{64}$/), phase: z.literal("pending")}).strict(),
    z.object({command_id: z.string().min(1).max(512), request_hash: z.string().regex(/^[a-f0-9]{64}$/), phase: z.literal("completed"), result: hcpConversationResultPayloadSchema}).strict(),
  ])).max(1024).superRefine((value, context) => {
    const commands = new Set<string>();
    for (const [index, receipt] of value.entries()) {
      if (commands.has(receipt.command_id)) context.addIssue({code: "custom", path: [index], message: "Injection commands must be unique."});
      commands.add(receipt.command_id);
      if (receipt.phase === "completed" && (receipt.result.command_id !== receipt.command_id || receipt.result.operation !== "inject"))
        context.addIssue({code: "custom", path: [index], message: "Completed injection evidence must match its dispatch command."});
    }
  }).optional(),
  rollback: z.object({command_id: z.string(), source_hash: z.string(), target_hash: z.string(), phase: z.enum(["pending", "completed"]),
    replacement_native_thread_id: z.string().optional(), native_fresh: z.literal(true).optional()}).strict().optional(),
  fork: z.object({command_id: z.string(), target_key: z.string(), target_session_id: z.string(), phase: z.enum(["pending", "completed"]),
    request_hash: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    result: hcpConversationResultPayloadSchema.optional()}).strict().optional(),
  history_replacement: nativeHistoryReplacementSchema.optional()}).strict();
export type NativeConversation = z.infer<typeof nativeConversationSchema>;

/** The current login generation of one configured instance, with the configuration it was observed under. */
const providerAuthenticationRecordSchema = z.object({
  configuration_hash: z.string().regex(/^[a-f0-9]{64}$/),
  binding: providerAuthenticationBindingSchema,
}).strict();
export type ProviderAuthenticationRecord = z.infer<typeof providerAuthenticationRecordSchema>;

const persistedCommandReceiptSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      payloadHash: z.string().min(1),
      outcome: z.literal("ack"),
      settledAt: z.string().datetime({ offset: true }),
      snapshotPayload: hcpSessionSnapshotPayloadSchema.optional(),
      conversationPayload: hcpConversationResultPayloadSchema.optional(),
    })
    .strict(),
  z
    .object({
      payloadHash: z.string().min(1),
      outcome: z.literal("nack"),
      settledAt: z.string().datetime({ offset: true }),
      nackPayload: hcpCommandNackPayloadSchema,
    })
    .strict(),
]);

const persistedLocalActionReceiptSchema = z.discriminatedUnion("outcome", [
  z
    .object({
      payloadHash: z.string().min(1),
      requestPayload: localActionRequestPayloadSchema,
      outcome: z.literal("response"),
      settledAt: z.string().datetime({ offset: true }),
      payload: localActionResponsePayloadSchema,
    })
    .strict(),
  z
    .object({
      payloadHash: z.string().min(1),
      requestPayload: localActionRequestPayloadSchema,
      outcome: z.literal("error"),
      settledAt: z.string().datetime({ offset: true }),
      payload: localActionErrorPayloadSchema,
    })
    .strict(),
]);

const persistedProviderSetupReceiptSchema = z.object({
  payloadHash: z.string().min(1),
  settledAt: z.string().datetime({ offset: true }),
  result: hcpProviderSetupResultPayloadSchema,
}).strict();

const runnerStateDataSchema = z
  .object({
    version: z.literal(1),
    events: z.record(z.string(), z.array(hcpHarnessEventPayloadSchema)),
    commandReceipts: z.record(z.string(), persistedCommandReceiptSchema),
    localActionReceipts: z.record(z.string(), persistedLocalActionReceiptSchema),
    providerSetupReceipts: z.record(z.string(), persistedProviderSetupReceiptSchema).default({}),
    mcpReviews: z.record(z.string(), persistedMcpReviewSchema).default({}),
    nativeConversations: z.record(z.string(), nativeConversationSchema).default({}),
    nativeWork: z.record(z.string(), nativeWorkStateSchema).default({}),
    providerAuthentications: z.record(z.string(), providerAuthenticationRecordSchema).default({}),
    localCalls: z.record(z.string(), persistedLocalCallSchema).default({}),
    localServerState: z.record(z.string(), localServerStateSchema).default({}),
    localSubscriptions: z.record(z.string(), persistedLocalSubscriptionSchema).default({}),
    localEvents: z.record(z.string(), localEventItemSchema).default({}),
    exitedSessions: z.record(z.string(), z.literal(true)).default({}),
  })
  .strict();

export type RunnerStateStoreOptions = {
  /** Most recent events kept for snapshots once the control plane has committed them. */
  eventRetentionPerSession?: number;
  /** Upper bound on retained events while a committing control plane has not confirmed them. */
  maxUncommittedEventsPerSession?: number;
  receiptRetentionMs?: number;
  now?: () => Date;
};

export interface RunnerStateStore {
  hasSessionExit(sessionId: string): boolean;
  nativeWorkState(sessionId: string): NativeWorkState | undefined;
  saveNativeWorkState(sessionId: string, state: NativeWorkState, event?: HcpHarnessEventPayload): void;
  removeEmptyNativeWorkState(sessionId: string): void;
  readonly contentDirectory?: string;
  getNativeConversation(key: string): NativeConversation | undefined;
  saveNativeConversation(key: string, conversation: NativeConversation): void;
  beginNativePolicyControl(key: string, receipt: NativePolicyControlReceipt): void;
  completeNativePolicyControl(key: string, sessionId: string, commandId: string, result: HcpConversationResultPayload, event?: HcpHarnessEventPayload): void;
  nativeConversationForSession(sessionId: string): {key: string; conversation: NativeConversation} | undefined;
  retireNativeConversation(key: string): void;
  beginNativeHistoryReplacement(key: string, intent: NativeHistoryReplacementIntent): void;
  completeNativeHistoryReplacement(key: string, completion: NativeHistoryReplacementCompletion, event: HcpHarnessEventPayload): void;
  getMcpReview(sessionId: string): PersistedMcpReview | undefined;
  pendingMcpReviews(): PersistedMcpReview[];
  saveMcpReview(review: PersistedMcpReview, event?: HcpHarnessEventPayload): void;
  clearMcpReview(sessionId: string, requestId: string, events?: HcpHarnessEventPayload[]): void;
  nextEventSequence(sessionId: string): number;
  appendEvent(event: HcpHarnessEventPayload): void;
  hasSessionEvents(sessionId: string): boolean;
  /** Sessions with retained events and no recorded exit. */
  openSessionIds(): string[];
  /** Every retained event of one session, oldest first. */
  retainedEvents(sessionId: string): HcpHarnessEventPayload[];
  retainedEventRanges(): HostRetainedEventRanges | undefined;
  /**
   * Records what the control plane durably committed. A `committed` cursor comes from
   * `host.events.committed` and switches retention to keep every later event until it is
   * committed too. A `resume` cursor from `host.accepted` only advances the cursor.
   */
  commitEvents(cursor: HostResumeCursor, source: "committed" | "resume"): void;
  replayEventsAfter(sessionId: string, lastEventSequence: number): HcpHarnessEventPayload[] | undefined;
  sessionSnapshot(commandId: string, sessionId: string): HcpSessionSnapshotPayload | undefined;
  getCommandReceipt(commandId: string): PersistedCommandReceipt | undefined;
  setCommandReceipt(commandId: string, receipt: PersistedCommandReceipt): void;
  getLocalActionReceipt(requestId: string): PersistedLocalActionReceipt | undefined;
  setLocalActionReceipt(requestId: string, receipt: PersistedLocalActionReceipt): void;
  getProviderSetupReceipt(requestId: string): PersistedProviderSetupReceipt | undefined;
  setProviderSetupReceipt(requestId: string, receipt: PersistedProviderSetupReceipt): void;
  providerAuthenticationIds(): string[];
  providerAuthentication(providerInstanceId: string): ProviderAuthenticationRecord | undefined;
  saveProviderAuthentication(record: ProviderAuthenticationRecord): void;
  deleteProviderAuthentication(providerInstanceId: string): void;
  /** The identity of the saved local calls, subscriptions and events. Another app connection never sees them: they are cleared and it gets a new identity. */
  openLocalServerState(credentialId: string | undefined, options: { create: true }): string;
  /** Without `create`, a runner that never had a local server saves nothing, so an earlier runner can still read its state. */
  openLocalServerState(credentialId: string | undefined, options: { create: boolean }): string | undefined;
  getLocalCall(callId: string): PersistedLocalCall | undefined;
  /** Durable when it returns. Leaves the earlier answer in place when it throws. */
  saveLocalCall(callId: string, call: Pick<PersistedLocalCall, "payloadHash" | "outcome">): void;
  localSubscription(subscriptionId: string): PersistedLocalSubscription | undefined;
  localSubscriptions(): PersistedLocalSubscription[];
  /** Replaces the whole set. One that is gone loses its cursor and its events; one that stays keeps both. */
  setLocalSubscriptions(subscriptions: LocalSubscription[]): void;
  /** Saves the event and the server's cursor in one write. An event recorded since that cursor is not recorded again. */
  recordLocalEvent(subscriptionId: string, record: LocalEventRecord, cursor: string | null | undefined): void;
  /** For a cursor that moved without an event. */
  saveLocalCursor(subscriptionId: string, cursor: string | null): void;
  /** Everything the app has not confirmed, oldest first. */
  localEvents(): LocalEventItem[];
  readonly localEventBytes: number;
  commitLocalEvents(throughSequence: number): void;
}

type LocalSection = "localServerState" | "localCalls" | "localSubscriptions" | "localEvents";
type Replacement = {[S in LocalSection]: [section: S, key: string, value: RunnerStateData[S][string] | undefined]}[LocalSection];

function jsonBytes(value: unknown): number {return value === undefined ? 0 : Buffer.byteLength(JSON.stringify(value));}

abstract class BaseRunnerStateStore implements RunnerStateStore {
  readonly #eventRetentionPerSession: number;
  readonly #maxUncommittedEventsPerSession: number;
  // Committed cursors are relearned from every connection, so they are not persisted.
  readonly #committedThrough = new Map<string, number>();
  // A control plane that never sends `host.events.committed` keeps the plain recent-event window.
  #committedCursorConfirmed = false;
  readonly #receiptRetentionMs: number;
  readonly #now: () => Date;
  #localEventBytes: number;
  protected data: RunnerStateData;

  constructor(data: RunnerStateData, options: RunnerStateStoreOptions) {
    this.data = data;
    // External IDs are dictionary keys, including Object.prototype names.
    for (const key of ["events", "commandReceipts", "localActionReceipts", "providerSetupReceipts", "mcpReviews", "nativeConversations", "nativeWork", "providerAuthentications", "localCalls", "localServerState", "localSubscriptions", "localEvents", "exitedSessions"] as const)
      this.data[key] = Object.assign(Object.create(null), this.data[key]);
    for (const [id, events] of Object.entries(data.events))
      if (events.some(event => event.event_type === "session.exited")) this.data.exitedSessions[id] = true;
    this.#eventRetentionPerSession = options.eventRetentionPerSession ?? DEFAULT_EVENT_RETENTION_PER_SESSION;
    this.#maxUncommittedEventsPerSession = options.maxUncommittedEventsPerSession
      ?? Math.max(DEFAULT_MAX_UNCOMMITTED_EVENTS_PER_SESSION, this.#eventRetentionPerSession);
    this.#receiptRetentionMs = options.receiptRetentionMs ?? DEFAULT_RECEIPT_RETENTION_MS;
    this.#now = options.now ?? (() => new Date());
    if (!Number.isInteger(this.#eventRetentionPerSession) || this.#eventRetentionPerSession < 1) {
      throw new Error("eventRetentionPerSession must be a positive integer.");
    }
    if (!Number.isInteger(this.#maxUncommittedEventsPerSession) || this.#maxUncommittedEventsPerSession < this.#eventRetentionPerSession) {
      throw new Error("maxUncommittedEventsPerSession must be an integer of at least eventRetentionPerSession.");
    }
    if (!Number.isFinite(this.#receiptRetentionMs) || this.#receiptRetentionMs <= 0) {
      throw new Error("receiptRetentionMs must be positive.");
    }
    this.#pruneExpiredReceipts();
    this.#localEventBytes = Object.values(this.data.localEvents).reduce((sum, item) => sum + jsonBytes(item), 0);
  }

  /** Makes one atomic group of changes, already applied to `data`, durable before returning. */
  abstract persist(changes: StateChange[]): void;

  /** The change that makes the current record of `key`, or its absence, durable. */
  #record(section: RecordSection, key: string): StateChange {
    const value: unknown = this.data[section][key];
    return value === undefined ? {op: "delete", section, key} : {op: "set", section, key, value};
  }

  getNativeConversation(key: string): NativeConversation | undefined {
    const conversation = this.data.nativeConversations[key];
    return conversation ? structuredClone(conversation) : undefined;
  }

  hasSessionExit(sessionId: string): boolean {return this.data.exitedSessions[sessionId] === true;}

  nativeWorkState(sessionId: string): NativeWorkState | undefined {
    const state = this.data.nativeWork[sessionId];
    if (!state) return undefined;
    const copy = structuredClone(state);
    copy.items = Object.assign(Object.create(null), copy.items);
    copy.retired = Object.assign(Object.create(null), copy.retired);
    return copy;
  }

  saveNativeWorkState(sessionId: string, input: NativeWorkState, event?: HcpHarnessEventPayload): void {
    const state = nativeWorkStateSchema.parse(input);
    if (Object.keys(state.items).length !== Object.keys(input.items).length || Object.keys(state.retired).length !== Object.keys(input.retired).length)
      throw new Error("Native work dictionary keys were not preserved by validation.");
    state.items = Object.assign(Object.create(null), state.items);
    state.retired = Object.assign(Object.create(null), state.retired);
    const previous = this.data.nativeWork[sessionId];
    if (previous?.closure_unconfirmed && !state.closure_unconfirmed) throw new Error("Unconfirmed native closure requires authoritative reconciliation; it cannot be cleared by metadata updates.");
    if (!previous && Object.keys(this.data.nativeWork).length >= 1024) throw new Error("Native work session capacity exceeded.");
    if (Object.keys(state.items).length > 128) throw new Error("Native work capacity exceeded; retire completed work before admitting another child.");
    if (Object.keys(state.retired).length > 1024) throw new Error("Native work tombstone capacity exceeded; close the execution lease before retiring further work.");
    if (Object.entries(state.items).some(([key, work]) => key !== work.work_id)) throw new Error("Native work identity mismatch.");
    if (previous && JSON.stringify(previous.scope) !== JSON.stringify(state.scope)) throw new Error("Native work execution scope changed.");
    for (const binding of state.execution_bindings ?? []) {
      const exists = binding.kind === "root" ? state.root_executions?.some(root => root.admission_id === binding.admission_id)
        : !!(state.items[binding.admission_id] ?? state.retired[binding.admission_id]);
      const prior = previous?.execution_bindings?.find(value => value.kind === binding.kind && value.admission_id === binding.admission_id);
      if (!exists || !prior && binding.binding_hash !== state.scope.execution_binding_hash)
        throw new Error("Native execution policy history must belong to its admitted configuration.");
    }
    for (const binding of previous?.execution_bindings ?? []) if (!isDeepStrictEqual(binding,
      state.execution_bindings?.find(value => value.kind === binding.kind && value.admission_id === binding.admission_id)))
      throw new Error("Native execution policy history cannot be erased or replaced.");
    if (Object.keys(state.custody ?? {}).length > 1152) throw new Error("Native work custody capacity exceeded.");
    for (const [id, proof] of Object.entries(state.custody ?? {})) {
      const work = state.items[id] ?? state.retired[id];
      if (!work || id !== proof.work_id || work.native_reference !== proof.native_reference
        || work.origin_turn_id !== proof.origin_turn_id || work.parent_work_id !== proof.parent_work_id || work.kind !== "agent")
        throw new Error("Native work custody does not match its admitted child.");
    }
    for (const [id, proof] of Object.entries(previous?.custody ?? {})) {
      const next = state.custody?.[id];
      const {native_execution_reference: _newExecution, ...nextAdmission} = next ?? {};
      const {native_execution_reference: _oldExecution, ...admission} = proof;
      if (!next || !isDeepStrictEqual(nextAdmission, admission) || proof.native_execution_reference && next.native_execution_reference !== proof.native_execution_reference)
        throw new Error("Native work custody cannot be replaced or removed.");
    }
    for (const receipt of previous?.forks ?? []) {
      const next = state.forks?.find(value => value.command_id === receipt.command_id);
      if (!next || next.work_id !== receipt.work_id || next.request_hash !== receipt.request_hash
        || receipt.phase === "completed" && !isDeepStrictEqual(next, receipt))
        throw new Error("Native child fork dispatch receipts cannot be removed or replaced.");
    }
    for (const receipt of previous?.reconciliations ?? []) {
      if (!isDeepStrictEqual(state.reconciliations?.find(value => value.command_id === receipt.command_id), receipt))
        throw new Error("Native reconciliation receipts cannot be removed or replaced.");
    }
    for (const execution of previous?.root_executions ?? []) {
      const next = state.root_executions?.find(value => value.admission_id === execution.admission_id);
      if (!next || next.origin_turn_id !== execution.origin_turn_id || next.native_reference !== execution.native_reference
        || next.goal_admission_id !== execution.goal_admission_id || next.requires_terminal_proof !== execution.requires_terminal_proof
        || execution.native_execution_reference && next.native_execution_reference !== execution.native_execution_reference
        || execution.phase_status && next.phase_status !== execution.phase_status)
        throw new Error("Native root execution admissions cannot be removed or replaced.");
    }
    for (const execution of state.root_executions ?? []) if (execution.goal_admission_id && !state.goals?.some(goal =>
      goal.admission_id === execution.goal_admission_id && goal.phase === "confirmed"
      && goal.origin_turn_id === execution.origin_turn_id && goal.native_reference === execution.native_reference))
      throw new Error("Native autonomous execution requires its confirmed original goal admission.");
    for (const goal of previous?.goals ?? []) {
      const next = state.goals?.find(value => value.admission_id === goal.admission_id);
      if (!next || next.origin_turn_id !== goal.origin_turn_id || next.native_reference !== goal.native_reference
        || next.objective !== goal.objective || next.token_budget !== goal.token_budget || next.expected_native_created_at !== goal.expected_native_created_at
        || goal.phase === "confirmed" && next.phase !== "confirmed"
        || goal.snapshot && (!next.snapshot || next.snapshot.native_created_at !== goal.snapshot.native_created_at
          || next.snapshot.native_updated_at < goal.snapshot.native_updated_at || next.snapshot.tokens_used < goal.snapshot.tokens_used
          || next.snapshot.time_used_seconds < goal.snapshot.time_used_seconds))
        throw new Error("Native goal admissions cannot be removed, replaced or regressed.");
    }
    if (event && event.session_id !== sessionId) throw new Error("Native work event targets another session.");
    const previousEvents = this.data.events[sessionId];
    this.data.nativeWork[sessionId] = state;
    try {
      this.persist([this.#record("nativeWork", sessionId),
        ...(event ? [this.#appendEvent(hcpHarnessEventPayloadSchema.parse(event) as HcpHarnessEventPayload)] : [])]);
    } catch (error) {
      if (previous) this.data.nativeWork[sessionId] = previous; else delete this.data.nativeWork[sessionId];
      if (previousEvents) this.data.events[sessionId] = previousEvents; else delete this.data.events[sessionId];
      throw error;
    }
  }

  removeEmptyNativeWorkState(sessionId: string): void {
    const previous = this.data.nativeWork[sessionId];
    if (!previous || previous.closure_unconfirmed || Object.keys(previous.items).length || Object.keys(previous.retired).length
      || previous.root_executions?.length || previous.goals?.length || previous.forks?.length || previous.reconciliations?.length
      || Object.keys(previous.custody ?? {}).length) return;
    delete this.data.nativeWork[sessionId];
    try {this.persist([this.#record("nativeWork", sessionId)]);} catch (error) {this.data.nativeWork[sessionId] = previous; throw error;}
  }

  beginNativePolicyControl(key: string, input: NativePolicyControlReceipt): void {
    const receipt = nativePolicyControlReceiptSchema.parse(input), previous = this.data.nativeConversations[key];
    const work = this.data.nativeWork[receipt.source_session_id];
    if (receipt.phase !== "pending" || !previous || !work || previous.last_session_id !== receipt.source_session_id
      || previous.native_thread_id !== receipt.native_reference || previous.binding_hash !== receipt.source_binding_hash
      || work.scope.conversation_key !== key || work.scope.execution_binding_hash !== receipt.source_binding_hash
      || work.scope.provider_binding_hash !== previous.provider_binding_hash || work.scope.workspace_id !== previous.workspace_id || work.scope.cwd !== previous.cwd)
      throw new Error("Native policy dispatch requires its original conversation and execution owner.");
    if (work.closure_unconfirmed || Object.values(work.items).some(item => !isNativeWorkTerminal(item.status))
      || work.root_executions?.some(root => !root.native_execution_reference || root.requires_terminal_proof && !root.phase_status)
      || work.goals?.some(goal => goal.phase === "pending" || goal.snapshot?.status === "active")
      || work.forks?.some(fork => fork.phase === "pending") || this.data.mcpReviews[receipt.source_session_id]
      || previous.policy_controls?.some(control => control.phase === "pending")
      || previous.configuration_transitions?.some(control => control.phase === "pending")
      || previous.injections?.some(control => control.phase === "pending") || previous.fork?.phase === "pending" || previous.rollback?.phase === "pending"
      || previous.goal_controls?.some(control => control.phase === "pending") || previous.feedback_submissions?.some(control => control.phase === "pending"))
      throw new Error("Native policy dispatch cannot bypass outstanding work, callbacks or uncertain mutations.");
    const inventoryHash = createHash("sha256").update(JSON.stringify(work)).digest("hex");
    if (receipt.execution_inventory_hash && receipt.execution_inventory_hash !== inventoryHash)
      throw new Error("Native policy dispatch inventory changed before its durable fence.");
    const next = nativeConversationSchema.parse({...previous, policy_controls: [...(previous.policy_controls ?? []),
      {...receipt, execution_inventory_hash: inventoryHash}]});
    this.data.nativeConversations[key] = next;
    try {this.persist([this.#record("nativeConversations", key)]);} catch (failure) {this.data.nativeConversations[key] = previous; throw failure;}
  }

  completeNativePolicyControl(key: string, sessionId: string, commandId: string, input: HcpConversationResultPayload, event?: HcpHarnessEventPayload): void {
    const previous = this.data.nativeConversations[key], work = this.data.nativeWork[sessionId];
    const receipt = previous?.policy_controls?.find(control => control.command_id === commandId);
    if (!previous || !work || !receipt || receipt.phase !== "pending" || receipt.source_session_id !== sessionId
      || previous.last_session_id !== sessionId || previous.native_thread_id !== receipt.native_reference
      || previous.binding_hash !== receipt.source_binding_hash || work.scope.execution_binding_hash !== receipt.source_binding_hash
      || work.scope.conversation_key !== key || work.closure_unconfirmed || this.data.mcpReviews[sessionId]
      || receipt.execution_inventory_hash !== createHash("sha256").update(JSON.stringify(work)).digest("hex"))
      throw new Error("Native policy confirmation requires its retained original dispatch fence.");
    const result = hcpConversationResultPayloadSchema.parse(input);
    const completed = nativePolicyControlReceiptSchema.parse({...receipt, phase: "completed", result});
    const bindings = [...(work.execution_bindings ?? [])];
    const retain = (kind: "root" | "work", admission_id: string) => {
      if (!bindings.some(binding => binding.kind === kind && binding.admission_id === admission_id))
        bindings.push({kind, admission_id, binding_hash: work.scope.execution_binding_hash});
    };
    for (const root of work.root_executions ?? []) retain("root", root.admission_id);
    for (const id of new Set([...Object.keys(work.items), ...Object.keys(work.retired)])) retain("work", id);
    const nextWork = nativeWorkStateSchema.parse({...work, execution_bindings: bindings,
      scope: {...work.scope, execution_binding_hash: receipt.target_binding_hash}});
    const nextConversation = nativeConversationSchema.parse({...previous, binding_hash: receipt.target_binding_hash,
      approval_policy: receipt.selection.approval_policy, approval_reviewer: receipt.selection.approval_reviewer,
      updated_at: this.#now().toISOString(), policy_controls: previous.policy_controls!.map(control => control.command_id === commandId ? completed : control)});
    if (event && (event.session_id !== sessionId || event.event_type !== "session.configured"))
      throw new Error("Native policy configuration events require the same physical owner's session.");
    const events = this.data.events[sessionId];
    this.data.nativeConversations[key] = nextConversation; this.data.nativeWork[sessionId] = nextWork;
    try {
      this.persist([this.#record("nativeConversations", key), this.#record("nativeWork", sessionId),
        ...(event ? [this.#appendEvent(hcpHarnessEventPayloadSchema.parse(event) as HcpHarnessEventPayload)] : [])]);
    }
    catch (failure) {
      this.data.nativeConversations[key] = previous; this.data.nativeWork[sessionId] = work;
      if (events) this.data.events[sessionId] = events; else delete this.data.events[sessionId];
      throw failure;
    }
  }

  saveNativeConversation(key: string, input: NativeConversation): void {
    if (!key || key.length > 512) throw new Error("Invalid native conversation key.");
    const conversation = nativeConversationSchema.parse(input);
    const previous = this.data.nativeConversations[key];
    if (!isDeepStrictEqual(previous?.policy_controls ?? [], conversation.policy_controls ?? []))
      throw new Error("Native policy control evidence requires its dedicated atomic dispatch and confirmation path.");
    if (!isDeepStrictEqual(previous?.history_replacement, conversation.history_replacement))
      throw new Error("Native history replacement evidence requires its dedicated intent and completion path.");
    for (const receipt of previous?.goal_controls ?? []) {
      const next = conversation.goal_controls?.find(item => item.command_id === receipt.command_id);
      const {result: _previousResult, phase: _previousPhase, ...intent} = receipt;
      const {result: _nextResult, phase: _nextPhase, ...nextIntent} = next ?? {};
      if (!next || !isDeepStrictEqual(intent, nextIntent) || receipt.phase === "completed" && !isDeepStrictEqual(next, receipt))
        throw new Error("Native goal control dispatch evidence cannot be removed or rewritten.");
    }
    if (conversation.goal_controls?.some(receipt => receipt.phase === "completed"
      && !previous?.goal_controls?.some(prior => prior.command_id === receipt.command_id)))
      throw new Error("Native goal control completion requires its prior durable dispatch fence.");
    for (const receipt of previous?.feedback_submissions ?? []) {
      const next = conversation.feedback_submissions?.find(item => item.command_id === receipt.command_id);
      if (!next) throw new Error("Native feedback dispatch evidence cannot be erased.");
      const {result: ignored, ...nextIntent} = next;
      const {result: priorResult, ...priorIntent} = receipt;
      if (JSON.stringify({...nextIntent, phase: receipt.phase}) !== JSON.stringify(priorIntent)
        || receipt.phase === "completed" && JSON.stringify(next) !== JSON.stringify(receipt))
        throw new Error("Native feedback dispatch evidence cannot be rewritten.");
    }
    if (conversation.feedback_submissions?.some(receipt => receipt.phase === "completed"
      && !previous?.feedback_submissions?.some(prior => prior.command_id === receipt.command_id)))
      throw new Error("Native feedback completion requires its prior durable dispatch fence.");
    const provenReplacement = previous?.rollback?.phase === "completed" &&
      previous.rollback.replacement_native_thread_id === conversation.native_thread_id &&
      JSON.stringify(previous.rollback) === JSON.stringify(conversation.rollback) && previous.rollback.native_fresh === conversation.fresh;
    const provenTransition = previous?.configuration_base_hash !== undefined
      && previous.configuration_transitions?.some(receipt => receipt.phase === "pending" && receipt.source_binding_hash === previous.binding_hash
        && (previous.configuration_base_hash === conversation.configuration_base_hash
          || receipt.change === "mcp_catalog" && previous.configuration_authority_hash !== undefined
            && previous.configuration_authority_hash === conversation.configuration_authority_hash)
        && receipt.target_binding_hash === conversation.binding_hash && receipt.target_session_id === conversation.last_session_id
        && conversation.configuration_transitions?.some(next => next.phase === "completed"
          && JSON.stringify({...next, phase: "pending"}) === JSON.stringify(receipt))) === true;
    if (previous?.configuration_base_hash && previous.configuration_base_hash !== conversation.configuration_base_hash && !provenTransition)
      throw new Error("Native conversation configuration base changed.");
    if (previous?.configuration_authority_hash && previous.configuration_authority_hash !== conversation.configuration_authority_hash)
      throw new Error("Native conversation authority cannot change through catalog replacement.");
    for (const receipt of previous?.configuration_transitions ?? []) {
      const next = conversation.configuration_transitions?.find(item => item.transition_id === receipt.transition_id);
      if (!next || JSON.stringify({...next, phase: receipt.phase}) !== JSON.stringify(receipt)
        || receipt.phase === "completed" && next.phase !== "completed" || receipt.phase === "pending" && next.phase === "completed" && !provenTransition)
        throw new Error("Native configuration transition evidence cannot be erased or rewritten.");
    }
    if (previous && conversation.configuration_transitions?.some(receipt => receipt.phase === "completed"
      && !previous.configuration_transitions?.some(prior => prior.transition_id === receipt.transition_id)))
      throw new Error("Native configuration completion requires its prior durable dispatch fence.");
    if (previous && ((!provenTransition && previous.binding_hash !== conversation.binding_hash) ||
        previous.provider_binding_hash !== conversation.provider_binding_hash || previous.provider_instance_id !== conversation.provider_instance_id ||
        previous.workspace_id !== conversation.workspace_id || previous.cwd !== conversation.cwd ||
        (!provenTransition && previous.approval_policy !== undefined && previous.approval_policy !== conversation.approval_policy) ||
        (!provenTransition && (previous.approval_reviewer ?? "user") !== (conversation.approval_reviewer ?? "user")) ||
        (previous.native_thread_id !== conversation.native_thread_id && !provenReplacement)))
      throw new Error("Native conversation identity or execution scope changed.");
    if (!previous && Object.keys(this.data.nativeConversations).length >= 1024)
      throw new Error("Native conversation capacity exceeded; retire old runner conversations before starting another.");
    this.data.nativeConversations[key] = conversation;
    try {this.persist([this.#record("nativeConversations", key)]);} catch (error) {
      if (previous) this.data.nativeConversations[key] = previous; else delete this.data.nativeConversations[key];
      throw error;
    }
  }

  nativeConversationForSession(sessionId: string): {key: string; conversation: NativeConversation} | undefined {
    const entry = Object.entries(this.data.nativeConversations).find(([, conversation]) => conversation.last_session_id === sessionId);
    return entry ? {key: entry[0], conversation: structuredClone(entry[1])} : undefined;
  }

  beginNativeHistoryReplacement(key: string, input: NativeHistoryReplacementIntent): void {
    const intent = nativeHistoryReplacementIntentSchema.parse(input), previous = this.data.nativeConversations[key];
    if (!previous || previous.native_thread_id !== intent.source_native_thread_id)
      throw new Error("A history replacement must target the conversation's current native binding.");
    if (nativeHistoryReplacementSpent(previous, intent))
      throw new Error("This turn already replaced the native history for the same cause.");
    // A pending intent is never a blocker: its replacement was never bound, so a new
    // intent supersedes it and any orphaned native conversation stays unreferenced.
    const next = nativeConversationSchema.parse({...previous, history_replacement: {...intent, phase: "pending"}});
    this.data.nativeConversations[key] = next;
    try {this.persist([this.#record("nativeConversations", key)]);} catch (failure) {this.data.nativeConversations[key] = previous; throw failure;}
  }

  completeNativeHistoryReplacement(key: string, completion: NativeHistoryReplacementCompletion, event: HcpHarnessEventPayload): void {
    const previous = this.data.nativeConversations[key], intent = previous?.history_replacement;
    if (!previous || intent?.phase !== "pending" || previous.native_thread_id !== intent.source_native_thread_id)
      throw new Error("A history replacement completes only its durable pending intent.");
    const {fresh: _fresh, ...binding} = previous;
    const next = nativeConversationSchema.parse({...binding, native_thread_id: completion.replacement_native_thread_id,
      ...(completion.native_fresh ? {fresh: true} : {}), updated_at: new Date().toISOString(),
      history_replacement: {...intent, phase: "completed", replacement_native_thread_id: completion.replacement_native_thread_id,
        ...(completion.native_fresh ? {native_fresh: true} : {}), seed: completion.seed}});
    const published = hcpHarnessEventPayloadSchema.parse(event) as HcpHarnessEventPayload;
    const reported = published.event_type === "native.conversation.replaced" ? harnessNativeConversationReplacementSchema.parse(published.data) : undefined;
    if (!reported || published.turn_id !== intent.turn_id || published.session_id !== previous.last_session_id
      || reported.previous_native_reference !== intent.source_native_thread_id || reported.native_reference !== completion.replacement_native_thread_id
      || reported.reason !== intent.reason || !isDeepStrictEqual(reported.seed, completion.seed))
      throw new Error("The replacement event must report exactly its durable replacement.");
    const previousEvents = this.data.events[published.session_id];
    this.data.nativeConversations[key] = next;
    try {this.persist([this.#record("nativeConversations", key), this.#appendEvent(published)]);} catch (failure) {
      this.data.nativeConversations[key] = previous;
      if (previousEvents) this.data.events[published.session_id] = previousEvents; else delete this.data.events[published.session_id];
      throw failure;
    }
  }

  retireNativeConversation(key: string): void {
    const prior = this.data.nativeConversations[key];
    if (prior?.policy_controls?.some(receipt => receipt.phase === "pending"))
      throw new Error("An uncertain native policy dispatch cannot be erased by retirement.");
    delete this.data.nativeConversations[key];
    try {this.persist([this.#record("nativeConversations", key)]);} catch (error) {if (prior) this.data.nativeConversations[key] = prior; throw error;}
  }

  nextEventSequence(sessionId: string): number {
    return (this.data.events[sessionId]?.at(-1)?.sequence ?? 0) + 1;
  }

  appendEvent(event: HcpHarnessEventPayload): void {
    const previous = this.data.events[event.session_id];
    const exited = this.data.exitedSessions[event.session_id];
    try {this.persist([this.#appendEvent(event)]);} catch (error) {
      if (previous) this.data.events[event.session_id] = previous; else delete this.data.events[event.session_id];
      if (exited) this.data.exitedSessions[event.session_id] = true; else delete this.data.exitedSessions[event.session_id];
      throw error;
    }
  }

  #appendEvent(event: HcpHarnessEventPayload): StateChange {
    const expectedSequence: number = this.nextEventSequence(event.session_id);
    if (event.sequence !== expectedSequence) {
      throw new Error(
        `Event sequence ${event.sequence} for session '${event.session_id}' does not match expected sequence ${expectedSequence}.`,
      );
    }
    const events: HcpHarnessEventPayload[] = [...(this.data.events[event.session_id] ?? [])];
    events.push(event);
    this.#pruneEvents(event.session_id, events);
    this.data.events[event.session_id] = events;
    if (event.event_type === "session.exited") this.data.exitedSessions[event.session_id] = true;
    return {op: "event", event, first: events[0]!.sequence};
  }

  getMcpReview(sessionId: string): PersistedMcpReview | undefined {
    const review = this.data.mcpReviews[sessionId];
    return review ? structuredClone(review) : undefined;
  }

  pendingMcpReviews(): PersistedMcpReview[] {
    return structuredClone(Object.values(this.data.mcpReviews));
  }

  saveMcpReview(input: PersistedMcpReview, event?: HcpHarnessEventPayload): void {
    const review = persistedMcpReviewSchema.parse(input);
    const sessionId = review.start.session_id;
    const previous = this.data.mcpReviews[sessionId];
    if (!previous && Object.keys(this.data.mcpReviews).length >= 16) throw new Error("Pending MCP continuation capacity exceeded.");
    if (previous && previous.request_id !== review.request_id) throw new Error("A pending MCP continuation cannot be replaced.");
    if (createHash("sha256").update(review.action_json).digest("hex") !== review.action_hash) throw new Error("MCP review action hash changed.");
    validateMcpTransition(previous, review, event);
    this.#persistMcpChange(sessionId, () => {
      this.data.mcpReviews[sessionId] = review;
      if (!event) return [];
      hcpHarnessEventPayloadSchema.parse(event);
      return [this.#appendEvent(structuredClone(event))];
    });
  }

  clearMcpReview(sessionId: string, requestId: string, events: HcpHarnessEventPayload[] = []): void {
    const review = this.data.mcpReviews[sessionId];
    if (!review || review.request_id !== requestId) throw new Error("MCP continuation identity changed.");
    this.#persistMcpChange(sessionId, () => {
      const appended = events.map(event => {
        if (event.session_id !== sessionId) throw new Error("MCP cleanup event has another session binding.");
        hcpHarnessEventPayloadSchema.parse(event);
        return this.#appendEvent(structuredClone(event));
      });
      delete this.data.mcpReviews[sessionId];
      return appended;
    });
  }

  #persistMcpChange(sessionId: string, change: () => StateChange[]): void {
    const review = this.data.mcpReviews[sessionId];
    const events = this.data.events[sessionId];
    const exited = this.data.exitedSessions[sessionId];
    try {
      const appended = change();
      this.persist([this.#record("mcpReviews", sessionId), ...appended]);
    } catch (error: unknown) {
      if (review) this.data.mcpReviews[sessionId] = review; else delete this.data.mcpReviews[sessionId];
      if (events) this.data.events[sessionId] = events; else delete this.data.events[sessionId];
      if (exited) this.data.exitedSessions[sessionId] = true; else delete this.data.exitedSessions[sessionId];
      throw error;
    }
  }

  hasSessionEvents(sessionId: string): boolean {
    return (this.data.events[sessionId]?.length ?? 0) > 0;
  }

  openSessionIds(): string[] {
    return Object.keys(this.data.events).filter(sessionId => this.data.exitedSessions[sessionId] !== true);
  }

  retainedEvents(sessionId: string): HcpHarnessEventPayload[] {
    return structuredClone(this.data.events[sessionId] ?? []);
  }

  retainedEventRanges(): HostRetainedEventRanges | undefined {
    const sessions: HostRetainedEventRanges["sessions"] = Object.entries(this.data.events)
      .map(([sessionId, events]) => {
        const firstEvent: HcpHarnessEventPayload | undefined = events[0];
        const lastEvent: HcpHarnessEventPayload | undefined = events.at(-1);
        return firstEvent && lastEvent
          ? {
              session_id: sessionId,
              first_event_sequence: firstEvent.sequence,
              last_event_sequence: lastEvent.sequence,
            }
          : undefined;
      })
      .filter((range): range is HostRetainedEventRanges["sessions"][number] => range !== undefined)
      .sort((left, right): number => left.session_id.localeCompare(right.session_id));
    return sessions.length > 0 ? { sessions } : undefined;
  }

  commitEvents(cursor: HostResumeCursor, source: "committed" | "resume"): void {
    if (source === "committed") this.#committedCursorConfirmed = true;
    const trimmed: StateChange[] = [];
    for (const {session_id: sessionId, last_event_sequence: sequence} of cursor.sessions) {
      if (sequence <= (this.#committedThrough.get(sessionId) ?? 0)) continue;
      this.#committedThrough.set(sessionId, sequence);
      const events = this.data.events[sessionId];
      if (!events) continue;
      const before = events.length;
      this.#pruneEvents(sessionId, events);
      if (events.length !== before) trimmed.push({op: "trim", session_id: sessionId, first: events[0]!.sequence});
    }
    if (trimmed.length) this.persist(trimmed);
  }

  /**
   * Keeps the most recent window, and while a control plane confirms commits, also every event
   * after its committed cursor: replay after a reconnect starts from that cursor.
   */
  #pruneEvents(sessionId: string, events: HcpHarnessEventPayload[]): void {
    const committed = this.#committedThrough.get(sessionId) ?? 0;
    while (events.length > this.#eventRetentionPerSession) {
      const keepUncommitted = this.#committedCursorConfirmed && events[0]!.sequence > committed
        && events.length <= this.#maxUncommittedEventsPerSession;
      if (keepUncommitted) break;
      events.shift();
    }
  }

  replayEventsAfter(sessionId: string, lastEventSequence: number): HcpHarnessEventPayload[] | undefined {
    const events: HcpHarnessEventPayload[] | undefined = this.data.events[sessionId];
    const firstSequence: number | undefined = events?.[0]?.sequence;
    const finalSequence: number | undefined = events?.at(-1)?.sequence;
    if (
      !events ||
      firstSequence === undefined ||
      finalSequence === undefined ||
      lastEventSequence < firstSequence - 1 ||
      lastEventSequence > finalSequence
    ) {
      return undefined;
    }
    return events.filter((event: HcpHarnessEventPayload): boolean => event.sequence > lastEventSequence);
  }

  sessionSnapshot(commandId: string, sessionId: string): HcpSessionSnapshotPayload | undefined {
    const events: HcpHarnessEventPayload[] | undefined = this.data.events[sessionId];
    if (!events || events.length === 0) {
      return undefined;
    }
    const generatedAt: string = this.#now().toISOString();
    const retainedStartsAtOne: boolean = events[0]?.sequence === 1;
    const selectedEvents: HcpHarnessEventPayload[] = [...events];
    while (selectedEvents.length > 0) {
      const firstEvent: HcpHarnessEventPayload = selectedEvents[0]!;
      const finalEvent: HcpHarnessEventPayload = selectedEvents.at(-1)!;
      const base = {
        command_id: commandId,
        session_id: sessionId,
        generated_at: generatedAt,
        from_sequence: firstEvent.sequence,
        through_sequence: finalEvent.sequence,
        events: [...selectedEvents],
        tombstones: [],
      };
      const complete: boolean = retainedStartsAtOne && selectedEvents.length === events.length;
      const snapshot: HcpSessionSnapshotPayload = complete
        ? { ...base, completeness: "complete", omission_semantics: "replace", from_sequence: 1 }
        : {
            ...base,
            completeness: "partial",
            omission_semantics: "preserve",
            reason: retainedStartsAtOne ? "size_limit" : "retention_gap",
          };
      if (Buffer.byteLength(JSON.stringify(snapshot), "utf8") <= HCP_PAYLOAD_MAX_ENCODED_BYTES) {
        return snapshot;
      }
      selectedEvents.shift();
    }
    return undefined;
  }

  getCommandReceipt(commandId: string): PersistedCommandReceipt | undefined {
    this.#pruneExpiredReceipts();
    return this.data.commandReceipts[commandId];
  }

  setCommandReceipt(commandId: string, receipt: PersistedCommandReceipt): void {
    this.data.commandReceipts[commandId] = receipt;
    this.#pruneExpiredReceipts();
    this.persist([this.#record("commandReceipts", commandId)]);
  }

  getLocalActionReceipt(requestId: string): PersistedLocalActionReceipt | undefined {
    this.#pruneExpiredReceipts();
    return this.data.localActionReceipts[requestId];
  }

  setLocalActionReceipt(requestId: string, receipt: PersistedLocalActionReceipt): void {
    this.data.localActionReceipts[requestId] = receipt;
    this.#pruneExpiredReceipts();
    this.persist([this.#record("localActionReceipts", requestId)]);
  }

  getProviderSetupReceipt(requestId: string): PersistedProviderSetupReceipt | undefined {
    this.#pruneExpiredReceipts();
    return this.data.providerSetupReceipts[requestId];
  }

  setProviderSetupReceipt(requestId: string, receipt: PersistedProviderSetupReceipt): void {
    this.data.providerSetupReceipts[requestId] = receipt;
    this.#pruneExpiredReceipts();
    this.persist([this.#record("providerSetupReceipts", requestId)]);
  }

  providerAuthenticationIds(): string[] {return Object.keys(this.data.providerAuthentications);}

  providerAuthentication(providerInstanceId: string): ProviderAuthenticationRecord | undefined {
    const record = this.data.providerAuthentications[providerInstanceId];
    return record && structuredClone(record);
  }

  saveProviderAuthentication(record: ProviderAuthenticationRecord): void {
    const id = record.binding.provider_instance_id;
    this.data.providerAuthentications[id] = structuredClone(record);
    this.persist([this.#record("providerAuthentications", id)]);
  }

  deleteProviderAuthentication(providerInstanceId: string): void {
    delete this.data.providerAuthentications[providerInstanceId];
    this.persist([this.#record("providerAuthentications", providerInstanceId)]);
  }

  openLocalServerState(credentialId: string | undefined, options: { create: true }): string;
  openLocalServerState(credentialId: string | undefined, options: { create: boolean }): string | undefined;
  openLocalServerState(credentialId: string | undefined, { create }: { create: boolean }): string | undefined {
    const current = this.data.localServerState[LOCAL_SERVER_STATE_KEY];
    if (!current && !create) return undefined;
    if (current && current.credential_id === credentialId) return current.state_id;
    const state: LocalServerState = {state_id: randomUUID(), last_sequence: 0, ...(credentialId === undefined ? {} : {credential_id: credentialId})};
    this.#replace([["localServerState", LOCAL_SERVER_STATE_KEY, state],
      ...(["localCalls", "localSubscriptions", "localEvents"] as const).flatMap(section => Object.keys(this.data[section]).map((key): Replacement => [section, key, undefined]))]);
    return state.state_id;
  }

  /** Replaces or, with undefined, removes records in one durable write. Nothing has changed when it throws. */
  #replace(replacements: Replacement[]): void {
    const put = (changes: Replacement[]) => {
      for (const [section, key, value] of changes) {
        const records: Record<string, unknown> = this.data[section];
        if (section === "localEvents") this.#localEventBytes += jsonBytes(value) - jsonBytes(records[key]);
        if (value === undefined) delete records[key]; else records[key] = value;
      }
    };
    const previous = replacements.map(([section, key]) => [section, key, this.data[section][key]] as Replacement);
    put(replacements);
    try {this.persist(replacements.map(([section, key]) => this.#record(section, key)));} catch (error) {put(previous); throw error;}
  }

  localSubscription(subscriptionId: string): PersistedLocalSubscription | undefined {return this.data.localSubscriptions[subscriptionId];}

  localSubscriptions(): PersistedLocalSubscription[] {return Object.values(this.data.localSubscriptions);}

  setLocalSubscriptions(subscriptions: LocalSubscription[]): void {
    const kept = new Set(subscriptions.map(subscription => subscription.subscription_id));
    const removed = Object.keys(this.data.localSubscriptions).filter(id => !kept.has(id));
    const added = subscriptions.filter(subscription => !this.data.localSubscriptions[subscription.subscription_id]);
    if (!removed.length && !added.length) return;
    this.#replace([
      ...removed.map((id): Replacement => ["localSubscriptions", id, undefined]),
      ...Object.entries(this.data.localEvents).filter(([, item]) => !kept.has(item.subscription_id)).map(([key]): Replacement => ["localEvents", key, undefined]),
      ...added.map((subscription): Replacement => ["localSubscriptions", subscription.subscription_id, {subscription, recorded: []}]),
    ]);
  }

  recordLocalEvent(subscriptionId: string, record: LocalEventRecord, cursor: string | null | undefined): void {
    const saved = this.data.localSubscriptions[subscriptionId], state = this.data.localServerState[LOCAL_SERVER_STATE_KEY];
    if (!saved || !state) throw new Error("This event belongs to no saved subscription.");
    // `cursor` covers the events before this one. A type that cannot resume never repeats one.
    const recorded = cursor === saved.cursor ? saved.recorded : [];
    if (record.event_id !== undefined && recorded.includes(record.event_id)) return;
    const next = record.event_id === undefined || cursor === null ? recorded : [...recorded, record.event_id].slice(-MAX_RECORDED_IDS);
    const sequence = state.last_sequence + 1;
    this.#replace([
      ["localServerState", LOCAL_SERVER_STATE_KEY, {...state, last_sequence: sequence}],
      ["localSubscriptions", subscriptionId, {subscription: saved.subscription, ...(cursor === undefined ? {} : {cursor}), recorded: next}],
      ["localEvents", String(sequence), record.kind === "event" ? {...record, sequence, subscription_id: subscriptionId}
        : {kind: "gap", sequence, subscription_id: subscriptionId, reason: record.reason}],
    ]);
  }

  saveLocalCursor(subscriptionId: string, cursor: string | null): void {
    const saved = this.data.localSubscriptions[subscriptionId];
    if (!saved) throw new Error("This cursor belongs to no saved subscription.");
    if (saved.cursor !== cursor) this.#replace([["localSubscriptions", subscriptionId, {subscription: saved.subscription, cursor, recorded: []}]]);
  }

  localEvents(): LocalEventItem[] {return Object.values(this.data.localEvents);}

  get localEventBytes(): number {return this.#localEventBytes;}

  commitLocalEvents(throughSequence: number): void {
    const confirmed = Object.keys(this.data.localEvents).filter(key => Number(key) <= throughSequence);
    if (confirmed.length) this.#replace(confirmed.map((key): Replacement => ["localEvents", key, undefined]));
  }

  getLocalCall(callId: string): PersistedLocalCall | undefined {
    this.#pruneExpiredReceipts();
    return this.data.localCalls[callId];
  }

  saveLocalCall(callId: string, {payloadHash, outcome}: Pick<PersistedLocalCall, "payloadHash" | "outcome">): void {
    this.#pruneExpiredReceipts();
    const resultBytes = outcome.outcome === "completed" && outcome.result ? Buffer.byteLength(JSON.stringify(outcome.result)) : 0;
    const previous = new Map<string, PersistedLocalCall | undefined>([[callId, this.data.localCalls[callId]]]);
    this.data.localCalls[callId] = {...(payloadHash === undefined ? {} : {payloadHash}), settledAt: this.#now().toISOString(), outcome, resultBytes};
    let total = Object.values(this.data.localCalls).reduce((sum, call) => sum + call.resultBytes, 0);
    if (total > MAX_LOCAL_RESULT_BYTES) {
      const oldest = Object.entries(this.data.localCalls).filter(([id, call]) => id !== callId && call.resultBytes)
        .sort(([, a], [, b]) => a.settledAt < b.settledAt ? -1 : 1);
      for (const [id, call] of oldest) {
        if (total <= MAX_LOCAL_RESULT_BYTES) break;
        if (call.outcome.outcome !== "completed") continue;
        previous.set(id, call);
        this.data.localCalls[id] = {...call, outcome: {...call.outcome, result: null}, resultBytes: 0};
        total -= call.resultBytes;
      }
    }
    try {this.persist([...previous.keys()].map(id => this.#record("localCalls", id)));} catch (error) {
      for (const [id, call] of previous) if (call) this.data.localCalls[id] = call; else delete this.data.localCalls[id];
      throw error;
    }
  }

  /** Expiry follows from each stored `settledAt`, so it is repeated on load instead of being stored. */
  #pruneExpiredReceipts(): void {
    const cutoff: number = this.#now().getTime() - this.#receiptRetentionMs;
    for (const receipts of [this.data.commandReceipts, this.data.localActionReceipts, this.data.providerSetupReceipts, this.data.localCalls])
      for (const [id, receipt] of Object.entries(receipts))
        if (new Date(receipt.settledAt).getTime() < cutoff) delete receipts[id];
  }
}

export class MemoryRunnerStateStore extends BaseRunnerStateStore {
  constructor(options: RunnerStateStoreOptions = {}) {
    super(emptyRunnerState(), options);
  }

  persist(): void {}
}

export class JsonRunnerStateStore extends BaseRunnerStateStore {
  readonly #file: JournaledStateFile;
  readonly contentDirectory: string;

  constructor(path: string, options: RunnerStateStoreOptions = {}) {
    const file = new JournaledStateFile(path);
    const stored = file.read();
    super(stored === undefined ? emptyRunnerState() : runnerStateDataSchema.parse(stored) as RunnerStateData, options);
    this.#file = file;
    this.contentDirectory = `${path}.content`;
  }

  persist(changes: StateChange[]): void {
    this.#file.write(this.data, changes);
  }

  /** Leaves one plain state file behind for whichever runner version starts next. */
  close(): void {
    this.#file.close(this.data);
  }
}

export function defaultRunnerStatePath(runnerId: string): string {
  const safeRunnerId: string = runnerId.replace(/[^A-Za-z0-9_-]/g, "-");
  return join(homedir(), ".hcp-runner", "state", `${safeRunnerId}.json`);
}

function emptyRunnerState(): RunnerStateData {
  return {
    version: 1,
    events: {},
    commandReceipts: {},
    localActionReceipts: {},
    providerSetupReceipts: {},
    mcpReviews: {},
    nativeConversations: {},
    nativeWork: {},
    providerAuthentications: {},
    localCalls: {},
    localServerState: {},
    localSubscriptions: {},
    localEvents: {},
    exitedSessions: {},
  };
}
