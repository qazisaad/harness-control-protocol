import assert from "node:assert/strict";
import {test} from "node:test";
import {hcpSessionStartPayloadSchema, harnessProviderSnapshotSchema} from "./index.js";
import {HARNESS_SESSION_SKILLS_MAX_BYTES, harnessSessionSkillsSchema} from "./session-skills.js";

const base = {session_id: "session", workspace_id: "workspace", provider_instance_id: "provider", driver_kind: "claude", cwd: "/fixture",
  sandbox_mode: "read_only", approval_policy: "ask", continue_session: false, model_selection: {model: "model"}, mcp_servers: []};
const encode = (text: string) => Buffer.from(text).toString("base64");
const skill = {name: "guide-abcd1234", files: [{path: "SKILL.md", content_base64: encode("---\nname: guide-abcd1234\n---\nRead it.")},
  {path: "scripts/run.sh", content_base64: encode("echo ok")}]};

test("a session start may carry bounded native skills", () => {
  assert.equal(hcpSessionStartPayloadSchema.safeParse({...base, skills: [skill]}).success, true);
  assert.equal(hcpSessionStartPayloadSchema.safeParse({...base, skills: []}).success, false);
});

test("skill names, paths and content are validated before any file is written", () => {
  const invalid = [
    [{...skill, name: "Guide"}],
    [{...skill, files: [{path: "notes.md", content_base64: encode("x")}]}],
    [{...skill, files: [...skill.files, {path: "../escape", content_base64: encode("x")}]}],
    [{...skill, files: [...skill.files, {path: "/abs", content_base64: encode("x")}]}],
    [{...skill, files: [...skill.files, {path: "a//b", content_base64: encode("x")}]}],
    [{...skill, files: [...skill.files, {path: "dir\\file", content_base64: encode("x")}]}],
    [{...skill, files: [...skill.files, {path: "SKILL.md", content_base64: encode("dup")}]}],
    [{...skill, files: [...skill.files, {path: "scripts/run.sh/inner", content_base64: encode("x")}]}],
    [{...skill, files: [{path: "SKILL.md", content_base64: "not base64!"}]}],
    [skill, skill],
  ];
  for (const skills of invalid) assert.equal(harnessSessionSkillsSchema.safeParse(skills).success, false, JSON.stringify(skills).slice(0, 120));
});

test("the decoded total is capped by the HCP-owned limit", () => {
  const atLimit = [{name: "big", files: [{path: "SKILL.md", content_base64: Buffer.alloc(HARNESS_SESSION_SKILLS_MAX_BYTES).toString("base64")}]}];
  assert.equal(harnessSessionSkillsSchema.safeParse(atLimit).success, true);
  const over = [{name: "big", files: [{path: "SKILL.md", content_base64: Buffer.alloc(HARNESS_SESSION_SKILLS_MAX_BYTES + 1).toString("base64")}]}];
  assert.equal(harnessSessionSkillsSchema.safeParse(over).success, false);
});

test("providers advertise session skills as a plain flag", () => {
  const shape = harnessProviderSnapshotSchema.shape.execution_capabilities.unwrap().shape;
  assert.equal(shape.session_skills.safeParse(true).success, true);
  assert.equal(shape.session_skills.safeParse({max_bytes: 1}).success, false);
});
