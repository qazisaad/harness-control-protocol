import {z} from "zod";
import {SESSION_SKILLS_PLUGIN_NAME} from "../../session-skills.js";

const builtin = z.object({name: z.string().min(1), path: z.literal("builtin"), source: z.string()});
const sessionSkills = z.object({name: z.literal(SESSION_SKILLS_PLUGIN_NAME), path: z.string(), source: z.literal(`${SESSION_SKILLS_PLUGIN_NAME}@inline`)});

/** Builtins are CLI-bundled features, not inherited plugins; session skills are only the runner's own plugin. */
export function confirmsClaudePluginInventory(plugins: unknown[], sessionSkillsDirectory: string | undefined): boolean {
  let skills = 0;
  for (const plugin of plugins) {
    const owned = sessionSkills.safeParse(plugin);
    if (owned.success && owned.data.path === sessionSkillsDirectory) {skills += 1; continue;}
    const parsed = builtin.safeParse(plugin);
    if (!parsed.success || parsed.data.source !== `${parsed.data.name}@builtin`) return false;
  }
  return skills === (sessionSkillsDirectory ? 1 : 0);
}

/** Claude reads installed skills only through this builtin; an allowlist without it hides them. */
export const CLAUDE_SKILL_TOOL = "Skill";

/**
 * The local plugin option that installs a session's skills, when it has any. When the launch
 * restricts builtins (`tools`), the skill loader joins that allowlist: it only reads the
 * session's own skill files, so it adds no filesystem or execution authority.
 */
export function claudeSessionSkillsOptions(sessionSkillsDirectory: string | undefined, tools: string[] | undefined) {
  if (!sessionSkillsDirectory) return {};
  return {plugins: [{type: "local" as const, path: sessionSkillsDirectory}], ...(tools ? {tools: [...tools, CLAUDE_SKILL_TOOL]} : {})};
}
