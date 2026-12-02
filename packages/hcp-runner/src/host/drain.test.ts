import assert from "node:assert/strict";
import { test } from "node:test";

import { drainActiveWork } from "./drain.js";

const never = new Promise<void>(() => undefined);

test("a stopping runner waits for running agent work to finish", async () => {
  let checks = 0;
  const outcome = await drainActiveWork({ hasActiveWork: () => ++checks < 3, forced: never, pollMs: 1 });
  assert.equal(outcome, "idle");
  assert.equal(checks, 3);
});

test("an idle runner stops at once", async () => {
  assert.equal(await drainActiveWork({ hasActiveWork: () => false, forced: never }), "idle");
});

test("the wait is bounded", async () => {
  assert.equal(await drainActiveWork({ hasActiveWork: () => true, forced: never, timeoutMs: 5, pollMs: 1 }), "timeout");
});

test("a second stop signal ends the wait", async () => {
  let force!: () => void;
  const forced = new Promise<void>(resolve => { force = resolve; });
  const draining = drainActiveWork({ hasActiveWork: () => true, forced, pollMs: 60_000 });
  force();
  assert.equal(await draining, "forced");
});
