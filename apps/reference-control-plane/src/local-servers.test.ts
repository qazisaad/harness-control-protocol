import assert from "node:assert/strict";
import test from "node:test";

import type { LocalToolCallOutcome } from "@harness-control/protocol";

import { setUp, until, type CallView } from "./test-machine.js";

const completed = (call: CallView) => {
  assert.equal(call.outcome?.outcome, "completed", JSON.stringify(call));
  return call.outcome as Extract<LocalToolCallOutcome, { outcome: "completed" }>;
};

test("the app sees a local chat server, its sign-in and its account, and sends one message", { timeout: 60_000 }, async () => {
  const machine = await setUp();
  try {
    const waiting = await machine.server("chat", "needs_setup");
    assert.match(waiting.message ?? "", /chat-server signin/);
    machine.chat("signin", "work");
    const ready = await machine.server("chat", "ready");
    assert.equal(ready.account?.label, "work");
    assert.deepEqual(ready.tools.map((tool) => tool.name).sort(), ["list_chats", "send_message"]);

    assert.equal(completed(await machine.call(ready, "send_message", { chat: "family", text: "Hello" })).is_error, false);
    assert.equal(completed(await machine.call(ready, "send_message", { chat: "" })).is_error, true);
    assert.deepEqual((completed(await machine.call(ready, "list_chats")).result as { structuredContent?: unknown }).structuredContent, { chats: ["family"], sent_count: 1 });

    // Another person signs in on the computer: nothing goes out from their account until the app accepts it.
    machine.chat("signin", "private");
    const switched = await until(async () => { const found = await machine.server("chat", "ready"); return found.account?.label === "private" ? found : undefined; }, "the switch was reported");
    assert.deepEqual((await machine.call(switched, "send_message", { chat: "family", text: "Hello" }, ready.account?.id)).outcome, { outcome: "not_sent", reason_code: "account_changed" });
    assert.equal(machine.sent(), 1);
    machine.chat("signout");
    await machine.server("chat", "needs_setup");
  } finally { await machine.close(); }
});

test("a killed runner, and an app that restarts during a call, never repeat it", { timeout: 90_000 }, async () => {
  const machine = await setUp();
  try {
    // The app goes away while the call runs. It asks again after it is back and receives the real outcome.
    machine.scripted.control({ hold_ms: 3_000 });
    const first = await machine.server("scripted", "ready");
    const stateId = (await machine.report())!.state_id;
    const during = machine.call(first, "act", { number: 1 });
    await until(() => machine.scripted.calls().length === 1 || undefined, "the first call reached the server");
    await machine.restartApp();
    const open = await during;
    assert.equal(open.outcome, null);
    assert.equal((await machine.outcome(open.call_id)).outcome, "completed");
    assert.equal(machine.scripted.calls().length, 1);

    // The runner is killed while the call runs. Its server needs a moment to end, and the next runner waits for it.
    machine.scripted.control({ hold_ms: 60_000, linger_ms: 1_500 });
    await machine.stopRunner("SIGTERM");
    machine.startRunner();
    const second = await machine.server("scripted", "ready");
    const interrupted = machine.call(second, "act", { number: 2 });
    await until(() => machine.scripted.calls().length === 2 || undefined, "the second call reached the server");
    await machine.stopRunner("SIGKILL");
    machine.startRunner();
    assert.equal((await interrupted).outcome, null);
    assert.equal((await machine.outcome((await interrupted).call_id)).outcome, "unknown");
    await machine.server("scripted", "ready");
    assert.equal((await machine.report())!.state_id, stateId);
    assert.equal(machine.scripted.calls().filter((line) => line.includes("number")).length, 2);

    let alive = 0;
    for (const line of machine.scripted.processes()) {
      alive += line.startsWith("start") ? 1 : -1;
      assert.ok(alive <= 1, `Two copies ran at once: ${machine.scripted.processes().join(", ")}`);
    }
    assert.equal(alive, 1);
  } finally { await machine.close(); }
});

test("the app stops a running call", { timeout: 60_000 }, async () => {
  const machine = await setUp();
  try {
    machine.scripted.control({ hold_ms: 60_000 });
    const server = await machine.server("scripted", "ready");
    const running = machine.call(server, "act");
    await until(() => machine.scripted.calls().length === 1 || undefined, "the call reached the server");
    const callId = machine.openCall();
    const cancelled = await (await machine.request("/admin/local-servers/cancel", { call_id: callId })).json() as CallView;
    assert.equal(cancelled.outcome?.outcome, "unknown");
    assert.deepEqual((await running).outcome, cancelled.outcome);
  } finally { await machine.close(); }
});

test("a network that dies silently, and a computer that sleeps, end in one outcome", { timeout: 90_000 }, async () => {
  const machine = await setUp();
  try {
    // The network dies while the call runs, so its answer is sent into a dead connection.
    machine.scripted.control({ hold_ms: 1_500 });
    const server = await machine.server("scripted", "ready");
    void machine.call(server, "act", { number: 1 });
    await until(() => machine.scripted.calls().length === 1 || undefined, "the first call reached the server");
    const first = await until(machine.openCall, "the first call was saved");
    machine.network.cut();
    await new Promise((resolve) => setTimeout(resolve, 2_000));
    machine.network.restore();
    assert.equal((await machine.outcome(first)).outcome, "completed");

    // The computer sleeps, and its connection is dead when it wakes. The app calls before it knows.
    machine.signalComputer("SIGSTOP");
    machine.network.cut();
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    void machine.call(server, "act", { number: 2 });
    const second = await until(machine.openCall, "the second call was saved");
    machine.network.restore();
    machine.signalComputer("SIGCONT");
    assert.equal((await machine.outcome(second)).outcome, "completed");
    assert.equal(machine.scripted.calls().length, 2);
    assert.equal(machine.scripted.processes().length, 1);
  } finally { await machine.close(); }
});
