import { z } from "zod";

export const NATIVE_REVIEW_MAX_ACTION_BYTES = 48 * 1024;
/** Credential-free presentation; the executable request remains owned by its native adapter. */
export const nativeReviewActionSchema = z.object({
  kind: z.literal("native_operation"), operation: z.enum(["command", "file_read", "file_change", "permissions", "other"]),
  details: z.record(z.string(), z.json()),
}).strict();
export type NativeReviewAction = z.infer<typeof nativeReviewActionSchema>;
export function nativeReviewActionBytes(json: string): Uint8Array {
  const bytes = new TextEncoder().encode(json);
  if (!bytes.length || bytes.length > NATIVE_REVIEW_MAX_ACTION_BYTES) throw new Error("Native review action exceeds its UTF-8 limit.");
  nativeReviewActionSchema.parse(JSON.parse(json));
  return bytes;
}
export async function hashNativeReviewAction(json: string): Promise<string> {
  const bytes = nativeReviewActionBytes(json);
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", Uint8Array.from(bytes)))].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Native approval decisions. `accept_always` and `decline_always` apply a rule the native agent
 * proposed and keeps beyond this session (for example a Codex exec-policy amendment, a Claude
 * settings rule or an ACP always option); `cancel` declines and interrupts the native turn.
 */
export const HARNESS_APPROVAL_DECISIONS = ["accept", "accept_for_session", "accept_always", "decline", "decline_always", "cancel"] as const;
export const harnessApprovalDecisionSchema = z.enum(HARNESS_APPROVAL_DECISIONS);
export type HarnessApprovalDecision = z.infer<typeof harnessApprovalDecisionSchema>;
export const HARNESS_REJECTION_DECISIONS: readonly HarnessApprovalDecision[] = ["decline", "decline_always", "cancel"];
/** Provider wording for an offered decision, such as the exact rule an always decision saves. */
export const harnessApprovalDecisionLabelsSchema = z.partialRecord(harnessApprovalDecisionSchema, z.string().min(1).max(512));
export type HarnessApprovalDecisionLabels = z.infer<typeof harnessApprovalDecisionLabelsSchema>;
