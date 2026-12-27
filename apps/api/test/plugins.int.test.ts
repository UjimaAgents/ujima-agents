import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OnboardingService, PluginRegistryService, createTeamStore } from '@ujima/orchestrator';
import { createOnboardedFixture } from './helpers/create-onboarded-fixture.js';

describe('plugins', () => {
  let folder: string;
  let home: string;
  let organizationId: string;
  let repo: Awaited<ReturnType<typeof createOnboardedFixture>>['repo'];
  let registry: PluginRegistryService;

  beforeEach(async () => {
    folder = mkdtempSync(join(tmpdir(), 'ujima-plugins-'));
    home = join(folder, 'home');
    ({ repo, organizationId } = await createOnboardedFixture({ root: folder }));
    registry = new PluginRegistryService(repo, home);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(folder, { recursive: true, force: true });
  });

  /** A Git repository on this computer. A file that starts with "->" is a link. */
  function source(name: string, files: Record<string, string>): string {
    const root = join(folder, name);
    mkdirSync(root, { recursive: true });
    const git = (...args: string[]) => execFileSync('git', ['-C', root, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args]);
    git('init', '-q', '-b', 'main');
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(dirname(join(root, file)), { recursive: true });
      rmSync(join(root, file), { force: true });
      if (content.startsWith('->')) symlinkSync(content.slice(2), join(root, file));
      else writeFileSync(join(root, file), content);
    }
    git('add', '-A');
    git('commit', '-qm', 'x');
    return root;
  }

  const install = (sourceUrl: string, organization = organizationId) =>
    registry.installFromUrl({ organizationId: organization, createdBy: 'owner', sourceUrl });
  const read = (skillId: string) => registry.getSkillInvocation(organizationId, skillId).content;
  const clones = () => (existsSync(join(home, 'plugins/cache')) ? readdirSync(join(home, 'plugins/cache')) : []);

  it('installs from a branch and a commit, and replaces the old files on an update', async () => {
    const url = source('tools', { 'SKILL.md': 'First version.' });
    const [first] = (await install(`${url}#main`)).skills;
    expect(first).toMatchObject({ commandName: 'tools', description: 'First version.' });

    source('tools', { 'SKILL.md': 'Second version.' });
    const commit = execFileSync('git', ['-C', url, 'rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    expect(read((await install(`${url}#${commit}`)).skills[0]!.id)).toContain('Second version.');

    const [updated] = (await install(`${url}#main`)).skills;
    expect(read(updated!.id)).toContain('Second version.');
    expect(updated!.commandName).toBe('tools');
    expect(clones()).toHaveLength(2);
    await registry.deleteSkill(organizationId, updated!.id);
    expect(clones()).toHaveLength(1);
  });

  it('keeps the installed version when an update fails', async () => {
    const url = source('tools', { 'SKILL.md': 'First version.' });
    const [skill] = (await install(url)).skills;
    rmSync(url, { recursive: true });
    await expect(install(url)).rejects.toThrow();
    expect(read(skill!.id)).toContain('First version.');
    expect(clones()).toHaveLength(1);
  });

  it('keeps plugins with similar addresses apart, also when they install at the same time', async () => {
    const urls = [source('a/b-c', { 'SKILL.md': '---\nname: deploy\n---\nOne.' }), source('a-b/c', { 'SKILL.md': '---\nname: deploy\n---\nTwo.' })];
    const installed = await Promise.all([...urls, urls[0]!].map((url) => install(url)));
    const skills = repo.listOrganizationSkillInstalls(organizationId);
    expect(skills.map((skill) => skill.commandName).sort()).toEqual(['deploy', 'deploy-2']);
    expect(skills.map((skill) => /One|Two/.exec(read(skill.id))?.[0]).sort()).toEqual(['One', 'Two']);
    expect(installed).toHaveLength(3);
    expect(clones()).toHaveLength(2);
  });

  it('never reads a file outside the repository', async () => {
    writeFileSync(join(folder, 'private.txt'), 'top secret');
    mkdirSync(join(folder, 'outside/skills/x'), { recursive: true });
    writeFileSync(join(folder, 'outside/skills/x/SKILL.md'), 'top secret');
    const secret = join(folder, 'private.txt');
    const marketplace = (path: string) => JSON.stringify({ plugins: [{ name: 'p', source: path }] });

    for (const files of [
      { 'SKILL.md': `->${secret}` },
      { 'skills/helper/SKILL.md': `->${secret}` },
      { skills: `->${join(folder, 'outside/skills')}` },
      { '.claude-plugin/plugin.json': JSON.stringify({ name: 'p', skills: '../../../../outside/skills' }) },
      { '.claude-plugin/marketplace.json': marketplace('./../../../../outside') },
      { '.claude-plugin/marketplace.json': marketplace('./out'), out: `->${join(folder, 'outside')}` },
    ] as Record<string, string>[]) {
      const url = source(`evil-${Math.random()}`, files);
      await expect(install(url), JSON.stringify(files)).rejects.toThrow(/skill/i);
    }
    // A GitHub address can name a folder, and that folder can be a link too.
    const url = source('linked', { skills: `->${join(folder, 'outside/skills')}`, 'fine/SKILL.md': 'Fine.' });
    vi.stubEnv('GIT_CONFIG_COUNT', '1');
    vi.stubEnv('GIT_CONFIG_KEY_0', `url.${url}.insteadOf`);
    vi.stubEnv('GIT_CONFIG_VALUE_0', 'https://github.com/acme/linked.git');
    await expect(install('https://github.com/acme/linked/tree/main/skills/x')).rejects.toThrow(/skill/i);
    expect(clones()).toEqual([]);
    expect((await install('https://github.com/acme/linked/tree/main/fine')).skills).toMatchObject([{ commandName: 'fine' }]);

    // Also when the file becomes a link after the install.
    const { plugin, skills } = await install(source('good', { 'SKILL.md': 'Fine.' }));
    rmSync(join(plugin.localPath, 'SKILL.md'));
    symlinkSync(secret, join(plugin.localPath, 'SKILL.md'));
    expect(() => read(skills[0]!.id)).toThrow(/not found/);
  });

  it('installs all plugins of a marketplace', async () => {
    const url = source('market', {
      '.claude-plugin/marketplace.json': JSON.stringify({ plugins: [{ name: 'a', source: './plugins/a' }, { name: 'b', source: './plugins/b' }] }),
      'plugins/a/skills/one/SKILL.md': 'One.',
      'plugins/b/skills/two/SKILL.md': 'Two.',
    });
    const { skills } = await install(url);
    expect(skills.map((skill) => skill.commandName)).toEqual(['one', 'two']);
    await registry.deleteSkill(organizationId, skills[0]!.id);
    expect(read(skills[1]!.id)).toContain('Two.');
  });

  it('stores nothing for a workspace that was deleted during the download', async () => {
    const pending = install(source('tools', { 'SKILL.md': 'x' }));
    repo.deleteOrganizationData(organizationId);
    await expect(pending).rejects.toThrow(/Workspace not found/);
    expect(repo.listPluginInstalls(organizationId)).toEqual([]);
    expect(clones()).toEqual([]);
  });

  it('does not pass an address or a branch to Git as an option', async () => {
    const url = source('tools', { 'SKILL.md': 'x' });
    const proof = join(folder, 'proof');
    await expect(install(`${url}#--upload-pack=touch ${proof};git-upload-pack`)).rejects.toThrow(/must not start/);
    await expect(install(`--upload-pack=touch ${proof}`)).rejects.toThrow();
    expect(existsSync(proof)).toBe(false);
  });

  it('brings the skill for Mac apps where agents can use them, without a download', async () => {
    const onboarding = new OnboardingService(repo, createTeamStore(), registry);
    // Nothing is downloaded in this test.
    const own = 'ujima:computer';
    const { listOrganizationSkillInstalls: list } = repo;
    const save = vi.spyOn(registry, 'installFromUrl').mockImplementation(async (input) => {
      if (input.sourceUrl !== own) throw new Error('offline');
      return PluginRegistryService.prototype.installFromUrl.call(registry, input);
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    vi.stubEnv('UJIMA_COMPUTER_BIN_PATH', process.execPath);
    await onboarding.seedDefaultSkills(organizationId, 'owner');
    const [skill] = list(organizationId);
    expect(skill).toMatchObject({ commandName: 'computer', skillName: 'computer', disableModelInvocation: false });
    // An update of Ujima brings a new text also to a team that has the skill already.
    writeFileSync(join(home, 'plugins/cache', clones()[0]!, 'SKILL.md'), 'Old text.');
    expect(read(skill!.id)).toContain('Use the `computer` tool');

    await registry.deleteSkill(organizationId, skill!.id);
    await onboarding.seedDefaultSkills(organizationId, 'owner');
    expect(list(organizationId)).toEqual([]);
    save.mockRestore();
  });

  it('does not bring back a default skill that a person removed', async () => {
    const requested: string[] = [];
    const url = source('tools', { 'SKILL.md': 'x' });
    const offline = {
      installFromUrl: async (input: { sourceUrl: string }) => {
        requested.push(input.sourceUrl);
        return install(url);
      },
    } as unknown as PluginRegistryService;
    const onboarding = new OnboardingService(repo, createTeamStore(), offline);
    await onboarding.seedDefaultSkills(organizationId, 'owner');
    expect(requested.length).toBeGreaterThan(0);
    for (const skill of repo.listOrganizationSkillInstalls(organizationId)) await registry.deleteSkill(organizationId, skill.id);
    requested.length = 0;
    await onboarding.seedDefaultSkills(organizationId, 'owner');
    expect(requested).toEqual([]);
  });
});
