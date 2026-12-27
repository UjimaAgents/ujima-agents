import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, normalize, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  connectorSignInKeyRef,
  createBufferLogger,
  createRuntimeHost,
  Repository,
  type RuntimeHost,
} from '@ujima/runtime-core';
import { McpServerSchema, OrganizationSchema } from '@ujima/shared';
import {
  AuthService,
  BootstrapService,
  createApiServices,
  createTeamStore,
  OnboardingService,
  TEAM_CONFIG_SETTING_KEY,
} from '@ujima/orchestrator';
import { createTransport, type Transport } from '../src/transport/server.js';

const TOKEN = 'c'.repeat(64);

describe('workspace routes', () => {
  let homeDir: string;
  let host: RuntimeHost;
  let transport: Transport;
  let baseUrl: string;
  let sessionToken: string;
  let organizationId: string;
  let repo: Repository;

  const authHeaders = () => ({
    authorization: `Bearer ${TOKEN}`,
    'content-type': 'application/json',
    'x-ujima-session': sessionToken,
  });

  beforeAll(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'ujima-workspaces-'));
    host = await createRuntimeHost({ homeDir, logger: createBufferLogger() });

    repo = new Repository(host.db.raw);
    const teamStore = createTeamStore();
    const auth = new AuthService(repo);
    const bootstrap = new BootstrapService(repo, teamStore, auth);
    const onboarding = new OnboardingService(repo, teamStore);

    transport = createTransport({
      host,
      token: TOKEN,
      logger: createBufferLogger(),
      bindHost: '127.0.0.1',
      port: 0,
      apiServices: {
        repo,
        buildServices: (realtime) =>
          createApiServices({
            repo,
            teamStore,
            workspaces: host.workspaces,
            archiveRoot: homeDir,
            realtime,
            permissions: host.permissions,
            buildPermissionContext: () => ({}),
          }),
      },
    });
    await transport.listen();
    baseUrl = transport.url;

    const onboardingResponse = await fetch(`${baseUrl}/api/onboarding`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        organizationName: 'Workspace Org',
        ownerName: 'Owner',
        ownerEmail: 'owner@workspaces.test',
        ownerPassword: 'correct horse battery staple',
        workspaceRoot: homeDir,
        providerKeys: { openai: 'test-key' },
        team: {
          channels: [{ name: 'general', kind: 'general', topic: 'General' }],
          roles: [
            {
              name: 'frontend-engineer',
              title: 'Frontend Engineer',
              instructions: 'Build the UI',
              provider: 'openai',
              model: 'gpt-4.1',
              workspaceScopes: ['.'],
              channels: ['general'],
            },
          ],
          agents: [{ name: 'frontend-engineer', roleName: 'frontend-engineer' }],
          providers: {
            openai: {
              kind: 'openai',
            },
          },
        },
      }),
    });
    expect(onboardingResponse.status).toBe(200);
    const onboardingBody = (await onboardingResponse.json()) as {
      organization: { id: string };
      sessionToken: string;
    };
    organizationId = onboardingBody.organization.id;
    sessionToken = onboardingBody.sessionToken;
  }, 20_000);

  afterAll(async () => {
    if (transport) await transport.close();
    if (host) await host.shutdown();
    if (homeDir) {
      try {
        await rm(homeDir, { recursive: true, force: true });
      } catch {
        // Windows may keep temp dirs locked briefly after shutdown.
      }
    }
  });

  it('rejects workspace list without a session', async () => {
    const response = await fetch(`${baseUrl}/api/workspaces`, {
      headers: { authorization: `Bearer ${TOKEN}` },
    });
    expect(response.status).toBe(401);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe('ERR_UNAUTHORIZED');
  });

  it('lists accessible workspaces with organization names as labels', async () => {
    const response = await fetch(`${baseUrl}/api/workspaces`, {
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'x-ujima-session': sessionToken,
      },
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      workspaces: Array<{ id: string; label: string | null; is_current?: boolean }>;
      current_workspace_id: string | null;
    };
    expect(body.workspaces).toHaveLength(1);
    expect(body.workspaces[0]?.id).toBe(`ws_${organizationId}`);
    expect(body.workspaces[0]?.label).toBe('Workspace Org');
    expect(body.workspaces[0]?.is_current).toBe(true);
    expect(body.current_workspace_id).toBe(`ws_${organizationId}`);
  });

  it('creates a second workspace as a new starter organization and can switch to it', async () => {
    const otherHome = await mkdtemp(join(tmpdir(), 'ujima-ws-other-'));
    const staleHome = await mkdtemp(join(tmpdir(), 'ujima-ws-stale-'));
    const backupConfig = repo.getWorkspaceSetting(organizationId, TEAM_CONFIG_SETTING_KEY);
    try {
      repo.saveWorkspaceSetting(
        organizationId,
        TEAM_CONFIG_SETTING_KEY,
        JSON.stringify({
          name: 'Stale Parent Config',
          workspace: { root: homeDir, roleScopes: {} },
          roles: [
            {
              name: 'stale-role',
              title: 'Stale Role',
              instructions: 'Old workspace role.',
              workspaceScopes: [staleHome],
              tools: [],
              channels: ['general'],
            },
          ],
          agents: [{ name: 'stale-agent', roleName: 'stale-role' }],
          channels: [{ name: 'general', kind: 'general', topic: 'General' }],
          providers: { openai: { kind: 'openai' } },
        }),
      );
      repo.saveWorkspaceSetting(
        organizationId,
        'dashboard.teamOverrides',
        JSON.stringify({
          roles: [
            {
              name: 'stale-role',
              title: 'Stale Role',
              instructions: 'Old workspace role.',
              workspaceScopes: [staleHome],
              tools: [],
              channels: ['general'],
            },
          ],
          agents: [],
        }),
      );

      const createResponse = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          root_path: otherHome,
          label: 'Second Workspace',
          copy_providers: ['openai'],
        }),
      });
      expect(createResponse.status).toBe(200);
      const created = (await createResponse.json()) as {
        id: string;
        root_path: string | null;
        label: string | null;
        is_current?: boolean;
      };
      expect(created.label).toBe('Second Workspace');
      expect(created.root_path).toBe(otherHome);
      expect(created.is_current).toBe(false);

      const newOrganizationId = created.id.replace(/^ws_/, '');
      const storedTeam = repo.getWorkspaceSetting(newOrganizationId, TEAM_CONFIG_SETTING_KEY);
      expect(storedTeam).toBeTruthy();
      expect(storedTeam).not.toContain(staleHome);
      expect(normalize(storedTeam!)).toContain(normalize(otherHome));
      expect(repo.getWorkspaceSetting(newOrganizationId, 'dashboard.teamOverrides')).toBeNull();
      expect(repo.getProviderCredential(newOrganizationId, 'openai')).toBe('test-key');

      const parsedTeam = JSON.parse(storedTeam!) as { agents?: unknown[]; roles?: unknown[] };
      expect(parsedTeam.agents ?? []).toEqual([]);
      expect(parsedTeam.roles ?? []).toHaveLength(1);
      const agentMembers = repo
        .listMembers(newOrganizationId)
        .filter((member) => member.kind === 'agent' && !member.retiredAt);
      expect(agentMembers).toHaveLength(0);
      const ownerMember = repo
        .listMembers(newOrganizationId)
        .find((member) => member.kind === 'human' && member.roleName === 'owner');
      expect(ownerMember?.id).toBe('owner');

      const listResponse = await fetch(`${baseUrl}/api/workspaces`, {
        headers: {
          authorization: `Bearer ${TOKEN}`,
          'x-ujima-session': sessionToken,
        },
      });
      expect(listResponse.status).toBe(200);
      const listed = (await listResponse.json()) as {
        workspaces: Array<{ id: string; label: string | null; is_current?: boolean }>;
      };
      expect(listed.workspaces).toHaveLength(2);
      expect(listed.workspaces).toContainEqual(
        expect.objectContaining({
          id: created.id,
          label: 'Second Workspace',
          is_current: false,
        }),
      );

      const switchResponse = await fetch(`${baseUrl}/api/auth/switch-org`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ organizationId: newOrganizationId }),
      });
      expect(switchResponse.status).toBe(200);
      const switched = (await switchResponse.json()) as { sessionToken: string };
      sessionToken = switched.sessionToken;

      const bootstrapResponse = await fetch(`${baseUrl}/api/bootstrap`, {
        headers: {
          authorization: `Bearer ${TOKEN}`,
          'x-ujima-session': switched.sessionToken,
        },
      });
      expect(bootstrapResponse.status).toBe(200);
      const bootstrapBody = (await bootstrapResponse.json()) as {
        organization: { id: string; name: string } | null;
        team: { workspaceRoot: string } | null;
      };
      expect(bootstrapBody.organization?.id).toBe(newOrganizationId);
      expect(bootstrapBody.organization?.name).toBe('Second Workspace');
      expect(bootstrapBody.team?.workspaceRoot).toBe(otherHome);

      const restoreResponse = await fetch(`${baseUrl}/api/auth/switch-org`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({ organizationId }),
      });
      expect(restoreResponse.status).toBe(200);
      const restored = (await restoreResponse.json()) as { sessionToken: string };
      sessionToken = restored.sessionToken;
    } finally {
      await rm(otherHome, { recursive: true, force: true });
      await rm(staleHome, { recursive: true, force: true });
      if (backupConfig) repo.saveWorkspaceSetting(organizationId, TEAM_CONFIG_SETTING_KEY, backupConfig);
    }
  });

  it('duplicates a workspace with agents and provider configuration', async () => {
    const duplicateHome = await mkdtemp(join(tmpdir(), 'ujima-ws-duplicate-'));
    try {
      const edited = await fetch(`${baseUrl}/api/orgs/${organizationId}/members/frontend-engineer`, {
        method: 'PATCH',
        headers: authHeaders(),
        body: JSON.stringify({
          name: 'frontend-engineer',
          roleName: 'frontend-engineer',
          personalityName: 'direct',
          role: {
            name: 'frontend-engineer',
            title: 'Frontend Engineer',
            instructions: 'Build the product.',
            provider: 'openai',
            withheldTools: ['shell'],
          },
        }),
      });
      expect(edited.status).toBe(200);

      const response = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          source_workspace_id: `ws_${organizationId}`,
          root_path: duplicateHome,
          label: 'Duplicated Workspace',
          copy_options: {
            provider_keys: ['openai'],
            provider_configs: true,
            agents: true,
            roles: true,
            channels: true,
            tools: false,
            policies: false,
            org_chart: true,
          },
        }),
      });

      expect(response.status).toBe(200);
      const created = (await response.json()) as { id: string; label: string | null };
      expect(created.label).toBe('Duplicated Workspace');

      const duplicatedOrganizationId = created.id.replace(/^ws_/, '');
      const storedTeam = repo.getWorkspaceSetting(duplicatedOrganizationId, TEAM_CONFIG_SETTING_KEY);
      expect(storedTeam).toBeTruthy();
      const parsedTeam = JSON.parse(storedTeam!) as {
        agents?: Array<{ name?: string; roleName?: string }>;
        providers?: Record<string, unknown>;
        roles?: Array<{ name?: string; provider?: string; withheldTools?: string[] }>;
      };

      expect(parsedTeam.roles?.find((role) => role.name === 'frontend-engineer')?.withheldTools).toEqual(['shell']);
      expect(parsedTeam.providers?.openai).toBeTruthy();
      expect(parsedTeam.roles?.some((role) => role.name === 'frontend-engineer' && role.provider === 'openai')).toBe(true);
      expect(parsedTeam.agents?.some((agent) => agent.name === 'frontend-engineer')).toBe(true);
      expect(repo.getProviderCredential(duplicatedOrganizationId, 'openai')).toBe('test-key');
      expect(repo.getMember(duplicatedOrganizationId, 'frontend-engineer')?.kind).toBe('agent');
    } finally {
      await rm(duplicateHome, { recursive: true, force: true });
    }
  });

  it('allows creating the same project folder again after delete', async () => {
    const recreateHome = await mkdtemp(join(tmpdir(), 'ujima-ws-recreate-'));
    try {
      const createResponse = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          root_path: recreateHome,
          label: 'Recreate Workspace',
        }),
      });
      expect(createResponse.status).toBe(200);
      const created = (await createResponse.json()) as { id: string };
      const createdOrgId = created.id.replace(/^ws_/, '');

      // What the workspace leaves behind in the database, the secret store, and the home folder.
      const now = new Date().toISOString();
      repo.saveProviderCredential(createdOrgId, 'openai', 'secret-key');
      const envKeyRef = repo.writeSecret('{"TOKEN":"secret"}');
      repo.saveMcpServer(McpServerSchema.parse({
        id: 'connector-1', organizationId: createdOrgId, name: 'files', transport: 'stdio', command: 'x', args: [],
        envKeyRef, status: 'active', createdBy: 'owner', createdAt: now, updatedAt: now,
      }));
      const signInKeyRef = repo.writeSecret('{"accessToken":"secret"}', connectorSignInKeyRef('connector-1'));
      repo.saveWorkflowDefinition({
        id: 'flow', organizationId: createdOrgId, name: 'Flow', description: '', nodes: [], edges: [],
        version: 1, createdBy: 'owner', createdAt: now, updatedAt: now,
      });
      repo.saveWorkflowRun({
        id: 'flow-run', organizationId: createdOrgId, name: 'Flow', graphSnapshot: '{}', graphSha256: '', status: 'running',
        initiatedBy: 'owner', channelId: 'general', threadId: 'general', createdAt: now, updatedAt: now,
      });
      repo.saveWorkflowNodeRun({ id: 'node-run', workflowRunId: 'flow-run', nodeId: 'a', attempt: 1, kind: 'agent', status: 'running' });
      const rowsLeft = () =>
        (host.db.raw.prepare(
          "SELECT m.name FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name = 'organization_id'",
        ).all() as { name: string }[])
          .map(({ name }) => name)
          .filter((name) => host.db.raw.prepare(`SELECT 1 FROM ${name} WHERE organization_id = ?`).get(createdOrgId));
      expect(rowsLeft()).toEqual(expect.arrayContaining(['mcp_servers', 'provider_credentials', 'workflow_definitions']));
      vi.stubEnv('UJIMA_HOME', homeDir);
      const clone = join(homeDir, 'plugins', 'cache', 'tools-1');
      const folders = [...[createdOrgId, join('agent-generated', createdOrgId)].map((name) => join(homeDir, 'attachments', name)), clone];
      repo.savePluginInstall({
        id: 'plugin-1', organizationId: createdOrgId, pluginId: 'tools', pluginName: 'tools', version: '1', sourceUrl: 'x',
        localPath: join(clone, 'skills'), status: 'installed', createdBy: 'owner', createdAt: now, updatedAt: now,
      });
      for (const folder of folders) await mkdir(folder, { recursive: true });

      const deleteResponse = await fetch(
        `${baseUrl}/api/workspaces/${encodeURIComponent(created.id)}`,
        {
          method: 'DELETE',
          headers: {
            authorization: `Bearer ${TOKEN}`,
            'x-ujima-session': sessionToken,
          },
        },
      );
      expect(deleteResponse.status).toBe(200);
      expect(repo.getOrganization(createdOrgId)).toBeNull();
      expect(rowsLeft()).toEqual([]);
      expect([envKeyRef, signInKeyRef].map((keyRef) => repo.readSecret(keyRef))).toEqual([null, null]);
      expect(folders.filter((folder) => existsSync(folder))).toEqual([]);

      const recreateResponse = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          root_path: recreateHome,
          label: 'Recreate Workspace Again',
        }),
      });
      expect(recreateResponse.status).toBe(200);
      const recreated = (await recreateResponse.json()) as {
        id: string;
        root_path: string | null;
        label: string | null;
      };
      expect(recreated.root_path).toBe(recreateHome);
      expect(recreated.label).toBe('Recreate Workspace Again');
      const recreatedOrgId = recreated.id.replace(/^ws_/, '');
      expect(repo.getProviderCredential(recreatedOrgId, 'openai')).toBeNull();
    } finally {
      vi.unstubAllEnvs();
      await rm(recreateHome, { recursive: true, force: true });
    }
  });

  it('reclaims orphan organizations at the same path when creating a workspace', async () => {
    const orphanHome = await mkdtemp(join(tmpdir(), 'ujima-ws-orphan-'));
    try {
      const orphanOrgId = randomUUID();
      repo.saveOrganization(
        OrganizationSchema.parse({
          id: orphanOrgId,
          name: 'Zombie Workspace',
          workspace: { root: orphanHome, roleScopes: {} },
          organizationChart: { reportsTo: {} },
        }),
      );
      host.workspaces.create({
        id: `ws_orphan_${randomUUID().slice(0, 8)}`,
        root_path: resolve(orphanHome),
        label: 'Orphan catalog row',
      });
      expect(
        repo.listOrganizationsWithSignIn().some((org) => org.id === orphanOrgId),
      ).toBe(false);

      const createResponse = await fetch(`${baseUrl}/api/workspaces`, {
        method: 'POST',
        headers: authHeaders(),
        body: JSON.stringify({
          root_path: orphanHome,
          label: 'Reclaimed Workspace',
        }),
      });
      expect(createResponse.status).toBe(200);
      expect(repo.getOrganization(orphanOrgId)).toBeNull();
      const created = (await createResponse.json()) as { id: string; label: string | null };
      expect(created.label).toBe('Reclaimed Workspace');
    } finally {
      await rm(orphanHome, { recursive: true, force: true });
    }
  });
});
