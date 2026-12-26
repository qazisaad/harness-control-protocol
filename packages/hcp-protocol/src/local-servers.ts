import { z } from "zod";

/** Listed in `host.hello.capabilities` by a runner that keeps local MCP servers running for the application. */
export const HCP_LOCAL_SERVERS_CAPABILITY = "local_servers_v1" as const;
/** Listed by a runner that also delivers events of those servers. */
export const HCP_LOCAL_SERVER_EVENTS_CAPABILITY = "local_server_events_v1" as const;

/** A receipt answers a repeated `call_id` for at least this long. Never resend a call after that. */
export const HCP_LOCAL_CALL_RECEIPT_MS = 24 * 60 * 60 * 1000;
export const HCP_LOCAL_CALL_MAX_TIMEOUT_MS = 60 * 60 * 1000;
export const HCP_LOCAL_SUBSCRIPTIONS_MAX = 200;
export const HCP_LOCAL_EVENTS_MAX_ITEMS = 50;

const identifierSchema = z.string().min(1).max(512);
const jsonObjectSchema = z.record(z.string(), z.unknown());
const revisionSchema = z.string().regex(/^[a-f0-9]{64}$/);

export const localAccountSchema = z.object({
  /** Opaque. The same account keeps its ID, and an ID is never reused for another account. */
  id: identifierSchema,
  label: z.string().min(1).max(512),
}).strict();
export type LocalAccount = z.infer<typeof localAccountSchema>;

export const localToolSchema = z.object({
  name: identifierSchema,
  description: z.string(),
  input_schema: jsonObjectSchema,
  output_schema: jsonObjectSchema.optional(),
  /** SHA-256 of the canonical `[name, description, input_schema]`. A call names the revision it was made for. */
  revision: revisionSchema,
}).strict();
export type LocalTool = z.infer<typeof localToolSchema>;

export const localEventTypeSchema = z.object({
  name: identifierSchema,
  description: z.string(),
  /** What a subscription may pass as `arguments`, such as a chat filter. */
  input_schema: jsonObjectSchema,
  /** Describes the `data` of each event. */
  payload_schema: jsonObjectSchema,
  /** SHA-256 of the canonical `[name, input_schema, payload_schema]`. A subscription names the revision it was made for. */
  revision: revisionSchema,
}).strict();
export type LocalEventType = z.infer<typeof localEventTypeSchema>;

export const localRejectedSubscriptionSchema = z.object({
  subscription_id: identifierSchema,
  /** Why it is not active, from the runner or the server. Safe to save and show. */
  message: z.string().min(1).max(1000),
}).strict();
export type LocalRejectedSubscription = z.infer<typeof localRejectedSubscriptionSchema>;

export const localServerSchema = z.object({
  id: identifierSchema,
  label: z.string().min(1).max(512),
  state: z.enum(["starting", "ready", "needs_setup", "failed"]),
  /** Why, and what the computer's owner can do. Safe to save and show. */
  message: z.string().min(1).max(1000).optional(),
  /** Absent: the server does not report an account now. */
  account: localAccountSchema.optional(),
  /** The last known tools, also while the server is not ready. */
  tools: z.array(localToolSchema),
  /** The events the owner allows, last known. Present only for an application that opted in to events. */
  events: z.array(localEventTypeSchema).optional(),
  /** Every other subscription to this server is active while the server is ready. Present together with `events`. */
  rejected_subscriptions: z.array(localRejectedSubscriptionSchema).optional(),
}).strict();
export type LocalServer = z.infer<typeof localServerSchema>;

export const hcpLocalServersUpdatedPayloadSchema = z.object({
  /** Identifies the runner's saved receipts, subscriptions and events. A new value means that the earlier ones are gone. */
  state_id: identifierSchema,
  servers: z.array(localServerSchema),
}).strict();
export type HcpLocalServersUpdatedPayload = z.infer<typeof hcpLocalServersUpdatedPayloadSchema>;

export const hcpLocalToolCallPayloadSchema = z.object({
  call_id: identifierSchema,
  server_id: identifierSchema,
  tool: identifierSchema,
  tool_revision: revisionSchema,
  /** Account lock. Leave it out only for a server that reports no account. */
  account_id: identifierSchema.optional(),
  arguments: jsonObjectSchema,
  /** The runner does not start the call later than this. */
  not_after: z.string().datetime({ offset: true }),
  timeout_ms: z.number().int().min(1).max(HCP_LOCAL_CALL_MAX_TIMEOUT_MS),
}).strict();
export type HcpLocalToolCallPayload = z.infer<typeof hcpLocalToolCallPayloadSchema>;

export const localToolCallOutcomeSchema = z.discriminatedUnion("outcome", [
  z.object({
    outcome: z.literal("completed"),
    /** The tool answered, and its answer is an error. */
    is_error: z.boolean(),
    /** The MCP tool result. Null: the call is done, but its result was too large or is no longer saved. */
    result: jsonObjectSchema.nullable(),
  }).strict(),
  z.object({
    /** Proven: the server never received the call. */
    outcome: z.literal("not_sent"),
    reason_code: z.enum(["tool_changed", "account_changed", "not_allowed", "not_ready", "too_late", "cancelled", "invalid_arguments"]),
  }).strict(),
  z.object({
    /** The call may have taken effect. Final: never send it again. */
    outcome: z.literal("unknown"),
    message: z.string().min(1).max(1000),
  }).strict(),
]);
export type LocalToolCallOutcome = z.infer<typeof localToolCallOutcomeSchema>;

export const hcpLocalToolCallResultPayloadSchema = z.object({
  call_id: identifierSchema,
  outcome: localToolCallOutcomeSchema,
}).strict();
export type HcpLocalToolCallResultPayload = z.infer<typeof hcpLocalToolCallResultPayloadSchema>;

export const hcpLocalToolCallCancelPayloadSchema = z.object({ call_id: identifierSchema }).strict();
export type HcpLocalToolCallCancelPayload = z.infer<typeof hcpLocalToolCallCancelPayloadSchema>;

export const localSubscriptionSchema = z.object({
  /** Never changes meaning: another event, argument or account needs a new ID. */
  subscription_id: identifierSchema,
  server_id: identifierSchema,
  event: identifierSchema,
  event_revision: revisionSchema,
  /** Account lock. Leave it out only for a server that reports no account. */
  account_id: identifierSchema.optional(),
  arguments: jsonObjectSchema,
}).strict();
export type LocalSubscription = z.infer<typeof localSubscriptionSchema>;

/** The full set of wanted events. The latest set replaces the one before. */
export const hcpLocalSubscriptionsPayloadSchema = z.object({
  items: z.array(localSubscriptionSchema).max(HCP_LOCAL_SUBSCRIPTIONS_MAX)
    .refine(items => new Set(items.map(item => item.subscription_id)).size === items.length, "Subscription IDs must be unique."),
}).strict();
export type HcpLocalSubscriptionsPayload = z.infer<typeof hcpLocalSubscriptionsPayloadSchema>;

const sequenceSchema = z.number().int().positive();
export const localEventItemSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("event"),
    /** Order of recording on the runner. It increases, and may skip numbers. */
    sequence: sequenceSchema,
    subscription_id: identifierSchema,
    /** Unique within the subscription. An event can arrive again after a lost connection. */
    event_id: identifierSchema,
    occurred_at: z.string().datetime({ offset: true }),
    data: jsonObjectSchema,
  }).strict(),
  z.object({
    /** Events of this subscription may have been lost here. */
    kind: z.literal("gap"),
    sequence: sequenceSchema,
    subscription_id: identifierSchema,
    reason: z.enum(["outbox_full", "event_too_large", "source_gap"]),
  }).strict(),
]);
export type LocalEventItem = z.infer<typeof localEventItemSchema>;

export const hcpLocalEventsPayloadSchema = z.object({
  items: z.array(localEventItemSchema).min(1).max(HCP_LOCAL_EVENTS_MAX_ITEMS),
}).strict();
export type HcpLocalEventsPayload = z.infer<typeof hcpLocalEventsPayloadSchema>;

export const hcpLocalEventsCommittedPayloadSchema = z.object({
  /** The application has stored every item up to and including this one. */
  through_sequence: sequenceSchema,
}).strict();
export type HcpLocalEventsCommittedPayload = z.infer<typeof hcpLocalEventsCommittedPayloadSchema>;
