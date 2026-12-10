import assert from "node:assert/strict";
import {existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {test} from "node:test";
import {SessionSkillsStore} from "./session-skills.js";

const b64 = (text: string) => Buffer.from(text).toString("base64");
const skills = [{name: "demo-abc12345", files: [
  {path: "SKILL.md", content_base64: b64("---\nname: demo-abc12345\ndescription: Demo\n---\nBody")},
  {path: "refs/notes.md", content_base64: b64("notes")}]}];

test("session skills install as a local plugin and are removed on demand", async () => {
  const root = join(mkdtempSync(join(tmpdir(), "hcp-skills-")), "session-skills");
  const store = new SessionSkillsStore(root);
  const directory = await store.materialize("session/1", skills);
  assert.equal(JSON.parse(readFileSync(join(directory, ".claude-plugin/plugin.json"), "utf8")).name, "hcp-session-skills");
  assert.equal(readFileSync(join(directory, "skills/demo-abc12345/refs/notes.md"), "utf8"), "notes");
  await store.remove(directory);
  assert.equal(existsSync(directory), false);
  await assert.rejects(store.remove(join(root, "..", "outside")), /outside the runner-owned root/);
});

test("runner start clears skills left by a crashed run", () => {
  const root = join(mkdtempSync(join(tmpdir(), "hcp-skills-")), "session-skills");
  mkdirSync(join(root, "stale"), {recursive: true});
  writeFileSync(join(root, "stale", "SKILL.md"), "old");
  new SessionSkillsStore(root);
  assert.equal(existsSync(join(root, "stale")), false);
});

test("a failed install leaves nothing behind", async () => {
  const root = join(mkdtempSync(join(tmpdir(), "hcp-skills-")), "session-skills");
  const store = new SessionSkillsStore(root);
  // Duplicate paths bypass protocol validation here; the exclusive write must refuse the second.
  await assert.rejects(store.materialize("s", [{name: "dup", files: [{path: "SKILL.md", content_base64: b64("a")}, {path: "SKILL.md", content_base64: b64("b")}]}]));
  assert.deepEqual((await import("node:fs")).readdirSync(root), []);
});
