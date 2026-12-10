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

/** The local plugin option that installs a session's skills, when it has any. */
export function claudeSessionSkillsOptions(sessionSkillsDirectory: string | undefined) {
  return sessionSkillsDirectory ? {plugins: [{type: "local" as const, path: sessionSkillsDirectory}]} : {};
}
