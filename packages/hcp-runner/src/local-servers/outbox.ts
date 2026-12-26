import {HCP_LOCAL_EVENTS_MAX_ITEMS, type LocalEventItem} from "@harness-control/protocol";
import type {LocalEventRecord, RunnerStateStore} from "../state/index.js";

/** Small, because folding the journal rewrites the whole state file. */
const MAX_OUTBOX_BYTES = 16 * 1024 * 1024;
const MAX_MESSAGE_BYTES = 512 * 1024;

/** Events that are saved here and not confirmed by the app yet, for all servers together. */
export class LocalEventOutbox {
  readonly #store: RunnerStateStore;
  readonly #waiting = new Set<() => void>();
  readonly #listeners = new Set<() => void>();

  constructor(store: RunnerStateStore) {this.#store = store;}

  /** Called after each new item. */
  subscribe(listener: () => void): () => void {
    this.#listeners.add(listener);
    return () => {this.#listeners.delete(listener);};
  }

  /** Whether this many more bytes fit. */
  fits(bytes: number): boolean {return this.#store.localEventBytes + bytes <= MAX_OUTBOX_BYTES;}

  /** Resolves when something left the outbox, or when `stop` aborts. */
  async released(stop: AbortSignal): Promise<void> {
    if (stop.aborted) return;
    await new Promise<void>(resolve => {
      const done = () => {this.#waiting.delete(done); stop.removeEventListener("abort", done); resolve();};
      this.#waiting.add(done);
      stop.addEventListener("abort", done);
    });
  }

  /** A gap is always recorded, also when the outbox is full. */
  record(subscriptionId: string, record: LocalEventRecord, cursor: string | null | undefined): void {
    this.#store.recordLocalEvent(subscriptionId, record, cursor);
    for (const listener of this.#listeners) listener();
  }

  /** The oldest items that fit in one message. */
  next(): LocalEventItem[] {
    const items: LocalEventItem[] = [];
    let bytes = Buffer.byteLength(JSON.stringify({items}));
    for (const item of this.#store.localEvents()) {
      bytes += Buffer.byteLength(JSON.stringify(item)) + 1;
      if (items.length === HCP_LOCAL_EVENTS_MAX_ITEMS || (items.length && bytes > MAX_MESSAGE_BYTES)) break;
      items.push(item);
    }
    return items;
  }

  commit(throughSequence: number): void {
    this.#store.commitLocalEvents(throughSequence);
    this.release();
  }

  /** Items were removed, so readers that wait look again. */
  release(): void {for (const done of [...this.#waiting]) done();}
}
