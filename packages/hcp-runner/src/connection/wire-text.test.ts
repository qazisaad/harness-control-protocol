import assert from "node:assert/strict";
import {test} from "node:test";
import {wireText} from "./wire-text.js";

test("half a surrogate pair is replaced in values and keys, and everything else stays the same", () => {
  const cut = "😀".slice(0, 1), end = "😀".slice(1);
  assert.deepEqual(JSON.parse(wireText({text: `a${cut}`, [`k${end}`]: [end, `${cut}${cut}`]})), {text: "a\ufffd", "k\ufffd": ["\ufffd", "\ufffd\ufffd"]});
  const whole = {emoji: "😀", written: "\\ud83d", twice: "\\\\ud83d", control: "\u0001\n\"", nested: JSON.stringify({text: cut})};
  // The inner JSON is ordinary text here: it holds the six characters, not half a pair.
  assert.equal(wireText(whole), JSON.stringify(whole));
  assert.deepEqual(JSON.parse(wireText({...whole, bad: `\\${cut}`})), {...whole, bad: "\\\ufffd"});
});
