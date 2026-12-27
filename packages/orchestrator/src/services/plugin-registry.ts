import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { basename, join, relative, sep } from 'node:path';
import { promisify } from 'node:util';
import {
  PluginInstallSchema,
  PluginManifestSchema,
  PluginSkillManifestSchema,
  SkillInstallSchema,
  type PluginInstall,
  type PluginManifest,
  type SkillInstall,
  type PluginSkillManifest,
} from '@ujima/shared';
import { isPathInsideRoot, realPathOf } from '@ujima/shared/workspace';
import { BUILT_IN_SKILLS } from './built-in-skills.js';
import type { ApiRepository } from './repository-reader.js';

const execFileAsync = promisify(execFile);
/** A large repository on a slow connection takes minutes. */
const GIT_TIMEOUT_MS = 600_000;
/** Git never waits for a password, and never waits forever for a server. */
async function git(...args: string[]): Promise<void> {
  try {
    await execFileAsync('git', args, { timeout: GIT_TIMEOUT_MS, env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
  } catch (error) {
    throw (error as { killed?: boolean }).killed ? new Error('The repository did not answer in time.') : error;
  }
}
const now = () => new Date().toISOString();

export interface PluginInstallInput {
  organizationId: string;
  createdBy: string;
  sourceUrl: string;
}

export interface SkillInvocation {
  skill: SkillInstall;
  content: string;
}

interface SkillSource {
  skillPath: string;
  fallback?: PluginSkillManifest;
}

const SKILL_COLLECTION_DIRS = ['skills', '.claude/skills', '.cursor/skills'] as const;

function slugify(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

function parseBool(value: string | undefined, fallback = false): boolean {
  if (value === undefined) return fallback;
  const normalized = value.trim().toLowerCase();
  return ['true', 'yes', '1', 'on'].includes(normalized);
}

function parseFrontmatter(source: string): { data: Record<string, string>; body: string } {
  const trimmed = source.trimStart();
  if (!trimmed.startsWith('---')) {
    return { data: {}, body: source };
  }

  const lines = trimmed.split('\n');
  if (lines.length < 3) {
    return { data: {}, body: source };
  }

  const data: Record<string, string> = {};
  let index = 1;
  for (; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line) continue;
    if (line.trim() === '---') {
      return { data, body: lines.slice(index + 1).join('\n').trimStart() };
    }
    const match = /^([A-Za-z0-9_-]+)\s*:\s*(.*)$/.exec(line);
    if (match?.[1]) {
      const key = match[1];
      const raw = match[2] ?? '';
      data[key] = raw.replace(/^['"]|['"]$/g, '').trim();
    }
  }

  return { data: {}, body: source };
}

function deriveFallbackDescription(body: string, name: string): string {
  const line = body
    .split('\n')
    .map((part) => part.trim())
    .find((part) => part.length > 0 && !part.startsWith('#'));
  return line ?? `Skill ${name}`;
}

interface ParsedPluginManifest {
  manifest: PluginManifest;
  skillsDir?: string;
}

/**
 * Reads a file of a plugin. Null when it is missing or lies outside the plugin: a downloaded repository can
 * hold links and paths that lead to private files of this computer.
 */
function readPluginFile(pluginRoot: string, file: string): string | null {
  try {
    const path = realPathOf(join(pluginRoot, file));
    if (!isPathInsideRoot(realPathOf(pluginRoot), path) || !statSync(path).isFile()) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function readPluginManifest(source: string): ParsedPluginManifest {
  const raw = JSON.parse(source) as {
    name?: string;
    description?: string;
    version?: string;
    author?: string | { name?: string };
    skills?: string | Record<string, unknown>[] | unknown;
  };
  const author =
    typeof raw.author === 'string'
      ? raw.author
      : typeof raw.author?.name === 'string'
        ? raw.author.name
        : undefined;

  let skills: PluginManifest['skills'] = [];
  let skillsDir: string | undefined;

  if (Array.isArray(raw.skills)) {
    skills = raw.skills
      .map((skill) => {
        if (!skill || typeof skill !== 'object') return null;
        const item = skill as Record<string, unknown>;
        if (typeof item.name !== 'string') return null;
        return {
          name: item.name,
          description: typeof item.description === 'string' ? item.description : item.name,
          userInvocable: item.userInvocable === true,
          disableModelInvocation: item.disableModelInvocation === true,
          metadata: {},
        };
      })
      .filter((skill): skill is NonNullable<typeof skill> => skill !== null);
  } else if (typeof raw.skills === 'string') {
    skillsDir = raw.skills.trim() || undefined;
  }

  return {
    manifest: PluginManifestSchema.parse({
      name: raw.name,
      description: raw.description ?? '',
      version: raw.version ?? '0.0.0',
      author,
      skills,
    }),
    skillsDir,
  };
}

function githubCloneUrl(url: URL): string {
  const parts = url.pathname.split('/').filter(Boolean);
  if (url.hostname === 'github.com' && parts.length >= 2) {
    return `${url.origin}/${parts[0]}/${parts[1]}.git`;
  }
  return url.toString();
}

function isRepoShorthand(value: string): boolean {
  return /^[^/]+\/[^/]+(?:@.+)?$/.test(value) && !value.includes('://');
}

function normalizeRepoUrl(sourceUrl: string): string {
  if (isRepoShorthand(sourceUrl)) {
    const [repo, ref] = sourceUrl.split('@', 2);
    return ref ? `https://github.com/${repo}.git#${ref}` : `https://github.com/${repo}.git`;
  }
  return sourceUrl;
}

function normalizeTreeSourceUrl(sourceUrl: string): { cloneUrl: string; subdir: string; ref?: string } {
  const normalized = normalizeRepoUrl(sourceUrl.trim());
  const hashIndex = normalized.indexOf('#');
  const urlWithoutHash = hashIndex >= 0 ? normalized.slice(0, hashIndex) : normalized;
  const hashRef = hashIndex >= 0 ? decodeURIComponent(normalized.slice(hashIndex + 1)) : undefined;
  const url = new URL(urlWithoutHash.startsWith('http') ? urlWithoutHash : `https://${urlWithoutHash}`);
  const parts = url.pathname.split('/').filter(Boolean);
  const treeIndex = parts.indexOf('tree');
  const blobIndex = parts.indexOf('blob');
  const segmentIndex = treeIndex >= 0 ? treeIndex : blobIndex;
  if (url.hostname === 'github.com' && parts.length >= 4 && segmentIndex >= 0) {
    const cloneUrl = `${url.origin}/${parts[0]}/${parts[1]}.git`;
    const ref = parts[segmentIndex + 1] ?? hashRef;
    const pathParts = parts.slice(segmentIndex + 2);
    // For blob (file) URLs, drop the trailing filename so we clone the directory containing it.
    const subdir = (treeIndex < 0 && blobIndex >= 0 ? pathParts.slice(0, -1) : pathParts).join('/');
    return { cloneUrl, ref, subdir };
  }
  if (url.hostname === 'github.com') {
    return { cloneUrl: githubCloneUrl(url), subdir: '', ref: hashRef };
  }
  return { cloneUrl: urlWithoutHash, subdir: '', ref: hashRef };
}

function isCommitRef(ref: string): boolean {
  return /^[0-9a-f]{7,40}$/i.test(ref);
}

async function fetchRefCheckout(cloneUrl: string, targetDir: string, ref: string): Promise<void> {
  await git('init', targetDir);
  await git('-C', targetDir, 'remote', 'add', '--', 'origin', cloneUrl);
  await git('-C', targetDir, 'fetch', '--depth', '1', '--', 'origin', ref);
  await git('-C', targetDir, 'checkout', 'FETCH_HEAD');
}

/** Returns the folder of the plugin inside the clone, and a name for a skill that has none. */
async function cloneRepository(sourceUrl: string, targetDir: string): Promise<{ root: string; name: string }> {
  const builtIn = BUILT_IN_SKILLS[sourceUrl];
  if (builtIn) {
    await writeFile(join(targetDir, 'SKILL.md'), builtIn);
    return { root: targetDir, name: sourceUrl };
  }
  const { cloneUrl, ref, subdir } = normalizeTreeSourceUrl(sourceUrl);
  // Git reads such a value as an option, and some options run a command.
  if (cloneUrl.startsWith('-') || ref?.startsWith('-')) {
    throw new Error('The repository address and the branch must not start with "-".');
  }

  if (!ref) {
    await git('clone', '--depth', '1', '--', cloneUrl, targetDir);
  } else if (isCommitRef(ref)) {
    await fetchRefCheckout(cloneUrl, targetDir, ref);
  } else {
    try {
      await git('clone', '--depth', '1', '--branch', ref, '--single-branch', '--', cloneUrl, targetDir);
    } catch {
      await fetchRefCheckout(cloneUrl, targetDir, ref);
    }
  }

  const root = join(targetDir, subdir);
  if (!isPathInsideRoot(realPathOf(targetDir), realPathOf(root))) throw new Error('No installable skill found at this path.');
  return { root, name: basename(subdir || cloneUrl, '.git') };
}

function parseSkill(raw: string, fallbackName: string, fallback?: PluginSkillManifest): PluginSkillManifest {
  const { data, body } = parseFrontmatter(raw);
  const skillName = data.name || fallback?.name || fallbackName;
  const description =
    data.description ||
    fallback?.description ||
    deriveFallbackDescription(body, skillName);
  return PluginSkillManifestSchema.parse({
    name: skillName,
    description,
    userInvocable: parseBool(data['user-invocable'], fallback?.userInvocable ?? true),
    disableModelInvocation: parseBool(
      data['disable-model-invocation'],
      fallback?.disableModelInvocation ?? false,
    ),
    metadata: fallback?.metadata ?? {},
  });
}

function toCommandName(pluginName: string, skillName: string, standalone: boolean): string {
  if (standalone) return slugify(skillName);
  return `${slugify(pluginName)}:${slugify(skillName)}`;
}

/** A skill as the agent reads it. Null when its file is gone. */
export function loadSkill(
  repo: Pick<ApiRepository, 'getPluginInstall'>,
  skill: SkillInstall,
  argumentsText = '',
): string | null {
  const plugin = repo.getPluginInstall(skill.organizationId, skill.pluginInstallId);
  // The text of a built-in skill comes from this version of Ujima, not from the one that installed it.
  const instructions = plugin && (BUILT_IN_SKILLS[plugin.sourceUrl] ?? readPluginFile(plugin.localPath, skill.skillPath));
  if (!instructions) return null;
  return [
    '<loaded_skill>',
    `  <name>${skill.commandName}</name>`,
    `  <description>${skill.description}</description>`,
    `  <location>${skill.skillPath}</location>`,
    `  <arguments>${argumentsText.trim()}</arguments>`,
    '  <instructions>',
    instructions.trim(),
    '  </instructions>',
    '</loaded_skill>',
  ].join('\n');
}

async function listSkillCollectionSources(repoRoot: string, relativeDir: string): Promise<SkillSource[]> {
  const skillDirs = await readdir(join(repoRoot, relativeDir), { withFileTypes: true }).catch(() => []);
  return skillDirs
    .filter((entry) => entry.isDirectory() && !entry.name.startsWith('.'))
    .map((entry) => ({ skillPath: join(relativeDir, entry.name, 'SKILL.md') }))
    .filter(({ skillPath }) => readPluginFile(repoRoot, skillPath) !== null);
}

function readRepoPluginManifest(repoRoot: string): ParsedPluginManifest | null {
  for (const dir of ['.codex-plugin', '.claude-plugin']) {
    const manifest = readPluginFile(repoRoot, join(dir, 'plugin.json'));
    if (manifest) return readPluginManifest(manifest);
  }
  return null;
}

interface MarketplaceEntry {
  name: string;
  pluginRoot: string;
}

function readMarketplaceLocalPlugins(repoRoot: string): MarketplaceEntry[] {
  const marketplace = readPluginFile(repoRoot, join('.claude-plugin', 'marketplace.json'));
  if (!marketplace) return [];
  const { plugins = [] } = JSON.parse(marketplace) as { plugins?: { name?: string; source?: unknown }[] };

  return plugins.flatMap(({ name, source }) => {
    if (typeof source !== 'string' || !source.startsWith('./')) return [];
    const pluginRoot = join(repoRoot, source);
    if (!isPathInsideRoot(realPathOf(repoRoot), realPathOf(pluginRoot))) return [];
    return [{ name: typeof name === 'string' ? name : source.slice(2), pluginRoot }];
  });
}

async function discoverSkillSources(repoRoot: string): Promise<{ manifest?: PluginManifest; sources: SkillSource[] }> {
  const parsed = readRepoPluginManifest(repoRoot);
  if (parsed) {
    const { manifest, skillsDir } = parsed;
    const manifestSkills = new Map(
      manifest.skills.map((skill) => [slugify(skill.name), skill] as const),
    );

    const candidateDirs = [
      ...(skillsDir ? [skillsDir] : []),
      'skills',
      ...SKILL_COLLECTION_DIRS.filter((dir) => dir !== 'skills'),
    ];

    for (const relativeDir of candidateDirs) {
      const sources = await listSkillCollectionSources(repoRoot, relativeDir);
      if (sources.length === 0) continue;
      const resolved = sources.map((source) => ({
        ...source,
        fallback: manifestSkills.get(slugify(source.skillPath.split(sep).at(-2) ?? '')),
      }));
      return { manifest, sources: resolved };
    }

    throw new Error('Plugin manifest found but no skills directory exists.');
  }

  if (readPluginFile(repoRoot, 'SKILL.md') !== null) {
    return { sources: [{ skillPath: 'SKILL.md' }] };
  }

  for (const relativeDir of SKILL_COLLECTION_DIRS) {
    const sources = await listSkillCollectionSources(repoRoot, relativeDir);
    if (sources.length > 0) {
      return { sources };
    }
  }

  // The repo root itself may be a skills-collection folder (e.g. when the user pastes
  // a tree URL pointing at a `skills/` directory, or a tarball whose top-level dirs are skills).
  const rootCollection = await listSkillCollectionSources(repoRoot, '.');
  if (rootCollection.length > 0) {
    return { sources: rootCollection };
  }

  throw new Error(
    'No installable skill found at this path.',
  );
}

interface ReadPlugin {
  pluginName: string;
  version: string;
  sourceUrl: string;
  localPath: string;
  skills: { commandName: string; skillPath: string; manifest: PluginSkillManifest }[];
}

/** Reads the plugin of a repository, or all plugins when the repository is a marketplace. */
async function readPlugins(root: string, name: string, sourceUrl: string): Promise<ReadPlugin[]> {
  try {
    return [await readPlugin(root, name, sourceUrl)];
  } catch (error) {
    const entries = readMarketplaceLocalPlugins(root);
    if (entries.length === 0) throw error;

    const plugins: ReadPlugin[] = [];
    const failures: string[] = [];
    for (const entry of entries) {
      try {
        plugins.push(await readPlugin(entry.pluginRoot, entry.name, `${sourceUrl}::${entry.name}`));
      } catch (err) {
        failures.push(`${entry.name}: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    if (plugins.length === 0) throw new Error(`Marketplace install failed: ${failures.slice(0, 3).join('; ')}`);
    return plugins;
  }
}

async function readPlugin(root: string, name: string, sourceUrl: string): Promise<ReadPlugin> {
  const { manifest, sources } = await discoverSkillSources(root);
  const skills = sources.flatMap(({ skillPath, fallback }) => {
    const raw = readPluginFile(root, skillPath);
    const folder = skillPath.split(sep).at(-2);
    return raw ? [{ skillPath, folder, manifest: parseSkill(raw, folder ?? name, fallback) }] : [];
  });
  const [first] = skills;
  if (!first) throw new Error('Skill files were found but none could be parsed.');

  const single = !manifest && skills.length === 1;
  const pluginName = manifest?.name ?? (single ? first.manifest.name : slugify(first.folder ?? name) || 'skill');
  return {
    pluginName,
    version: manifest?.version ?? '0.0.0',
    sourceUrl,
    localPath: root,
    skills: skills.map((skill) => ({
      skillPath: skill.skillPath,
      manifest: skill.manifest,
      commandName: toCommandName(pluginName, skill.manifest.name, single),
    })),
  };
}

export class PluginRegistryService {
  constructor(
    private readonly repo: ApiRepository,
    private readonly homeDir = process.env.UJIMA_HOME ?? process.cwd(),
  ) {}

  private get cacheDir(): string {
    return join(this.homeDir, 'plugins', 'cache');
  }

  /**
   * Every install gets a new folder and is stored only once all its files are read. So a failed update
   * keeps the old version, and two installs never share or replace each other's files.
   */
  async installFromUrl(input: PluginInstallInput): Promise<{ plugin: PluginInstall; skills: SkillInstall[] }> {
    await mkdir(this.cacheDir, { recursive: true });
    const cloneDir = await mkdtemp(join(this.cacheDir, `${slugify(input.sourceUrl).slice(-80)}-`));
    try {
      const { root, name } = await cloneRepository(input.sourceUrl, cloneDir);
      const plugins = await readPlugins(root, name, input.sourceUrl);
      const { installed, replaced } = this.repo.transaction(() => this.savePlugins(input, plugins));
      await this.removeUnusedClones(replaced);
      const [first] = installed;
      if (!first) throw new Error('No skills found in marketplace plugins.');
      return { plugin: first.plugin, skills: installed.flatMap((entry) => entry.skills) };
    } catch (error) {
      await rm(cloneDir, { recursive: true, force: true });
      throw error;
    }
  }

  private savePlugins(input: PluginInstallInput, plugins: readonly ReadPlugin[]) {
    const { organizationId, createdBy, sourceUrl } = input;
    // The workspace can be deleted while Git downloads.
    if (!this.repo.getOrganization(organizationId)) throw new Error('Workspace not found');
    const replaced = this.repo
      .listPluginInstalls(organizationId)
      .filter((install) => install.sourceUrl === sourceUrl || install.sourceUrl.startsWith(`${sourceUrl}::`));
    for (const install of replaced) this.repo.deletePluginInstall(organizationId, install.id);

    const commandNames = new Set(
      this.repo.listOrganizationSkillInstalls(organizationId).map((skill) => skill.commandName),
    );
    const timestamps = { createdAt: now(), updatedAt: now() };
    const installed = plugins.map(({ skills, ...details }) => {
      const plugin = this.repo.savePluginInstall(
        PluginInstallSchema.parse({
          id: randomUUID(),
          organizationId,
          pluginId: slugify(details.pluginName),
          ...details,
          status: 'installed',
          createdBy,
          ...timestamps,
        }),
      );
      return {
        plugin,
        skills: skills.map(({ commandName: wanted, skillPath, manifest }) => {
          let commandName = wanted;
          for (let n = 2; commandNames.has(commandName); n += 1) commandName = `${wanted}-${n}`;
          commandNames.add(commandName);
          return this.repo.saveOrganizationSkillInstall(
            SkillInstallSchema.parse({
              id: randomUUID(),
              organizationId,
              pluginInstallId: plugin.id,
              pluginId: plugin.pluginId,
              pluginName: plugin.pluginName,
              skillName: manifest.name,
              commandName,
              description: manifest.description,
              userInvocable: manifest.userInvocable,
              disableModelInvocation: manifest.disableModelInvocation,
              skillPath,
              ...timestamps,
            }),
          );
        }),
      };
    });
    return { installed, replaced };
  }

  /** Deletes the files of removed plugins, except for a clone that another plugin or workspace still uses. */
  async removeUnusedClones(removed: readonly PluginInstall[]): Promise<void> {
    const cloneOf = ({ localPath }: PluginInstall) => {
      if (!isPathInsideRoot(this.cacheDir, localPath)) return '';
      return relative(this.cacheDir, localPath).split(sep)[0] ?? '';
    };
    const used = new Set(
      this.repo.listOrganizations().flatMap(({ id }) => this.repo.listPluginInstalls(id)).map(cloneOf),
    );
    for (const clone of new Set(removed.map(cloneOf))) {
      if (clone && !used.has(clone)) await rm(join(this.cacheDir, clone), { recursive: true, force: true });
    }
  }

  async deleteSkill(organizationId: string, skillId: string): Promise<void> {
    const { pluginInstallId } = this.requireSkill(organizationId, skillId);
    this.repo.deleteOrganizationSkillInstall(organizationId, skillId);
    const hasRemaining = this.repo
      .listOrganizationSkillInstalls(organizationId)
      .some((item) => item.pluginInstallId === pluginInstallId);
    const plugin = this.repo.getPluginInstall(organizationId, pluginInstallId);
    if (hasRemaining || !plugin) return;
    this.repo.deletePluginInstall(organizationId, pluginInstallId);
    await this.removeUnusedClones([plugin]);
  }

  getSkillInvocation(organizationId: string, skillId: string, argumentsText = ''): SkillInvocation {
    const skill = this.requireSkill(organizationId, skillId);
    const content = loadSkill(this.repo, skill, argumentsText);
    if (!content) throw new Error('Skill file not found');
    return { skill, content };
  }

  private requireSkill(organizationId: string, skillId: string): SkillInstall {
    const skill = this.repo.getOrganizationSkillInstall(organizationId, skillId);
    if (!skill) throw new Error('Skill not found');
    return skill;
  }
}
