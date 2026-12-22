import assert from "node:assert/strict";
import {appendFileSync, chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test, type TestContext} from "node:test";
import type {HcpHarnessEventPayload} from "@harness-control/protocol";
import {JsonRunnerStateStore} from "./index.js";

const event = (sequence: number, session = "session", type: HcpHarnessEventPayload["event_type"] = "session.state.changed"): HcpHarnessEventPayload => ({
  session_id: session, sequence, event_type: type, created_at: "2026-01-01T00:00:00.000Z", data: type === "session.exited" ? {reason: "done"} : {state: `state-${sequence}`}});
const receipt = (hash: string) => ({payloadHash: hash, outcome: "ack" as const, settledAt: new Date().toISOString()});
const sequences = (store: JsonRunnerStateStore, session = "session") => store.retainedEvents(session).map(item => item.sequence);

function statePath(t: TestContext): string {
  const root = mkdtempSync(join(tmpdir(), "hcp-state-journal-"));
  t.after(() => rmSync(root, {recursive: true, force: true}));
  return join(root, "state.json");
}

test("one more event appends to the journal instead of rewriting the stored history", t => {
  const path = statePath(t), store = new JsonRunnerStateStore(path);
  for (let sequence = 1; sequence <= 50; sequence += 1) store.appendEvent(event(sequence));
  const snapshot = readFileSync(path, "utf8"), before = statSync(`${path}.journal`).size;
  store.appendEvent(event(51));
  assert.equal(readFileSync(path, "utf8"), snapshot);
  assert.ok(statSync(`${path}.journal`).size - before < 400);
  assert.equal(new JsonRunnerStateStore(path).nextEventSequence("session"), 52);
});

test("a process that dies without closing keeps every completed change, in the order it was made", t => {
  const path = statePath(t), store = new JsonRunnerStateStore(path, {eventRetentionPerSession: 3});
  for (let sequence = 1; sequence <= 6; sequence += 1) store.appendEvent(event(sequence));
  store.setCommandReceipt("constructor", receipt("first"));
  store.setCommandReceipt("constructor", receipt("second"));
  store.appendEvent(event(1, "toString"));
  store.appendEvent(event(2, "toString", "session.exited"));
  const restarted = new JsonRunnerStateStore(path, {eventRetentionPerSession: 3});
  assert.deepEqual(sequences(restarted), [4, 5, 6]);
  assert.equal(restarted.getCommandReceipt("constructor")?.payloadHash, "second");
  assert.deepEqual(restarted.openSessionIds(), ["session"]);
  assert.equal(restarted.hasSessionExit("toString"), true);
});

test("events a control plane confirmed stay released after a restart", t => {
  const path = statePath(t), options = {eventRetentionPerSession: 2, maxUncommittedEventsPerSession: 10}, store = new JsonRunnerStateStore(path, options);
  store.commitEvents({sessions: []}, "committed");
  for (let sequence = 1; sequence <= 6; sequence += 1) store.appendEvent(event(sequence));
  assert.deepEqual(sequences(new JsonRunnerStateStore(path, options)), [1, 2, 3, 4, 5, 6]);
  store.commitEvents({sessions: [{session_id: "session", last_event_sequence: 6}]}, "committed");
  assert.deepEqual(sequences(new JsonRunnerStateStore(path, options)), [5, 6]);
});

test("a write cut off by a crash is ignored and the next process writes past it", t => {
  const path = statePath(t), store = new JsonRunnerStateStore(path);
  store.appendEvent(event(1)); store.appendEvent(event(2));
  appendFileSync(`${path}.journal`, '[{"op":"event","event":{"session_id":"sess');
  const restarted = new JsonRunnerStateStore(path);
  assert.deepEqual(sequences(restarted), [1, 2]);
  restarted.appendEvent(event(3)); restarted.appendEvent(event(4));
  assert.deepEqual(sequences(new JsonRunnerStateStore(path)), [1, 2, 3, 4]);
});

test("damage before the last line refuses to load instead of dropping receipts", t => {
  const path = statePath(t), store = new JsonRunnerStateStore(path);
  for (let sequence = 1; sequence <= 4; sequence += 1) store.appendEvent(event(sequence));
  const lines = readFileSync(`${path}.journal`, "utf8").split("\n"); lines[2] = "damaged";
  writeFileSync(`${path}.journal`, lines.join("\n"));
  assert.throws(() => new JsonRunnerStateStore(path));
});

test("a journal left by an earlier snapshot is never applied to a newer one", t => {
  const path = statePath(t), store = new JsonRunnerStateStore(path);
  for (let sequence = 1; sequence <= 3; sequence += 1) store.appendEvent(event(sequence));
  const earlier = readFileSync(`${path}.journal`, "utf8");
  // The process stops after replacing the snapshot and before its first journal write.
  new JsonRunnerStateStore(path).appendEvent(event(4));
  assert.equal(readFileSync(`${path}.journal`, "utf8"), earlier);
  assert.deepEqual(sequences(new JsonRunnerStateStore(path)), [1, 2, 3, 4]);
});

test("a refused write is rolled back, and the next one is complete on its own", t => {
  const path = statePath(t), store = new JsonRunnerStateStore(path);
  store.appendEvent(event(1)); store.appendEvent(event(2));
  chmodSync(`${path}.journal`, 0o400);
  assert.throws(() => store.appendEvent(event(3)), {code: "EACCES"});
  assert.equal(store.nextEventSequence("session"), 3);
  store.appendEvent(event(3));
  assert.deepEqual(sequences(new JsonRunnerStateStore(path)), [1, 2, 3]);
});

test("a long journal is folded into a new snapshot", t => {
  const path = statePath(t), store = new JsonRunnerStateStore(path, {eventRetentionPerSession: 2});
  const large = (sequence: number) => ({...event(sequence), data: {state: "x".repeat(500_000)}});
  store.appendEvent(large(1));
  const first = JSON.parse(readFileSync(path, "utf8")).journal as string;
  for (let sequence = 2; sequence <= 12; sequence += 1) store.appendEvent(large(sequence));
  assert.notEqual(JSON.parse(readFileSync(path, "utf8")).journal, first);
  assert.ok(statSync(`${path}.journal`).size < 4 * 1024 * 1024);
  assert.deepEqual(sequences(new JsonRunnerStateStore(path)), [11, 12]);
});

test("a clean stop leaves one plain file that earlier runner versions read", t => {
  const path = statePath(t), store = new JsonRunnerStateStore(path);
  store.appendEvent(event(1)); store.appendEvent(event(2));
  assert.equal(JSON.parse(readFileSync(path, "utf8")).version, 2);
  store.close();
  const plain = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
  assert.equal(plain.version, 1); assert.equal("journal" in plain, false); assert.equal(existsSync(`${path}.journal`), false);
  assert.deepEqual(sequences(new JsonRunnerStateStore(path)), [1, 2]);
});

test("a clean stop folds the journal of a crashed process, and one whose last write was refused", t => {
  const path = statePath(t), crashed = new JsonRunnerStateStore(path);
  crashed.appendEvent(event(1)); crashed.appendEvent(event(2));
  new JsonRunnerStateStore(path).close();
  assert.equal(JSON.parse(readFileSync(path, "utf8")).version, 1);

  const refused = new JsonRunnerStateStore(path);
  refused.appendEvent(event(3)); refused.appendEvent(event(4));
  chmodSync(`${path}.journal`, 0o400);
  assert.throws(() => refused.appendEvent(event(5)));
  refused.close();
  assert.equal(JSON.parse(readFileSync(path, "utf8")).version, 1);
  assert.deepEqual(sequences(new JsonRunnerStateStore(path)), [1, 2, 3, 4]);
});

test("stopping a runner that stored nothing creates no file", t => {
  const path = statePath(t);
  new JsonRunnerStateStore(path).close();
  assert.equal(existsSync(path), false);
});
