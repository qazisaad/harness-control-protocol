import {z} from "zod";

/**
 * Decoded file bytes one session may install. Base64 makes this about 683 KiB, which leaves
 * room for instructions and MCP attachments inside HCP_PAYLOAD_MAX_ENCODED_BYTES.
 */
export const HARNESS_SESSION_SKILLS_MAX_BYTES = 512 * 1024;
export const HARNESS_SESSION_SKILL_FILE = "SKILL.md";

const CANONICAL_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
// A relative POSIX path: no empty, "." or ".." segment, no backslash, no control character.
const SKILL_FILE_PATH = /^(?!.*(?:^|\/)\.{1,2}(?:\/|$))(?!\/)(?!.*\/\/)(?!.*\/$)[^\x00-\x1f\x7f\\]{1,255}$/;

export function decodedBase64Length(value: string): number {
  return value.length / 4 * 3 - (value.endsWith("==") ? 2 : value.endsWith("=") ? 1 : 0);
}

export const harnessSessionSkillFileSchema = z.object({
  path: z.string().regex(SKILL_FILE_PATH, "Skill file paths are relative POSIX paths without dot segments."),
  content_base64: z.string().regex(CANONICAL_BASE64, "Skill file content must be canonical base64."),
}).strict();

export const harnessSessionSkillSchema = z.object({
  name: z.string().regex(/^[a-z0-9][a-z0-9-]{0,63}$/, "Skill names are lowercase letters, digits and hyphens."),
  files: z.array(harnessSessionSkillFileSchema).min(1),
}).strict().superRefine((skill, context) => {
  const paths = skill.files.map(file => file.path);
  if (new Set(paths).size !== paths.length)
    context.addIssue({code: "custom", path: ["files"], message: "Skill file paths must be unique."});
  if (!paths.includes(HARNESS_SESSION_SKILL_FILE))
    context.addIssue({code: "custom", path: ["files"], message: `Every skill needs ${HARNESS_SESSION_SKILL_FILE}.`});
  // A file and a directory cannot share a path ("a" and "a/b").
  if (paths.some(path => paths.some(other => other.startsWith(`${path}/`))))
    context.addIssue({code: "custom", path: ["files"], message: "A skill file path cannot also be a directory."});
});

/** Skills installed into the native harness for one session; never inherited or persisted beyond it. */
export const harnessSessionSkillsSchema = z.array(harnessSessionSkillSchema).min(1).superRefine((skills, context) => {
  if (new Set(skills.map(skill => skill.name)).size !== skills.length)
    context.addIssue({code: "custom", message: "Skill names must be unique."});
  const total = skills.reduce((sum, skill) => sum + skill.files.reduce((size, file) => size + decodedBase64Length(file.content_base64), 0), 0);
  if (total > HARNESS_SESSION_SKILLS_MAX_BYTES)
    context.addIssue({code: "custom", message: `Session skills exceed ${HARNESS_SESSION_SKILLS_MAX_BYTES} decoded bytes.`});
});

export type HarnessSessionSkill = z.infer<typeof harnessSessionSkillSchema>;
export type HarnessSessionSkills = z.infer<typeof harnessSessionSkillsSchema>;
