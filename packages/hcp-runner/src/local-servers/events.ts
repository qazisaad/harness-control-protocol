import {setTimeout as delay} from "node:timers/promises";
import {SdkError, SdkErrorCode} from "@modelcontextprotocol/client";
import type {EventOccurrence, EventsClientExtension} from "@modelcontextprotocol/client/ext/events";
import {localEventTypeSchema, type LocalEventType, type LocalRejectedSubscription, type LocalServer, type LocalSubscription} from "@harness-control/protocol";
import type {LocalEventRecord, PersistedLocalSubscription, RunnerStateStore} from "../state/index.js";
import {canonicalHash} from "./canonical.js";
import type {LocalEventOutbox} from "./outbox.js";
import type {LocalServerSession} from "./session.js";
import type {LocalServerSupervisor, LocalServerTiming} from "./supervisor.js";

/** The only module that knows the MCP library's experimental events API. */

const MAX_EVENT_BYTES = 256 * 1024;
const MAX_ARGUMENTS_BYTES = 256 * 1024;

/** The event types the owner allows. A server without events, or on an older MCP version, has none. */
export async function listEventTypes(events: EventsClientExtension, allowed: ReadonlySet<string>): Promise<LocalEventType[]> {
  if (!allowed.size || !events.supported) return [];
  const listed = await events.list();
  return listed.events.filter(type => allowed.has(type.name)).map(type => {
    const parsed = localEventTypeSchema.safeParse({name: type.name, description: type.description ?? "", input_schema: type.inputSchema,
      payload_schema: type.payloadSchema, revision: canonicalHash([type.name, type.inputSchema, type.payloadSchema])});
    if (!parsed.success) throw new Error("The server lists an event whose name is empty or too long.", {cause: parsed.error});
    return parsed.data;
  });
}

type Reading = {session: LocalServerSession; stop: AbortController; refusal?: string | undefined};

export type LocalEventReaderOptions = {
  server: LocalServerSupervisor;
  store: RunnerStateStore;
  outbox: LocalEventOutbox;
  timing: LocalServerTiming & {
    /** Longest time a cursor that moved without an event stays unsaved. */
    cursorSaveMs: number;
  };
  /** The rejected subscriptions changed. */
  onChange: () => void;
};

/** Reads the subscribed events of one server into the outbox, while the server is ready. */
export class LocalEventReader {
  readonly #options: LocalEventReaderOptions;
  readonly #readings = new Map<string, Reading>();

  constructor(options: LocalEventReaderOptions) {this.#options = options;}

  /** Starts and stops reading to match the saved subscriptions and what the server reports now. */
  sync(): void {
    const session = this.#options.server.ready;
    const wanted = new Map(this.#wanted().filter(({subscription}) => !this.#refusal(subscription))
      .map(({subscription}) => [subscription.subscription_id, subscription]));
    for (const [id, reading] of [...this.#readings]) if (reading.session !== session || !wanted.has(id)) {
      this.#readings.delete(id);
      reading.stop.abort();
    }
    if (session) for (const [id, subscription] of wanted) if (!this.#readings.has(id)) {
      const reading: Reading = {session, stop: new AbortController()};
      this.#readings.set(id, reading);
      void this.#keepReading(subscription, reading);
    }
  }

  /** Subscriptions that are not active although the server is ready. */
  get rejected(): LocalRejectedSubscription[] {
    if (!this.#options.server.ready) return [];
    return this.#wanted().flatMap(({subscription}) => {
      const message = this.#refusal(subscription) ?? this.#readings.get(subscription.subscription_id)?.refusal;
      return message === undefined ? [] : [{subscription_id: subscription.subscription_id, message}];
    });
  }

  close(): void {
    for (const reading of this.#readings.values()) reading.stop.abort();
    this.#readings.clear();
  }

  #wanted(): PersistedLocalSubscription[] {
    const {server, store} = this.#options;
    return store.localSubscriptions().filter(({subscription}) => subscription.server_id === server.report.id);
  }

  #refusal(subscription: LocalSubscription): string | undefined {
    const {server} = this.#options;
    return refuse(subscription, server.report, server.allowsEvent(subscription.event));
  }

  /** Every way a subscription can fail ends here: it is reported, and tried again. */
  async #keepReading(subscription: LocalSubscription, reading: Reading): Promise<void> {
    const {server, timing, onChange} = this.#options, stop = reading.stop.signal;
    for (let wait = timing.minRestartMs; !stop.aborted; wait = Math.min(wait * 2, timing.maxRestartMs)) {
      const started = Date.now();
      try {await this.#read(subscription, reading);} catch (error) {
        // The end of the server itself is reported as its state.
        if (stop.aborted || (error instanceof SdkError && error.code === SdkErrorCode.ConnectionClosed)) return;
        reading.refusal = server.safe(error instanceof Error ? error.message : String(error));
        onChange();
        // The event may be gone or changed.
        server.refreshEvents();
      }
      if (Date.now() - started >= timing.stableMs) wait = timing.minRestartMs;
      await delay(wait, undefined, {signal: stop}).catch(() => undefined);
    }
  }

  /** Reads until `reading` stops, and throws every other reason to end. */
  async #read(subscription: LocalSubscription, reading: Reading): Promise<void> {
    const {store, outbox, timing, onChange} = this.#options, id = subscription.subscription_id, stop = reading.stop.signal;
    const before = store.localSubscription(id)?.cursor;
    const failed = new AbortController(), end = AbortSignal.any([stop, failed.signal]);
    let paused = false, reportedWhilePaused = false;
    const onGap = (cursor: string | null) => {
      if (end.aborted) return;
      // Without a cursor the library drops events while this reader waits for the app.
      const full = paused && cursor === null;
      if (full && reportedWhilePaused) return;
      reportedWhilePaused = full;
      try {outbox.record(id, {kind: "gap", reason: full ? "outbox_full" : "source_gap"}, store.localSubscription(id)?.cursor);} catch (error) {
        // The library would swallow it. Reading ends here, and starts again from the saved cursor.
        failed.abort(error);
      }
    };
    const source = await reading.session.events.subscribe({name: subscription.event, arguments: subscription.arguments, cursor: before ?? null, onGap});
    // Ends the loop below. A failure to cancel is thrown by the same call at the end.
    const cancel = () => {source.cancel().catch(() => undefined);};
    end.addEventListener("abort", cancel);
    try {
      if (!end.aborted) {
        if (before === null) outbox.record(id, {kind: "gap", reason: "source_gap"}, null);
        store.saveLocalCursor(id, source.cursor);
        if (reading.refusal !== undefined) {
          reading.refusal = undefined;
          onChange();
        }
      }
      const events = source[Symbol.asyncIterator]();
      let next = events.next(), tick = wait(timing.cursorSaveMs, end);
      while (!end.aborted) {
        const step = await Promise.race([next, tick]);
        if (end.aborted) break;
        if (step === "tick") {
          store.saveLocalCursor(id, source.cursor);
          tick = wait(timing.cursorSaveMs, end);
          continue;
        }
        if (step.done) return;
        const record = toRecord(step.value), bytes = Buffer.byteLength(JSON.stringify(record));
        do {
          paused = !outbox.fits(bytes);
          while (!end.aborted && !outbox.fits(bytes)) await outbox.released(end);
          if (!end.aborted) await this.#confirmAccount(reading);
          // Another reader may have taken the room meanwhile.
        } while (!end.aborted && !outbox.fits(bytes));
        paused = reportedWhilePaused = false;
        if (end.aborted) break;
        // The library's cursor covers an event only once the next one is asked for.
        outbox.record(id, record, source.cursor);
        next = events.next();
      }
      if (!stop.aborted) throw failed.signal.reason;
    } finally {
      failed.abort();
      await source.cancel();
    }
  }

  /** Reads the account again. If it is another one, `sync` has stopped this reading when this returns. */
  async #confirmAccount({session, stop}: Reading): Promise<void> {
    if (await this.#options.server.current() !== session && !stop.signal.aborted) throw new Error("The server's sign-in status could not be read.");
  }
}

async function wait(ms: number, stop: AbortSignal): Promise<"tick"> {
  return delay(ms, "tick" as const, {signal: stop}).catch(() => "tick" as const);
}

function refuse(subscription: LocalSubscription, {events = [], account}: LocalServer, allowed: boolean): string | undefined {
  if (!allowed) return "The owner of this computer does not allow this event.";
  const type = events.find(candidate => candidate.name === subscription.event);
  if (!type) return "The server does not offer this event.";
  if (type.revision !== subscription.event_revision) return "This event has changed since the subscription was made.";
  if (account?.id !== subscription.account_id)
    return account ? "Another account is signed in on this computer." : "The server does not report which account is signed in.";
  if (Buffer.byteLength(JSON.stringify(subscription.arguments)) > MAX_ARGUMENTS_BYTES) return "The arguments of this subscription are too large.";
  return undefined;
}

function toRecord({eventId, timestamp, data}: EventOccurrence): LocalEventRecord {
  const event_id = eventId.length >= 1 && eventId.length <= 512 ? eventId : canonicalHash([eventId, timestamp, data]);
  if (Buffer.byteLength(JSON.stringify(data)) > MAX_EVENT_BYTES) return {kind: "gap", reason: "event_too_large", event_id};
  const occurred = new Date(timestamp);
  return {kind: "event", event_id, occurred_at: (Number.isNaN(occurred.getTime()) ? new Date() : occurred).toISOString(), data};
}
