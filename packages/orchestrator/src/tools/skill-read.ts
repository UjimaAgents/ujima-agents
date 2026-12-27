import { z } from 'zod';
import { loadSkill } from '../services/plugin-registry.js';
import type { OrchestratorTool } from './types.js';

/**
 * `skill.read` — load a skill's full instructions into the model context.
 *
 * Agents see installed skills listed in `<available_skills>` in the system
 * prompt. When the agent decides a skill is relevant it calls `skill.read`
 * with the skill's `name` (its `commandName`) to retrieve the rendered
 * `<loaded_skill>` block containing the complete SKILL.md body.
 *
 * The tool is read-only and baseline-available (no approval required).
 */

const schema = z.object({
  name: z
    .string()
    .min(1)
    .describe('Name exactly as listed in <available_skills>.'),
  arguments: z
    .string()
    .optional()
    .describe('Text to pass to the skill.'),
});

export const skillReadTool: OrchestratorTool<typeof schema> = {
  id: 'skill.read',
  schema,

  toInvocation: (args) => ({
    action: 'read',
    resourceType: 'skill',
    input: { name: args.name, arguments: args.arguments ?? '' },
  }),

  async execute({ invocation, repo }) {
    const { name, arguments: argumentsText = '' } = invocation.input as {
      name: string;
      arguments?: string;
    };

    const skills = repo.listOrganizationSkillInstalls?.(invocation.organizationId) ?? [];
    const skill = skills.find((s) => s.commandName === name);

    if (!skill) {
      // A person can still name a skill that is hidden here, with `@skill:<name>` in a message.
      const available = skills.filter((s) => !s.disableModelInvocation).map((s) => s.commandName).join(', ');
      return {
        error: `Skill "${name}" not found. Check installed skills in Settings → Tools → Plugins.`,
        available_skills: available || 'none',
      };
    }

    return (
      loadSkill(repo, skill, argumentsText) ?? {
        error: `The file of skill "${name}" is missing: ${skill.skillPath}. A person can install the plugin again in Settings → Tools → Plugins.`,
      }
    );
  },
};
