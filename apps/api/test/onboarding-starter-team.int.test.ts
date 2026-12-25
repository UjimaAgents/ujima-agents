import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openDatabase } from '@ujima/context-store';
import { Repository } from '@ujima/runtime-core';
import { OnboardingService, createTeamStore } from '@ujima/orchestrator';

// `ujima init` without a ujima.config.ts posts `team: {}`. The framework
// requires at least one role, so the service seeds the web wizard's
// one-agent starter team instead of failing the documented quick start.
describe('OnboardingService.onboard — empty team seeds the starter agent', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function setup() {
    const workspaceRoot = await mkdtemp(join(tmpdir(), 'ujima-onboarding-starter-'));
    tempDirs.push(workspaceRoot);
    const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
    const teamStore = createTeamStore();
    return { repo, teamStore, service: new OnboardingService(repo, teamStore), workspaceRoot };
  }

  it('creates one agent in #general reporting to the owner on the first provider', async () => {
    const { repo, teamStore, service, workspaceRoot } = await setup();
    const result = await service.onboard({
      organizationName: 'Acme',
      ownerName: 'Caleb',
      workspaceRoot,
      providerKeys: { Anthropic: 'sk-ant-test' },
      team: {},
    });

    const agents = result.members.filter((member) => member.kind === 'agent');
    const owner = result.members.find((member) => member.kind === 'human');
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({ name: 'Senior Engineer', roleName: 'senior-engineer' });

    const general = result.channels.find((channel) => channel.name === 'general');
    expect(general).toBeDefined();
    expect(repo.getChannel(result.organization.id, general!.id)?.memberIds).toContain(agents[0]!.id);

    expect(result.organization.organizationChart.reportsTo[agents[0]!.id]).toBe(owner!.id);

    const team = teamStore.getTeam(result.organization.id);
    const role = team?.getRole('senior-engineer');
    expect(role).toMatchObject({
      title: 'Software Engineer',
      provider: 'anthropic',
      model: 'claude-sonnet-4-6',
      channels: ['general'],
      workspaceScopes: [workspaceRoot],
    });
    expect(team?.getProvider('anthropic')?.kind).toBe('anthropic');
    expect(repo.getProviderCredential(result.organization.id, 'anthropic')).toBe('sk-ant-test');
  });

  it('still creates the agent when no provider key is supplied', async () => {
    const { teamStore, service, workspaceRoot } = await setup();
    const result = await service.onboard({
      organizationName: 'Acme',
      ownerName: 'Caleb',
      workspaceRoot,
      providerKeys: {},
      team: {},
    });

    expect(result.members.filter((member) => member.kind === 'agent')).toHaveLength(1);
    expect(result.channels.map((channel) => channel.name)).toContain('general');
    const role = teamStore.getTeam(result.organization.id)?.getRole('senior-engineer');
    expect(role?.provider).toBeUndefined();
  });

  it('rejects unknown provider keys with a readable error', async () => {
    const { service, workspaceRoot } = await setup();
    await expect(
      service.onboard({
        organizationName: 'Acme',
        ownerName: 'Caleb',
        workspaceRoot,
        providerKeys: { notaprovider: 'x' },
        team: {},
      }),
    ).rejects.toThrow(/Unknown provider keys: notaprovider/);
  });
});
