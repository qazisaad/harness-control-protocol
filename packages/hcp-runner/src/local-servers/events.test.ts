import assert from "node:assert/strict";
import {appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {after, describe, test} from "node:test";
import {fileURLToPath} from "node:url";
import {hcpLocalEventsPayloadSchema, hcpLocalServersUpdatedPayloadSchema, type LocalEventItem, type LocalSubscription} from "@harness-control/protocol";
import {LocalServerConfigSchema} from "../config/index.js";
import {JsonRunnerStateStore, MemoryRunnerStateStore, type RunnerStateStore} from "../state/index.js";
import {LocalServers, LocalSubscriptionMismatchError} from "./index.js";

const fixture = fileURLToPath(new URL("../../test-fixtures/local-server.mjs", import.meta.url));
const root = mkdtempSync(join(tmpdir(), "hcp-local-events-"));
after(() => rmSync(root, {recursive: true, force: true}));

type Control = {status?: unknown; refuse?: string; event_field?: string; silent?: boolean};
type Happened = {id: string; text?: string; bytes?: number};
type Setup = {store?: RunnerStateStore; credentialId?: string; directory?: string; allowed_events?: string[]; control?: Control; cursorSaveMs?: number};
const signedIn = (id: string) => ({state: "ready", account: {id, label: id}});

/** One scripted server. The test is the app: it subscribes, takes items and confirms them. */
async function running(setup: Setup, body: (host: ReturnType<typeof create>) => Promise<void>): Promise<void> {
  const host = create(setup);
  host.local.start();
  try {await body(host);} finally {await host.local.close();}
}

function create({store = new MemoryRunnerStateStore(), credentialId = "credential", directory = mkdtempSync(join(root, "run-")),
  allowed_events = ["noted", "polled", "spoken"], control, cursorSaveMs = 50}: Setup) {
  const folder = join(directory, "one");
  mkdirSync(folder, {recursive: true});
  const set = (next: Control) => {
    writeFileSync(join(folder, "control.tmp"), JSON.stringify(next));
    renameSync(join(folder, "control.tmp"), join(folder, "control.json"));
  };
  if (control || !existsSync(join(folder, "control.json"))) set(control ?? {});
  const local = new LocalServers({store, credentialId, directory, runnerVersion: "test", onLog: () => undefined,
    timing: {minRestartMs: 20, maxRestartMs: 200, eventListMs: 100, cursorSaveMs},
    servers: [LocalServerConfigSchema.parse({id: "one", label: "one", command: process.execPath, args: [fixture], allowed_events})]});
  const server = () => hcpLocalServersUpdatedPayloadSchema.parse(local.report({events: true})).servers[0]!;
  const until = async (check: () => boolean, what: string) => {
    for (const deadline = Date.now() + 20_000; Date.now() < deadline; await new Promise(resolve => setTimeout(resolve, 5))) if (check()) return;
    throw new Error(`Did not happen: ${what}. ${JSON.stringify({...server(), tools: undefined, events: undefined})}`);
  };
  const ready = () => until(() => server().state === "ready", "ready");
  const subscription = (subscription_id: string, change: Partial<LocalSubscription> = {}): LocalSubscription => {
    const event = change.event ?? "noted", account = server().account;
    return {subscription_id, server_id: "one", event, event_revision: server().events!.find(type => type.name === event)?.revision ?? "0".repeat(64),
      ...(account ? {account_id: account.id} : {}), arguments: {}, ...change};
  };
  /** Subscribes, and waits until events that happen from now on count. */
  const subscribe = async (...items: LocalSubscription[]) => {
    local.subscribeEvents({items});
    await until(() => items.every(({subscription_id: id}) => store.localSubscription(id)?.cursor !== undefined), "the subscriptions started");
  };
  const happen = (...events: Happened[]) => appendFileSync(join(folder, "events.log"), events.map(event => `${JSON.stringify(event)}\n`).join(""));
  return {local, store, directory, server, set, until, ready, subscription, subscribe, happen, saved: () => store.localEvents().map(short)};
}

const short = (item: LocalEventItem): string => item.kind === "event" ? item.event_id : item.reason;
const ids = (count: number, prefix = "e"): string[] => Array.from({length: count}, (_, index) => `${prefix}${index + 1}`);
const events = (names: string[]): Happened[] => names.map(id => ({id, text: id}));

/** The app's side: takes each message, checks its size, and confirms it. */
function take(local: LocalServers): {items: LocalEventItem[]; messages: number} {
  const taken: LocalEventItem[] = [];
  let messages = 0;
  for (let items = local.nextEvents(); items.length; items = local.nextEvents()) {
    hcpLocalEventsPayloadSchema.parse({items});
    assert.ok(Buffer.byteLength(JSON.stringify({items})) <= 512 * 1024 || items.length === 1);
    taken.push(...items); messages++;
    local.commitEvents(items.at(-1)!.sequence);
  }
  return {items: taken, messages};
}

/** What a killed runner leaves behind: its files as they are now. */
function killedState(path: string): JsonRunnerStateStore {
  const copy = join(mkdtempSync(join(root, "killed-")), "state.json");
  copyFileSync(path, copy);
  if (existsSync(`${path}.journal`)) copyFileSync(`${path}.journal`, `${copy}.journal`);
  return new JsonRunnerStateStore(copy);
}
const statePath = (): string => join(mkdtempSync(join(root, "state-")), "state.json");

describe("events of local servers", {concurrency: 3}, () => {
  test("the owner's list decides what is reported and subscribed, and an app without events sees none of it", () => running({allowed_events: ["noted"]}, async ({local, ready, server, subscription, until}) => {
    await ready();
    assert.deepEqual(server().events!.map(type => type.name), ["noted"]);
    local.subscribeEvents({items: [subscription("no", {event: "polled"})]});
    await until(() => server().rejected_subscriptions!.length === 1, "the subscription was rejected");
    assert.match(server().rejected_subscriptions![0]!.message, /owner of this computer does not allow/);
    assert.deepEqual(Object.keys(local.report().servers[0]!).filter(key => key === "events" || key === "rejected_subscriptions"), []);
  }));

  test("an event is saved before it is offered, filtered by its arguments, and gone after confirmation", async () => {
    const path = statePath();
    await running({store: new JsonRunnerStateStore(path)}, async ({local, store, ready, subscription, subscribe, happen, until}) => {
      await ready();
      await subscribe(subscription("all"), subscription("hello", {arguments: {text: "hello"}}));
      const offered: string[][] = [];
      local.onEvent(() => offered.push(killedState(path).localEvents().map(short)));
      happen({id: "a", text: "hello"}, {id: "b", text: "other"});
      await until(() => store.localEvents().length === 3, "three events were saved");
      assert.deepEqual(offered.map(saved => saved.length), [1, 2, 3]);
      const {items} = take(local);
      assert.deepEqual(items.filter(item => item.subscription_id === "hello").map(short), ["a"]);
      assert.deepEqual(items.filter(item => item.subscription_id === "all"), items.filter(item => item.subscription_id === "all").sort((a, b) => a.sequence - b.sequence));
      assert.ok(items[0]!.kind === "event" && items[0]!.occurred_at === "2026-12-26T10:00:00.000Z");
      assert.deepEqual(killedState(path).localEvents(), []);
    });
  });

  test("a killed runner continues from the saved cursor: nothing is lost, repeated or numbered twice", async () => {
    const path = statePath(), directory = mkdtempSync(join(root, "run-"));
    let killed: JsonRunnerStateStore | undefined, last = 0;
    await running({store: new JsonRunnerStateStore(path), directory}, async ({local, store, ready, subscription, subscribe, happen, until}) => {
      await ready();
      await subscribe(subscription("s"));
      // One page of the server: its cursor covers all twenty or none, and the runner is killed in the middle.
      local.onEvent(() => {if (store.localEvents().length === 7) killed ??= killedState(path);});
      happen(...events(ids(20)));
      await until(() => store.localEvents().length === 20, "the page was read");
    });
    assert.deepEqual(killed!.localEvents().map(short), ids(7));
    last = killed!.localEvents().at(-1)!.sequence;
    // The app confirms what it has; that must not make the runner forget which events it already recorded.
    killed!.commitLocalEvents(last);
    await running({store: killed!, directory}, async ({local, store, happen, until}) => {
      happen({id: "later", text: "later"});
      await until(() => store.localEvents().some(item => short(item) === "later"), "reading continued");
      const {items} = take(local);
      assert.deepEqual(items.map(short), [...ids(20).slice(7), "later"]);
      assert.ok(items.every((item, index) => item.sequence > (items[index - 1]?.sequence ?? last)));
    });
  });

  test("the cursor is saved in the same write as an event, not only by the timer", async () => {
    const path = statePath(), directory = mkdtempSync(join(root, "run-"));
    let killed: JsonRunnerStateStore | undefined;
    await running({store: new JsonRunnerStateStore(path), directory, cursorSaveMs: 60_000}, async ({local, ready, subscription, subscribe, happen, until, saved}) => {
      await ready();
      await subscribe(subscription("s"));
      local.onEvent(() => {if (saved().length === 3) killed ??= killedState(path);});
      for (const [index, id] of ["a", "b", "c"].entries()) {
        happen({id, text: ""});
        await until(() => saved().length === index + 1, id);
      }
    });
    await running({store: killed!, directory}, async ({happen, until, saved}) => {
      happen({id: "d", text: ""});
      await until(() => saved().includes("d"), "reading continued");
      assert.deepEqual(saved(), ["a", "b", "c", "d"]);
    });
  });

  test("an event type that cannot resume loses what happens meanwhile, and says so with one gap", async () => {
    const path = statePath(), directory = mkdtempSync(join(root, "run-"));
    const store = new JsonRunnerStateStore(path);
    await running({store, directory}, async ({ready, subscription, subscribe, happen, until, saved}) => {
      await ready();
      await subscribe(subscription("s", {event: "spoken"}));
      happen({id: "before", text: ""});
      await until(() => saved().includes("before"), "the first event");
    });
    await running({store: killedState(path), directory}, async ({local, store: next, happen, until, saved}) => {
      await until(() => saved().includes("source_gap"), "the gap");
      happen({id: "after", text: ""});
      await until(() => saved().includes("after"), "the next event");
      assert.deepEqual(take(local).items.map(short), ["before", "source_gap", "after"]);
      assert.equal(next.localSubscription("s")!.cursor, null);
    });
  });

  test("a server that offers only poll delivers too", () => running({}, async ({ready, subscription, subscribe, happen, until, saved}) => {
    await ready();
    await subscribe(subscription("s", {event: "polled"}));
    happen(...events(["a", "b"]));
    await until(() => saved().length === 2, "both events");
    assert.deepEqual(saved(), ["a", "b"]);
  }));

  test("a refused subscription is listed with the server's reason, does not touch the others, and starts once the server accepts it", () =>
    running({control: {refuse: "This chat is private."}}, async ({local, ready, server, subscription, subscribe, happen, until, saved, set}) => {
      await ready();
      local.subscribeEvents({items: [subscription("refused"), subscription("other", {event: "polled"})]});
      await until(() => server().rejected_subscriptions!.length === 1, "the refusal");
      assert.deepEqual(server().rejected_subscriptions, [{subscription_id: "refused", message: "This chat is private."}]);
      await until(() => local.report({events: true}).servers[0]!.state === "ready", "the server stays ready");
      set({});
      await until(() => server().rejected_subscriptions!.length === 0, "it was accepted later");
      await subscribe(subscription("refused"), subscription("other", {event: "polled"}));
      happen({id: "a", text: ""});
      await until(() => saved().length === 2, "both subscriptions deliver");
    }));

  test("account lock: every row of the table, and it works again after signing in to the same account", () => running({control: {status: signedIn("A")}},
    async ({ready, server, subscription, subscribe, happen, until, saved, set}) => {
      await ready();
      const locked = subscription("A"), open = subscription("none");
      delete open.account_id;
      const rows: [status: {state: string; account?: {id: string}}, rejected: string[]][] = [
        [signedIn("A"), ["none"]], [signedIn("B"), ["A", "none"]], [{state: "needs_setup"}, []], [{state: "ready"}, ["A"]], [signedIn("A"), ["none"]],
      ];
      for (const [status, rejected] of rows) {
        set({status});
        await until(() => server().state === status.state && server().account?.id === status.account?.id, JSON.stringify(status));
        if (status === rows[0]![0]) await subscribe(locked);
        // `none` starts for the first time in the row without an account.
        await Promise.race([subscribe(locked, open), new Promise(resolve => setTimeout(resolve, 50))]);
        await until(() => JSON.stringify(server().rejected_subscriptions!.map(item => item.subscription_id).sort()) === JSON.stringify([...rejected].sort()), JSON.stringify([status, rejected]));
      }
      happen({id: "again", text: ""});
      await until(() => saved().includes("again"), "account A is read again");
      assert.deepEqual(saved(), ["again"]);
    }));

  test("the account is read right before an event is saved, so a switch the server has not announced stays out", () => running({control: {status: signedIn("A")}},
    async ({ready, server, subscription, subscribe, happen, until, saved, set}) => {
      await ready();
      await subscribe(subscription("s"));
      set({status: signedIn("B"), silent: true});
      happen({id: "private", text: ""});
      await until(() => server().account?.id === "B", "the event made the runner look");
      assert.deepEqual(saved(), []);
      assert.match(server().rejected_subscriptions![0]!.message, /Another account/);
      // The event was not skipped for good: its cursor was never saved.
      set({status: signedIn("A")});
      await until(() => saved().length === 1, "read again as A");
    }));

  test("a changed event type stops the subscription made for the old one", () => running({}, async ({ready, server, subscription, subscribe, happen, until, saved, set, local}) => {
    await ready();
    const old = subscription("old");
    await subscribe(old);
    set({event_field: "sender"});
    await until(() => server().rejected_subscriptions!.length === 1, "the change was noticed");
    assert.match(server().rejected_subscriptions![0]!.message, /has changed/);
    assert.notEqual(server().events!.find(type => type.name === "noted")!.revision, old.event_revision);
    // The same ID cannot be moved to the new version.
    assert.throws(() => local.subscribeEvents({items: [subscription("old")]}), LocalSubscriptionMismatchError);
    await subscribe(subscription("new"));
    happen({id: "a", text: ""});
    await until(() => saved().length === 1, "the new subscription delivers");
  }));

  test("an event over 256 KiB becomes a gap, and the next one arrives", () => running({}, async ({ready, subscription, subscribe, happen, until, saved}) => {
    await ready();
    await subscribe(subscription("s"));
    happen({id: "big", bytes: 257 * 1024}, {id: "small", text: ""});
    await until(() => saved().length === 2, "both were handled");
    assert.deepEqual(saved(), ["event_too_large", "small"]);
  }));

  test("300 waiting events arrive in order, in messages of at most 50 items and 512 KiB", () => running({}, async ({local, store, ready, subscription, subscribe, happen, until}) => {
    await ready();
    await subscribe(subscription("s"));
    happen(...events(ids(250)), ...ids(50, "large").map(id => ({id, bytes: 100 * 1024})));
    await until(() => store.localEvents().length === 300, "all were saved");
    const {items, messages} = take(local);
    assert.deepEqual(items.map(short), [...ids(250), ...ids(50, "large")]);
    assert.equal(messages, 15);
  }));

  test("a full outbox pauses reading; with a cursor nothing is lost, without one there is one gap", () => running({}, async ({local, store, ready, subscription, subscribe, happen, until}) => {
    await ready();
    await subscribe(subscription("resumes"), subscription("cannot", {event: "spoken"}));
    const large = ids(70, "large").map(id => ({id, bytes: 250 * 1024}));
    happen(...large);
    await until(() => store.localEventBytes > 15.5 * 1024 * 1024, "the outbox filled");
    // More than the library holds for one paused subscription.
    for (let part = 0; part < 6; part++) {
      happen(...events(ids(300, `p${part}-`)));
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    await until(() => store.localEvents().some(item => item.kind === "gap"), "the gap");
    assert.ok(store.localEventBytes <= 16 * 1024 * 1024 + 1024, `${store.localEventBytes} bytes`);
    const taken: LocalEventItem[] = [];
    await until(() => {taken.push(...take(local).items); return taken.filter(item => item.subscription_id === "resumes").length >= 1_870;}, "everything was read");
    await until(() => {taken.push(...take(local).items); return taken.some(item => item.subscription_id === "cannot" && short(item) === "p5-300");}, "the other one caught up");
    assert.deepEqual(taken.filter(item => item.subscription_id === "resumes").map(short),
      [...large.map(event => event.id), ...[0, 1, 2, 3, 4, 5].flatMap(part => ids(300, `p${part}-`))]);
    const cannot = taken.filter(item => item.subscription_id === "cannot");
    assert.deepEqual(cannot.filter(item => item.kind === "gap").map(short), ["outbox_full"]);
    assert.ok(cannot.length < 1_870);
  }));

  test("a removed subscription loses its events and its cursor; the others keep theirs", () => running({}, async ({local, store, ready, subscription, subscribe, happen, until, saved}) => {
    await ready();
    const kept = subscription("kept", {event: "polled"});
    await subscribe(subscription("removed"), kept);
    happen({id: "a", text: ""});
    await until(() => saved().length === 2, "both saved it");
    local.subscribeEvents({items: [kept]});
    assert.deepEqual(store.localEvents().map(item => item.subscription_id), ["kept"]);
    assert.equal(store.localSubscription("removed"), undefined);
    happen({id: "b", text: ""});
    await until(() => saved().length === 2, "the other one continues");
    assert.deepEqual(saved(), ["a", "b"]);
  }));

  test("a write that fails loses nothing: the event is read again from the saved cursor", async () => {
    const store = new MemoryRunnerStateStore();
    await running({store}, async ({ready, server, subscription, subscribe, happen, until, saved}) => {
      await ready();
      await subscribe(subscription("s"));
      const persist = store.persist.bind(store);
      store.persist = () => {throw new Error("No space left on device.");};
      happen(...events(["a", "b"]));
      await until(() => server().rejected_subscriptions!.length === 1, "the failure was reported");
      assert.deepEqual([saved(), store.localEventBytes], [[], 0]);
      store.persist = persist;
      await until(() => saved().length === 2, "both were read again");
      assert.deepEqual(saved(), ["a", "b"]);
    });
  });

  test("another app connection gets none of the earlier events or subscriptions", async () => {
    const path = statePath(), directory = mkdtempSync(join(root, "run-"));
    const store = new JsonRunnerStateStore(path);
    await running({store, directory, credentialId: "first"}, async ({ready, subscription, subscribe, happen, until, saved}) => {
      await ready();
      await subscribe(subscription("s"));
      happen({id: "secret", text: ""});
      await until(() => saved().length === 1, "it was saved");
    });
    const next = create({store, directory, credentialId: "second"});
    assert.deepEqual([next.local.nextEvents(), store.localSubscriptions(), store.localEventBytes], [[], [], 0]);
    assert.doesNotMatch(JSON.stringify([killedState(path).localEvents(), killedState(path).localSubscriptions()]), /secret/);
    store.close();
    assert.doesNotMatch(readFileSync(path, "utf8"), /localEvents|localSubscriptions/);
  });
});
