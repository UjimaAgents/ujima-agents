import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LanguageModel } from 'ai';
import type { Message } from '@ujima/shared';
import { openDatabase } from '@ujima/context-store';
import { ConfigSyncService, createApiServices, createTeamStore, type ApiServices } from '@ujima/orchestrator';
import { createPermissionMiddleware } from '@ujima/permissions';
import { Repository } from '@ujima/runtime-core';
import { createOnboardedFixture } from './create-onboarded-fixture.js';
import { noopRealtime } from './noop-realtime.js';
import { FRONTEND_CHANNELS, FRONTEND_ENGINEER_ROLE } from './onboarded-team-presets.js';

export type AgentModels = Record<string, LanguageModel>;

export interface ServiceStack {
  services: ApiServices;
  repo: Repository;
  root: string;
  organizationId: string;
  ownerId: string;
  /** Posts to #general as the owner, which wakes every agent in the channel. */
  say(body: string): Message;
  /** Sends a direct message as the owner, which wakes only that agent. */
  dm(agentId: string, body: string): Message;
  /** Opens the same database again with fresh services, as a new process would. */
  restart(models: AgentModels, beforeServices?: (repo: Repository) => void): ServiceStack;
}

/** The production service graph on a database file, with scripted models in place of providers. */
export async function createServiceStack(models: AgentModels): Promise<ServiceStack> {
  const root = await mkdtemp(join(tmpdir(), 'ujima-stack-'));
  const base = await createOnboardedFixture({
    archiveRoot: root,
    dbPath: join(root, 'ujima.db'),
    providerKeys: { local: 'sk-test' },
    team: {
      roles: [
        {
          ...FRONTEND_ENGINEER_ROLE,
          tools: ['filesystem', 'shell', 'channel.post', 'channel.read', 'agent.delegate', 'agent.manage'],
          channels: [...FRONTEND_ENGINEER_ROLE.channels],
          workspaceScopes: ['.'],
          provider: 'local',
          model: 'mock',
        },
      ],
      channels: FRONTEND_CHANNELS,
      // Nothing listens there, so a call that bypasses the scripted models fails at once.
      providers: { local: { kind: 'openai', defaultModel: 'mock', baseUrl: 'http://127.0.0.1:9/v1' } },
      agents: Object.keys(models).map((name) => ({ name, roleName: 'frontend-engineer', personalityName: 'direct' })),
    },
  });
  return buildStack(base.repo, base.teamStore, models, {
    root,
    organizationId: base.organizationId,
    ownerId: base.ownerId,
  });
}

function buildStack(
  repo: Repository,
  teamStore: ReturnType<typeof createTeamStore>,
  models: AgentModels,
  ids: Pick<ServiceStack, 'root' | 'organizationId' | 'ownerId'>,
): ServiceStack {
  // Counts the default skills as installed. Without this, start-up clones them from GitHub.
  Object.assign(repo, { getPluginInstallBySourceUrl: () => ({}) });
  const services = createApiServices({
    teamStore,
    repo,
    archiveRoot: ids.root,
    workspaces: { get: () => undefined },
    realtime: noopRealtime(),
    permissions: createPermissionMiddleware({}),
    buildPermissionContext: (input) => ({
      agent: {
        id: input.memberId,
        name: input.memberId,
        persona: '',
        model: '',
        mcp: input.permissionMcpId ?? input.toolId,
        permissions: {
          allowed_tools: [input.permissionToolName ?? input.toolId],
          blocked_tools: [],
          rate_limit: { max_session_tokens: 100_000 },
        },
        communication: { publishes: [], subscribes: [] },
        escalation: { conditions: [], escalate_to: 'human' },
      },
      mcp: { id: input.permissionMcpId ?? input.toolId },
      toolName: input.permissionToolName ?? input.toolId,
      args: input.input,
      taskId: input.runId,
      sessionId: input.runId,
    }),
    spiritModelResolver: ({ memberId }) => {
      const model = models[memberId];
      if (!model) throw new Error(`no scripted model for ${memberId}`);
      return model;
    },
  });
  return {
    ...ids,
    services,
    repo,
    say: (body) =>
      services.conversations.postToChannel({
        organizationId: ids.organizationId,
        senderId: ids.ownerId,
        channelId: repo.getChannel(ids.organizationId, 'general')!.id,
        body,
      }),
    dm: (agentId, body) =>
      services.conversations.sendDirectMessage({
        organizationId: ids.organizationId,
        senderId: ids.ownerId,
        recipientId: agentId,
        content: body,
      }),
    restart: (nextModels, beforeServices) => {
      const nextRepo = new Repository(openDatabase({ dbPath: join(ids.root, 'ujima.db') }));
      beforeServices?.(nextRepo);
      const nextTeamStore = createTeamStore();
      new ConfigSyncService(nextRepo, nextTeamStore).loadFromStoredConfig(ids.organizationId);
      return buildStack(nextRepo, nextTeamStore, nextModels, ids);
    },
  };
}
