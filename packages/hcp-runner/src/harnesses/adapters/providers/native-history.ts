import type {HarnessNativeHistorySeed} from "@harness-control/protocol";
import {HarnessAdapterError} from "../types.js";
import {portableHistoryItem} from "../../portable-history.js";

/**
 * Why a native conversation can no longer be continued:
 * - `encrypted_content_rejected`: Codex resumed the thread, but the provider rejects
 *   its stored encrypted reasoning, so every further turn on it fails the same way.
 * - `session_missing`: Claude Code has no stored session for the bound native id.
 */
export type NativeHistoryUnusableReason = "encrypted_content_rejected" | "session_missing";

/**
 * The bound native history cannot carry another turn. Retrying on the same native
 * conversation cannot succeed. When the turn owns a retained continuation, HCP replaces
 * the native conversation itself (see `NativeTurns`): durable intent, a fresh seeded
 * conversation, a proven rebind and a `native.conversation.replaced` event. Without that
 * owner, or once the turn's one replacement is spent, this error reaches the control plane.
 */
export class NativeHistoryUnusableError extends HarnessAdapterError {
  constructor(readonly reason: NativeHistoryUnusableReason, readonly nativeReference: string) {
    super("native_history_unusable", reason === "encrypted_content_rejected"
      ? "Codex could not verify this conversation's encrypted history; continue in a fresh native conversation seeded from the visible transcript."
      : "Claude Code has no stored session for this conversation; continue in a fresh native conversation seeded from the visible transcript.");
  }
  get details(): {reason: NativeHistoryUnusableReason; native_reference: string; recovery: "fresh_native_conversation"} {
    return {reason: this.reason, native_reference: this.nativeReference, recovery: "fresh_native_conversation"};
  }
}

/** Codex reports a rejected encrypted history with this provider code in its turn error. */
export function codexRejectedHistory(error: unknown): boolean {
  return error != null && JSON.stringify(error).includes("invalid_encrypted_content");
}

// Claude Code's answer to a resume whose session store is gone.
const CLAUDE_CONVERSATION_NOT_FOUND = "No conversation found with session ID:";
/** True for a Claude result that reports the resumed session does not exist. */
export function claudeSessionMissing(message: unknown): boolean {
  if (typeof message !== "object" || message === null) return false;
  const {type, subtype, errors} = message as {type?: unknown; subtype?: unknown; errors?: unknown};
  return type === "result" && subtype !== "success" && Array.isArray(errors)
    && errors.some(error => typeof error === "string" && error.startsWith(CLAUDE_CONVERSATION_NOT_FOUND));
}

/** A fresh native conversation an adapter opened and seeded, not yet bound to anything. */
export type OpenedNativeConversation = {
  native_reference: string;
  /** The native conversation does not exist until its first prompt (Claude reserves a new session id). */
  native_fresh?: true;
  seed: HarnessNativeHistorySeed;
  /** The retried prompt when the seed travels with it instead of being injected natively. */
  prompt?: string;
};
export type OpenNativeConversation = () => Promise<OpenedNativeConversation>;
/**
 * Runner-owned: records durable intent, calls `open`, then rebinds the continuation and
 * publishes the replacement atomically. `spent` means this turn already replaced the
 * history for the same cause, so the original failure stands.
 */
export type ReplaceNativeHistory = (failure: NativeHistoryUnusableError, open: OpenNativeConversation) =>
  Promise<{outcome: "replaced"; opened: OpenedNativeConversation} | {outcome: "spent"}>;

export const EMPTY_HISTORY_SEED: HarnessNativeHistorySeed = {fidelity: "empty", source: "none", message_count: 0, omitted_item_count: 0};
export type HistorySeedMessage = {role: "user" | "assistant"; content: string};
// Bounds what a replacement replays; older messages beyond it are counted as omitted.
const HISTORY_SEED_MAX_BYTES = 256 * 1024;

/**
 * Converts readable native turns into replayable messages through the canonical portable
 * translation. Only user and assistant text carries over; reasoning, tool records and
 * attachments are counted as omitted. Failed turns are not replayed: they produced no answer,
 * and the failing turn is retried on the replacement anyway.
 */
export function historySeed(turns: readonly {id: string; status?: string; items: Record<string, unknown>[]}[], namespace: "codex" | "claude"):
  {messages: HistorySeedMessage[]; seed: HarnessNativeHistorySeed} {
  const replayable: HistorySeedMessage[] = [];
  let omitted = 0;
  for (const turn of turns) {
    if (turn.status === "failed") continue;
    for (const [index, item] of turn.items.entries()) for (const row of portableHistoryItem(item, namespace, `${turn.id}:${index}`)) {
      const text = row.type === "message" && (row.role === "user" || row.role === "assistant") && row.body.storage === "inline"
        && typeof row.body.value === "string" && row.body.value.length ? row.body.value : undefined;
      if (text !== undefined && row.type === "message") replayable.push({role: row.role as "user" | "assistant", content: text});
      else omitted++;
    }
  }
  let bytes = 0, start = replayable.length;
  while (start > 0 && bytes + Buffer.byteLength(replayable[start - 1]!.content) <= HISTORY_SEED_MAX_BYTES)
    bytes += Buffer.byteLength(replayable[--start]!.content);
  const messages = replayable.slice(start);
  omitted += start;
  return {messages, seed: {fidelity: !messages.length ? "empty" : omitted ? "partial" : "full", source: "native_history",
    message_count: messages.length, omitted_item_count: omitted}};
}
