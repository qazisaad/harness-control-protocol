import assert from "node:assert/strict";
import test from "node:test";

import { setUp, until } from "./test-machine.js";

type Machine = Awaited<ReturnType<typeof setUp>>;
const stored = (machine: Machine, texts: string[]) => until(async () => {
  const found = await machine.texts();
  return found.length >= texts.length ? found : undefined;
}, `the app stored ${texts.length} events`).then((found) => assert.deepEqual(found, texts));
const onDisk = (machine: Machine, text: string) => until(() => machine.saved().includes(text) || undefined, `the runner saved ${text}`);

test("messages of a chat reach the app once: over a killed runner, a lost confirmation, and an app that was away", { timeout: 120_000 }, async () => {
  const machine = await setUp();
  try {
    machine.chat("signin", "work");
    const chat = await machine.server("chat", "ready");
    assert.deepEqual(chat.events?.map((event) => event.name), ["message_received"]);
    await machine.subscribe(machine.wanted(chat, "message_received", { chat: "family" }));
    // The chat server only counts from the moment it is asked, so the first message proves that it is.
    await until(() => machine.saved().includes(`${chat.account!.id}:0`) || undefined, "the subscription runs");
    machine.chat("receive", "work-group", "not wanted");
    machine.chat("receive", "family", "one");
    await stored(machine, ["one"]);

    // Received while the runner is down.
    await machine.stopRunner("SIGKILL");
    machine.chat("receive", "family", "two");
    machine.startRunner();
    await stored(machine, ["one", "two"]);

    // Sent into a dead connection; the runner is killed before a confirmation.
    await machine.server("chat", "ready");
    machine.network.cut();
    machine.chat("receive", "family", "three");
    await onDisk(machine, "three");
    await new Promise((resolve) => setTimeout(resolve, 1_200));
    await machine.stopRunner("SIGKILL");
    machine.network.restore();
    machine.startRunner();
    await stored(machine, ["one", "two", "three"]);

    // Saved while the runner knows that it has no connection, so it is killed before it could send.
    await machine.server("chat", "ready");
    machine.network.cut();
    await new Promise((resolve) => setTimeout(resolve, 4_000));
    machine.chat("receive", "family", "four");
    await onDisk(machine, "four");
    await machine.stopRunner("SIGKILL");
    machine.network.restore();
    machine.startRunner();
    await stored(machine, ["one", "two", "three", "four"]);

    // The app stores the event, but its confirmation never arrives: the runner sends it again.
    await machine.server("chat", "ready");
    machine.network.cutAnswers();
    machine.chat("receive", "family", "five");
    await stored(machine, ["one", "two", "three", "four", "five"]);
    assert.ok(machine.saved().includes("five"));
    await machine.restartApp();
    machine.chat("receive", "family", "six");
    await stored(machine, ["one", "two", "three", "four", "five", "six"]);
  } finally { await machine.close(); }
});

test("a server that cannot continue leaves a gap, and 300 waiting events arrive in order", { timeout: 90_000 }, async () => {
  const machine = await setUp();
  try {
    const scripted = await machine.server("scripted", "ready");
    const [noted, spoken] = await machine.subscribe(machine.wanted(scripted, "noted"), machine.wanted(scripted, "spoken"));
    const of = async (id: string | undefined) => (await machine.events()).filter((item) => item.subscription_id === id).map((item) => item.kind === "event" ? item.data.text : item.reason);
    // `spoken` tells only those who listen, so events are made until both have one.
    let first = 0;
    await until(async () => { machine.scripted.happen(`start ${++first}`); await new Promise((resolve) => setTimeout(resolve, 200)); return (await of(noted)).length && (await of(spoken)).length ? true : undefined; }, "both subscriptions run");
    await until(async () => (await of(noted)).at(-1) === `start ${first}` && (await of(spoken)).at(-1) === `start ${first}` || undefined, "the last start event arrived");

    const before = { noted: (await of(noted)).length, spoken: (await of(spoken)).length };
    await machine.stopRunner("SIGTERM");
    const waiting = Array.from({ length: 300 }, (_, index) => `waiting ${index}`);
    machine.scripted.happen(...waiting);
    machine.startRunner();
    await until(async () => (await of(noted)).length >= before.noted + 300 || undefined, "300 events arrived");
    assert.deepEqual((await of(noted)).slice(before.noted), waiting);
    await until(async () => (await of(spoken)).length > before.spoken || undefined, "the gap arrived");
    assert.deepEqual((await of(spoken)).slice(before.spoken), ["source_gap"]);
  } finally { await machine.close(); }
});

test("another account, a refusal and a removed subscription each stop only what they should", { timeout: 90_000 }, async () => {
  const machine = await setUp();
  try {
    machine.chat("signin", "work");
    const chat = await machine.server("chat", "ready"), scripted = await machine.server("scripted", "ready");
    machine.scripted.control({ refuse: "The topic is closed." });
    const messages = machine.wanted(chat, "message_received"), notes = machine.wanted(scripted, "noted");
    const [, refused] = await machine.subscribe(messages, notes);
    await until(async () => (await machine.report())?.servers.find((server) => server.id === "scripted")?.rejected_subscriptions?.some((item) => item.subscription_id === refused && item.message.includes("The topic is closed.")) || undefined, "the refusal was reported");
    await until(() => machine.saved().includes(`${chat.account!.id}:0`) || undefined, "the chat subscription runs");
    machine.chat("receive", "family", "for work");
    await stored(machine, ["for work"]);

    // Messages to somebody else's account stay on the computer. The first account continues where it stopped.
    machine.chat("signin", "private");
    machine.chat("receive", "family", "private matter");
    await until(async () => (await machine.server("chat", "ready")).rejected_subscriptions?.length || undefined, "the account change was reported");
    machine.chat("signin", "work");
    machine.chat("receive", "family", "work again");
    machine.scripted.control({});
    await stored(machine, ["for work", "work again"]);
    await until(async () => (await machine.report())?.servers.every((server) => server.rejected_subscriptions?.length === 0) || undefined, "both subscriptions run again");

    await machine.subscribe(notes);
    machine.chat("receive", "family", "too late");
    machine.scripted.happen("a note");
    await stored(machine, ["for work", "work again", "a note"]);
    assert.ok(!machine.saved().includes("private matter"));
  } finally { await machine.close(); }
});

test("after a lost state file the app sees a new state_id, and new events arrive", { timeout: 60_000 }, async () => {
  const machine = await setUp();
  try {
    machine.chat("signin", "work");
    const chat = await machine.server("chat", "ready");
    await machine.subscribe(machine.wanted(chat, "message_received"));
    const started = `${chat.account!.id}:`;
    await until(() => machine.saved().includes(started) || undefined, "the subscription runs");
    machine.chat("receive", "family", "before");
    await stored(machine, ["before"]);
    const stateId = (await machine.report())!.state_id;

    await machine.stopRunner("SIGKILL");
    machine.loseState();
    machine.startRunner();
    // The app sends its set again by itself. The runner starts from now, because the old cursor is gone.
    await until(() => machine.saved().includes(started) || undefined, "the subscription runs again");
    assert.notEqual((await machine.report())!.state_id, stateId);
    machine.chat("receive", "family", "after");
    await stored(machine, ["before", "after"]);
  } finally { await machine.close(); }
});

test("an event wakes a sleeping connection by itself", { timeout: 120_000 }, async () => {
  const machine = await setUp({ sleeps: true });
  try {
    machine.chat("signin", "work");
    const chat = await machine.server("chat", "ready");
    await machine.subscribe(machine.wanted(chat, "message_received"));
    await until(async () => (await machine.connected()) ? undefined : true, "the connection went to sleep", 60_000);
    machine.chat("receive", "family", "good morning");
    await stored(machine, ["good morning"]);
    assert.ok(await machine.connected());
  } finally { await machine.close(); }
});
