import assert from "node:assert/strict";
import {test} from "node:test";
import {confirmsClaudePluginInventory} from "./claude-inventory.js";

test("bundled Claude plugins cannot disguise an inherited plugin inventory", () => {
  assert.equal(confirmsClaudePluginInventory([], undefined), true);
  assert.equal(confirmsClaudePluginInventory([{name: "native", path: "builtin", source: "native@builtin"}], undefined), true);
  for (const plugin of [{name: "native", path: "/plugins/native", source: "native@builtin"},
    {name: "native", path: "builtin", source: "native@marketplace"}, {name: "native", path: "builtin"}, "native"]) {
    assert.equal(confirmsClaudePluginInventory([plugin], undefined), false);
  }
});

test("only the runner's own session-skills plugin is accepted, and it must be present", () => {
  const owned = {name: "hcp-session-skills", path: "/state/session-skills/s-1", source: "hcp-session-skills@inline"};
  assert.equal(confirmsClaudePluginInventory([owned], "/state/session-skills/s-1"), true);
  assert.equal(confirmsClaudePluginInventory([], "/state/session-skills/s-1"), false);
  assert.equal(confirmsClaudePluginInventory([owned], undefined), false);
  assert.equal(confirmsClaudePluginInventory([{...owned, path: "/elsewhere"}], "/state/session-skills/s-1"), false);
  assert.equal(confirmsClaudePluginInventory([owned, owned], "/state/session-skills/s-1"), false);
});
