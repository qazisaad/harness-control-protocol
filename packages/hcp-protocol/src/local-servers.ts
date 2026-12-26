import { z } from "zod";

/** Listed in `host.hello.capabilities` by a runner that keeps local MCP servers running for the application. */
export const HCP_LOCAL_SERVERS_CAPABILITY = "local_servers_v1" as const;

/** A receipt answers a repeated `call_id` for at least this long. Never resend a call after that. */
export const HCP_LOCAL_CALL_RECEIPT_MS = 24 * 60 * 60 * 1000;
export const HCP_LOCAL_CALL_MAX_TIMEOUT_MS = 60 * 60 * 1000;

const identifierSchema = z.string().min(1).max(512);
const jsonObjectSchema = z.record(z.string(), z.unknown());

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
  revision: z.string().regex(/^[a-f0-9]{64}$/),
}).strict();
export type LocalTool = z.infer<typeof localToolSchema>;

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
}).strict();
export type LocalServer = z.infer<typeof localServerSchema>;

export const hcpLocalServersUpdatedPayloadSchema = z.object({
  /** Identifies the runner's saved receipts. A new value means that earlier receipts are gone. */
  state_id: identifierSchema,
  servers: z.array(localServerSchema),
}).strict();
export type HcpLocalServersUpdatedPayload = z.infer<typeof hcpLocalServersUpdatedPayloadSchema>;

export const hcpLocalToolCallPayloadSchema = z.object({
  call_id: identifierSchema,
  server_id: identifierSchema,
  tool: identifierSchema,
  tool_revision: z.string().regex(/^[a-f0-9]{64}$/),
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
