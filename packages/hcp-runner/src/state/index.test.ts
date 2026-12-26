import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { HcpHarnessEventPayload } from "@harness-control/protocol";

import { JsonRunnerStateStore, MemoryRunnerStateStore } from "./index.js";

describe("JsonRunnerStateStore", () => {
  it("keeps local call outcomes when old results no longer fit, and forgets both after 24 hours", async () => {
    const root = await mkdtemp(join(tmpdir(), "hcp-local-calls-"));
    const path = join(root, "state.json");
    try {
      let now = Date.parse("2026-01-01T00:00:00Z");
      const store = new JsonRunnerStateStore(path, {now: () => new Date(now)});
      const text = "x".repeat(500 * 1024);
      for (let index = 0; index < 40; index++, now += 1000)
        store.saveLocalCall(`call-${index}`, {payloadHash: "hash", outcome: {outcome: "completed", is_error: false, result: {text}}});
      const reopened = new JsonRunnerStateStore(path, {now: () => new Date(now)});
      const results = Array.from({length: 40}, (_, index) => {
        const outcome = reopened.getLocalCall(`call-${index}`)?.outcome;
        assert.equal(outcome?.outcome, "completed");
        return outcome.outcome === "completed" && outcome.result !== null;
      });
      assert.equal(results.filter(Boolean).length, 32);
      assert.deepEqual(results, [...results].sort((a, b) => Number(a) - Number(b)), "the oldest results are dropped first");
      now += 24 * 60 * 60 * 1000;
      assert.equal(reopened.getLocalCall("call-39"), undefined);
    } finally {await rm(root, {recursive: true, force: true});}
  });
  it("startup cleanup cannot discard a pending native root admission when the child inventory is empty", async () => {
    const root = await mkdtemp(join(tmpdir(), "hcp-root-admission-state-"));
    const path = join(root, "state.json");
    try {
      const store = new JsonRunnerStateStore(path);
      store.saveNativeWorkState("session", {scope: {provider_instance_id: "provider", provider_binding_hash: "provider-hash",
        workspace_id: "workspace", cwd: root, execution_binding_hash: "execution-hash"}, items: {}, retired: {},
        root_executions: [{admission_id: "pending", origin_turn_id: "original", native_reference: "root"}]});
      store.removeEmptyNativeWorkState("session");
      assert.deepEqual(new JsonRunnerStateStore(path).nativeWorkState("session")?.root_executions,
        [{admission_id: "pending", origin_turn_id: "original", native_reference: "root"}]);
    } finally {await rm(root, {recursive: true, force: true});}
  });
  it("survives restart with retained ranges, monotonic sequences, and explicit partial snapshot semantics", async () => {
    const root: string = await mkdtemp(join(tmpdir(), "hcp-runner-state-"));
    const statePath: string = join(root, "runner-state.json");

    try {
      const firstStore = new JsonRunnerStateStore(statePath, { eventRetentionPerSession: 2 });
      firstStore.appendEvent(createEvent(1));
      firstStore.appendEvent(createEvent(2));
      firstStore.appendEvent(createEvent(3));

      const restartedStore = new JsonRunnerStateStore(statePath, { eventRetentionPerSession: 2 });
      assert.equal(restartedStore.nextEventSequence("session-1"), 4);
      assert.deepEqual(restartedStore.retainedEventRanges(), {
        sessions: [{ session_id: "session-1", first_event_sequence: 2, last_event_sequence: 3 }],
      });
      assert.equal(restartedStore.replayEventsAfter("session-1", 0), undefined);
      assert.deepEqual(
        restartedStore.replayEventsAfter("session-1", 2)?.map((event: HcpHarnessEventPayload): number => event.sequence),
        [3],
      );

      const snapshot = restartedStore.sessionSnapshot("snapshot-command", "session-1");
      assert.equal(snapshot?.completeness, "partial");
      assert.equal(snapshot?.omission_semantics, "preserve");
      assert.equal(snapshot?.from_sequence, 2);
      assert.equal(snapshot?.through_sequence, 3);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("keeps events the control plane has not committed once it confirms commits", () => {
    const store = new MemoryRunnerStateStore({ eventRetentionPerSession: 2, maxUncommittedEventsPerSession: 5 });
    store.commitEvents({ sessions: [{ session_id: "session-1", last_event_sequence: 1 }] }, "committed");
    for (let sequence = 1; sequence <= 5; sequence += 1) store.appendEvent(createEvent(sequence));

    // Events 2-5 are uncommitted, so a reconnect at cursor 1 can still replay them.
    assert.deepEqual(store.replayEventsAfter("session-1", 1)?.map(event => event.sequence), [2, 3, 4, 5]);

    store.commitEvents({ sessions: [{ session_id: "session-1", last_event_sequence: 4 }] }, "committed");
    assert.deepEqual(store.retainedEventRanges(), {
      sessions: [{ session_id: "session-1", first_event_sequence: 4, last_event_sequence: 5 }],
    });
    // An older cursor never moves retention backwards.
    store.commitEvents({ sessions: [{ session_id: "session-1", last_event_sequence: 2 }] }, "committed");
    assert.deepEqual(store.replayEventsAfter("session-1", 4)?.map(event => event.sequence), [5]);
  });

  it("bounds uncommitted events and keeps the plain window for control planes that never commit", () => {
    const committing = new MemoryRunnerStateStore({ eventRetentionPerSession: 2, maxUncommittedEventsPerSession: 3 });
    committing.commitEvents({ sessions: [] }, "committed");
    for (let sequence = 1; sequence <= 5; sequence += 1) committing.appendEvent(createEvent(sequence));
    assert.deepEqual(committing.retainedEventRanges(), {
      sessions: [{ session_id: "session-1", first_event_sequence: 3, last_event_sequence: 5 }],
    });

    const resumeOnly = new MemoryRunnerStateStore({ eventRetentionPerSession: 2 });
    resumeOnly.commitEvents({ sessions: [{ session_id: "session-1", last_event_sequence: 0 }] }, "resume");
    for (let sequence = 1; sequence <= 5; sequence += 1) resumeOnly.appendEvent(createEvent(sequence));
    assert.deepEqual(resumeOnly.retainedEventRanges(), {
      sessions: [{ session_id: "session-1", first_event_sequence: 4, last_event_sequence: 5 }],
    });
  });

  it("persists command receipts across restart and expires them only after the 24-hour contract", async () => {
    const root: string = await mkdtemp(join(tmpdir(), "hcp-runner-state-receipts-"));
    const statePath: string = join(root, "runner-state.json");
    let now = new Date("2026-01-01T00:00:00.000Z");

    try {
      const firstStore = new JsonRunnerStateStore(statePath, { now: () => now });
      firstStore.setCommandReceipt("command-1", {
        payloadHash: "hash-1",
        outcome: "ack",
        settledAt: now.toISOString(),
      });

      now = new Date("2026-01-01T23:59:59.000Z");
      const beforeExpiry = new JsonRunnerStateStore(statePath, { now: () => now });
      assert.equal(beforeExpiry.getCommandReceipt("command-1")?.outcome, "ack");

      now = new Date("2026-01-02T00:00:01.000Z");
      const afterExpiry = new JsonRunnerStateStore(statePath, { now: () => now });
      assert.equal(afterExpiry.getCommandReceipt("command-1"), undefined);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("downgrades oversized complete snapshots instead of emitting an invalid protocol payload", async () => {
    const root: string = await mkdtemp(join(tmpdir(), "hcp-runner-state-snapshot-size-"));
    const statePath: string = join(root, "runner-state.json");

    try {
      const store = new JsonRunnerStateStore(statePath);
      const content = "x".repeat(600_000);
      store.appendEvent({
        session_id: "session-large",
        sequence: 1,
        event_type: "extension.large",
        created_at: "2026-01-01T00:00:01.000Z",
        data: { fields: { content } },
      });
      store.appendEvent({
        session_id: "session-large",
        sequence: 2,
        event_type: "extension.large",
        created_at: "2026-01-01T00:00:02.000Z",
        data: { fields: { content } },
      });

      const snapshot = store.sessionSnapshot("snapshot-command", "session-large");
      assert.ok(snapshot && snapshot.completeness === "partial");
      assert.equal(snapshot.reason, "size_limit");
      assert.equal(snapshot.from_sequence, 2);
      assert.equal(snapshot.omission_semantics, "preserve");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

function createEvent(sequence: number): HcpHarnessEventPayload {
  return {
    session_id: "session-1",
    sequence,
    event_type: sequence === 1 ? "session.started" : "session.state.changed",
    created_at: `2026-01-01T00:00:0${sequence}.000Z`,
    data: sequence === 1 ? { provider_instance_id: "provider-1" } : { state: `state-${sequence}` },
  };
}
