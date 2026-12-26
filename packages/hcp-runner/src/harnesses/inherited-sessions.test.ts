import assert from "node:assert/strict";
import {test} from "node:test";
import {hcpHarnessEventPayloadSchema, type HcpHarnessEventPayload} from "@harness-control/protocol";
import type {RunnerConfig} from "../config/index.js";
import {MemoryRunnerStateStore} from "../state/index.js";
import {HarnessSessionError, HarnessSessionManager} from "./index.js";

const config: RunnerConfig = {
  runner_id: "runner-test", host_id: "host-test", control_plane_url: "ws://127.0.0.1:8787", local_servers: [], mcp_stdio_profiles: [],
  workspaces: [], local_capabilities: [], provider_instances: [],
};

/** Journals a session the way an earlier runner process left it. */
function journal(store: MemoryRunnerStateStore, sessionId: string, turns: {turn_id: string; finished: boolean}[]): void {
  const append = (event_type: HcpHarnessEventPayload["event_type"], data: Record<string, unknown>, turn_id?: string) =>
    store.appendEvent({session_id: sessionId, sequence: store.nextEventSequence(sessionId), created_at: new Date().toISOString(),
      event_type, data, ...(turn_id ? {turn_id} : {})});
  append("session.started", {provider_instance_id: "claude-local"});
  for (const turn of turns) {
    append("turn.started", {turn_id: turn.turn_id}, turn.turn_id);
    if (turn.finished) append("turn.completed", {status: "completed", final_output: {exit_reason: "completed"}}, turn.turn_id);
  }
}

const notFound = (error: unknown) => error instanceof HarnessSessionError && error.code === "session_not_found";

test("a stop for a session an earlier process left mid-turn fails that turn and exits the session", async () => {
  const store = new MemoryRunnerStateStore();
  journal(store, "waiting", [{turn_id: "first", finished: true}, {turn_id: "second", finished: false}]);
  const manager = new HarnessSessionManager(config, {stateStore: store});

  const events = await manager.stopSession("waiting", "Owning workflow thread is being deleted");
  assert.deepEqual(events.map(event => [event.event_type, event.turn_id, event.sequence]),
    [["turn.failed", "second", 5], ["session.exited", undefined, 6]]);
  for (const event of events) hcpHarnessEventPayloadSchema.parse(event);
  assert.equal((events[0]!.data as {error?: {code: string}}).error?.code, "runner_restarted");
  assert.equal(store.hasSessionExit("waiting"), true);
  // The closure is journaled, so a repeated stop is a no-op rather than a refusal.
  assert.deepEqual(await manager.stopSession("waiting", "again"), []);
});

test("a snapshot of an inherited idle session carries its exit without inventing a failed turn", () => {
  const store = new MemoryRunnerStateStore();
  journal(store, "idle", [{turn_id: "done", finished: true}]);
  const manager = new HarnessSessionManager(config, {stateStore: store});

  const snapshot = manager.sessionSnapshot("snapshot-1", "idle");
  assert.deepEqual(snapshot.events.map(event => event.event_type), ["session.started", "turn.started", "turn.completed", "session.exited"]);
});

test("a cancel for an inherited open turn settles it the same way", async () => {
  const store = new MemoryRunnerStateStore();
  journal(store, "running", [{turn_id: "live", finished: false}]);
  const manager = new HarnessSessionManager(config, {stateStore: store});

  const events = await manager.cancelTurn("running", "live");
  assert.deepEqual(events.map(event => event.event_type), ["turn.failed", "session.exited"]);
});

test("only sessions journaled before this process started are retired; others stay unknown", async () => {
  const store = new MemoryRunnerStateStore();
  const manager = new HarnessSessionManager(config, {stateStore: store});
  journal(store, "later", [{turn_id: "turn", finished: false}]);

  await assert.rejects(manager.stopSession("later", "stop"), notFound);
  await assert.rejects(manager.stopSession("never-seen", "stop"), notFound);
  assert.equal(store.hasSessionExit("later"), false);
});
