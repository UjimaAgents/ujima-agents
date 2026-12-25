import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveWorkspacePath } from '@ujima/shared/workspace';
import { RoleConfigSchema, type RoleConfig, type RolePreset } from './schemas.js';
import { getSkillInstructions } from './skills.js';
import { normalizeProviderKey } from './providers.js';

function toTitle(name: string): string {
  return name
    .split(/[-_\s]+/g)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

export interface RoleIndustryPreset extends RolePreset {
  industry: string;
  key: string;
}

export interface RoleIndustryCatalog {
  industry: string;
  presets: RoleIndustryPreset[];
}

const STARTER_ROLES = [
  'frontend-engineer',
  'backend-engineer',
  'pm',
  'code-reviewer',
  'engineering-manager',
  'qa-engineer',
];

/** Each role prompt is `roles/<industry>/<name>.md`. A release copies the folder beside the daemon. */
function rolesDirectory(): string {
  const candidates = [
    join(__dirname, '..', 'roles'), // this package, from src or dist
    join(__dirname, 'roles'), // packaged daemon
    join(__dirname, 'runtime', 'api', 'roles'), // packaged CLI
  ];
  const directory = candidates.find((candidate) => existsSync(candidate));
  if (!directory) throw new Error(`Role prompts not found. Searched: ${candidates.join(', ')}`);
  return directory;
}

function readRolePreset(industry: string, file: string): RoleIndustryPreset {
  const text = readFileSync(join(rolesDirectory(), industry, file), 'utf8').replace(/\r\n/g, '\n');
  const [, title, description, instructions] =
    /^---\ntitle: (.+)\ndescription: (.+)\n---\n([\s\S]+)$/.exec(text) ?? [];
  if (!title || !description || !instructions) {
    throw new Error(`Role prompt ${industry}/${file} needs a title, a description and a prompt.`);
  }
  const name = file.slice(0, -'.md'.length);
  return {
    industry,
    key: name.replace(/-(.)/g, (_, letter: string) => letter.toUpperCase()),
    name,
    title: JSON.parse(title) as string,
    description: JSON.parse(description) as string,
    instructions: instructions.trim(),
    workspaceScopes: ['.'],
    tools: [],
    channels: ['general'],
    skills: [],
  };
}

let roleLibrary: RoleIndustryCatalog[] | undefined;

export function listRoleIndustries(): RoleIndustryCatalog[] {
  roleLibrary ??= readdirSync(rolesDirectory())
    .sort()
    .map((industry) => ({
      industry,
      presets: readdirSync(join(rolesDirectory(), industry))
        .sort()
        .map((file) => readRolePreset(industry, file)),
    }));
  return roleLibrary;
}

export function getRolePreset(name: string): RolePreset | undefined {
  return listRoleIndustries()
    .flatMap((group) => group.presets)
    .find((preset) => preset.key === name || preset.name === name);
}

export function listStarterRolePresets(): RolePreset[] {
  return STARTER_ROLES.flatMap((name) => getRolePreset(name) ?? []);
}

export function createRoleFromPreset(
  name: string,
  overrides: Partial<RoleConfig> = {},
): RoleConfig {
  const preset = getRolePreset(name);
  if (!preset) {
    throw new Error(`Unknown role preset "${name}"`);
  }

  return defineRole({
    ...preset,
    ...overrides,
    id: overrides.id ?? preset.name,
    kind: overrides.kind ?? 'agent',
  });
}

export function defineRole(role: unknown): RoleConfig {
  const input = isRecord(role) ? role : {};
  const parsed: RoleConfig = RoleConfigSchema.parse({
    ...input,
    title:
      typeof input.title === 'string'
        ? input.title
        : toTitle(typeof input.name === 'string' ? input.name : ''),
    description: typeof input.description === 'string' ? input.description : '',
    kind: typeof input.kind === 'string' ? input.kind : 'agent',
  });

  return {
    ...parsed,
    provider: parsed.provider ? normalizeProviderKey(parsed.provider) : undefined,
  };
}

export function normalizeRoles(roles: unknown[] = [], workspaceRoot: string): RoleConfig[] {
  return roles.map((role) => {
    const parsed = defineRole(role);
    const skillInstructions = getSkillInstructions(parsed);
    const instructions = skillInstructions
      ? `${parsed.instructions}${skillInstructions}`
      : parsed.instructions;

    return {
      ...parsed,
      instructions,
      workspaceScopes: parsed.workspaceScopes.map((scope) =>
        resolveWorkspacePath(workspaceRoot, scope),
      ),
    };
  });
}
