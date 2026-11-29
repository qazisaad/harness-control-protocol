import {HarnessAdapterError, type HarnessAdapterEvent} from "../types.js";

/**
 * A native turn that went silent, or never left provider retry, ends with this
 * typed failure. Its outcome is unknown, so the turn is stopped and not retried.
 */
export class NativeTurnStalledError extends HarnessAdapterError {
  constructor(readonly reason: "silence" | "retry_budget", readonly limitMs: number) {
    super(reason === "silence" ? "native_turn_unresponsive" : "native_retry_exhausted", reason === "silence"
      ? `The native agent sent nothing for ${minutes(limitMs)} while no tool, command or user decision was pending.`
      : `The native agent kept retrying its provider request for ${minutes(limitMs)} without producing output.`);
  }
}
function minutes(milliseconds: number): string {
  return milliseconds >= 60_000 ? `${Math.round(milliseconds / 60_000)} min` : `${Math.round(milliseconds / 1000)} s`;
}

export type NativeTurnLimits = {
  /** Longest gap between native frames while nothing legitimately silent is pending. */
  silenceMs: number;
  /** Longest a provider may keep retrying, measured from its first retry notice, before producing output. */
  retryBudgetMs: number;
};
// A healthy streamed turn produces frames within seconds. Ten minutes leaves room
// for long hidden reasoning while bounding a request a gateway holds open forever.
export const NATIVE_TURN_LIMITS: NativeTurnLimits = {silenceMs: 10 * 60_000, retryBudgetMs: 10 * 60_000};

const USER_REQUESTED = new Set(["approval.requested", "user_input.requested", "input.requested"]);
const USER_SETTLED = new Set(["approval.resolved", "user_input.resolved", "input.resolved", "native.request.lost"]);
const MODEL_OUTPUT = new Set(["content.delta", "reasoning.delta", "item.started", "item.updated", "item.completed",
  "turn.proposed.delta", "turn.proposed.completed", "turn.plan.updated"]);

/**
 * The single liveness and prompt-delivery owner for one native root turn.
 *
 * Activity is any native frame for the turn. Silence is legitimate, and the
 * silence clock is suspended, only while a hold is open: a running tool or
 * command the adapter started, or a user decision still pending. A provider
 * retry is activity, but it opens a fixed retry budget that only model output
 * closes, so repeated retry notices cannot extend it.
 */
export class NativeTurnMonitor {
  readonly #holds = new Set<string>();
  #silence: NodeJS.Timeout | undefined;
  #retry: NodeJS.Timeout | undefined;
  #closed = false;
  #prompt: "untracked" | "pending" | "recorded" = "untracked";

  constructor(readonly limits: NativeTurnLimits, readonly expire: (failure: NativeTurnStalledError) => void) {
    for (const value of [limits.silenceMs, limits.retryBudgetMs])
      if (!Number.isFinite(value) || value < 1) throw new RangeError("Native turn limits must be positive.");
    this.#arm();
  }

  /** Classifies an HCP event the turn published; adapters report only what HCP events cannot show. */
  observe(event: HarnessAdapterEvent): void {
    const requestId = typeof event.data.request_id === "string" ? event.data.request_id : undefined;
    if (requestId && USER_REQUESTED.has(event.event_type)) this.hold(`request:${requestId}`);
    else if (requestId && USER_SETTLED.has(event.event_type)) this.release(`request:${requestId}`);
    if (MODEL_OUTPUT.has(event.event_type)) this.progress();
    else this.activity();
  }
  /** A native frame arrived for this turn or the work it waits on. */
  activity(): void {this.#arm();}
  /** The model produced output; any provider retry has recovered. */
  progress(): void {
    clearTimeout(this.#retry); this.#retry = undefined;
    this.#arm();
  }
  /**
   * The provider reported a retry; the first notice starts the retry budget. While a
   * hold is open the root is not waiting on its own model request (Claude retry frames
   * are session-scoped and may belong to background work), so the notice is activity only.
   */
  retrying(): void {
    if (!this.#closed && !this.#retry && !this.#holds.size) {
      this.#retry = setTimeout(() => this.#fail(new NativeTurnStalledError("retry_budget", this.limits.retryBudgetMs)), this.limits.retryBudgetMs);
    }
    this.#arm();
  }
  /** Opens a legitimately silent operation, such as a running tool. */
  hold(key: string): void {this.#holds.add(key); this.#arm();}
  release(key: string): void {this.#holds.delete(key); this.#arm();}

  /** The turn carries a user prompt that the native agent has not yet recorded. */
  trackPrompt(): void {if (this.#prompt === "untracked") this.#prompt = "pending";}
  /** The native agent recorded the prompt in its conversation. */
  promptRecorded(): void {this.#prompt = "recorded";}
  /** The turn ended before the native agent recorded its prompt, so the control plane can resend it. */
  get promptDropped(): boolean {return this.#prompt === "pending";}

  close(): void {
    this.#closed = true;
    clearTimeout(this.#silence); clearTimeout(this.#retry);
    this.#silence = this.#retry = undefined;
  }

  #arm(): void {
    clearTimeout(this.#silence); this.#silence = undefined;
    if (this.#closed || this.#holds.size) return;
    this.#silence = setTimeout(() => this.#fail(new NativeTurnStalledError("silence", this.limits.silenceMs)), this.limits.silenceMs);
  }
  #fail(failure: NativeTurnStalledError): void {
    if (this.#closed) return;
    this.close();
    this.expire(failure);
  }
}
