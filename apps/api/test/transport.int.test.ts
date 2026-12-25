import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntimeHost, createBufferLogger, type RuntimeHost } from '@ujima/runtime-core';
import { Repository } from '@ujima/runtime-core';
import { createApiServices, createTeamStore } from '@ujima/orchestrator';
import { io, type Socket } from 'socket.io-client';
import { createTransport, type Transport } from '../src/transport/server';
import type { RealtimeService } from '../src/transport/realtime';
import type { ScheduledJob } from '@ujima/shared';

const TOKEN = 'a'.repeat(64);

describe('transport (in-process)', () => {
  let homeDir: string;
  let host: RuntimeHost;
  let transport: Transport;
  let baseUrl: string;
  let sessionToken: string;
  let organizationId: string;
  let realtime: RealtimeService;

  beforeAll(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'ujima-transport-'));
    host = await createRuntimeHost({ homeDir, logger: createBufferLogger() });
    const apiRepo = new Repository(host.db.raw);
    const teamStore = createTeamStore();

    transport = createTransport({
      host,
      token: TOKEN,
      logger: createBufferLogger(),
      bindHost: '127.0.0.1',
      port: 0,
      apiServices: {
        repo: apiRepo,
        buildServices: (service) => {
          realtime = service;
          return createApiServices({
            repo: apiRepo,
            teamStore,
            workspaces: host.workspaces,
            realtime,
            permissions: host.permissions,
            buildPermissionContext: () => ({}),
          });
        },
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
        organizationName: 'Transport Org',
        ownerName: 'Owner',
        ownerEmail: 'owner@transport.test',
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
          providers: { openai: { kind: 'openai' } },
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
    await transport.close();
    await host.shutdown();
    await rm(homeDir, { recursive: true, force: true });
  });

  it('refuses non-loopback bind without TLS', () => {
    expect(() =>
      createTransport({
        host,
        token: TOKEN,
        logger: createBufferLogger(),
        bindHost: '0.0.0.0',
        port: 0,
      }),
    ).toThrow(/non-loopback/);
  });

  it('rejects requests without a bearer token', async () => {
    const res = await fetch(`${baseUrl}/api/workspaces`);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { code: string };
    expect(body.code).toBe('ERR_UNAUTHORIZED');
  });

  it('rejects requests with a wrong bearer token', async () => {
    const res = await fetch(`${baseUrl}/api/workspaces`, { headers: { authorization: 'Bearer nope' } });
    expect(res.status).toBe(401);
  });

  it('answers a request it cannot accept with 400 and names the wrong field', async () => {
    const send = async (path: string, body: string) => {
      const res = await fetch(`${baseUrl}/api${path}`, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${TOKEN}`,
          'x-ujima-session': sessionToken,
          'content-type': 'application/json',
        },
        body,
      });
      return { status: res.status, body: (await res.json()) as { code: string; message: string } };
    };

    expect(await send('/schedules', '{"name":"Daily","prompt":"Report"}')).toEqual({
      status: 400,
      body: { code: 'ERR_BAD_REQUEST', message: 'cronExpression: Required' },
    });
    expect((await send('/notifications/channels', '{"provider":"pager"}')).status).toBe(400);
    expect((await send('/schedules', '{"name":')).status).toBe(400);
  });

  it('serves Codex login help for OpenAI Codex auth', async () => {
    const res = await fetch(`${baseUrl}/api/auth/openai/login`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('Codex login');
    expect(html).toContain('codex login --device-auth');
  });

  it('returns health', async () => {
    const res = await fetch(`${baseUrl}/health`);
    expect(res.status).toBe(200);
    const h = (await res.json()) as { status: string; pid: number };
    expect(h.status).toBe('ok');
    expect(h.pid).toBe(process.pid);
  });

  it('serves the role catalog endpoints', async () => {
    const headers = { authorization: `Bearer ${TOKEN}` };

    const presetsRes = await fetch(`${baseUrl}/api/roles/presets`, { headers });
    expect(presetsRes.status).toBe(200);
    const presets = (await presetsRes.json()) as { presets: Array<{ key: string; industry: string }> };
    expect(presets.presets.some((preset) => preset.key === 'frontendEngineer')).toBe(true);

    const summariesRes = await fetch(`${baseUrl}/api/roles/presets?summary=true`, { headers });
    expect(summariesRes.status).toBe(200);
    const summariesBody = await summariesRes.text();
    const summaries = JSON.parse(summariesBody) as { presets: Array<Record<string, unknown>> };
    expect(summaries.presets).toHaveLength(presets.presets.length);
    expect(summaries.presets.some((preset) => 'instructions' in preset)).toBe(false);
    // The dashboard copies this into the role. Without it, the agent has no folder.
    expect(new Set(summaries.presets.map((preset) => String(preset.workspaceScopes)))).toEqual(new Set(['.']));
    expect(Buffer.byteLength(summariesBody)).toBeLessThan(200_000);

    const presetRes = await fetch(`${baseUrl}/api/roles/presets/frontend-engineer`, { headers });
    expect(presetRes.status).toBe(200);
    expect(await presetRes.json()).toMatchObject({
      name: 'frontend-engineer',
      instructions: expect.stringMatching(/\S/),
    });
    const unknownPresetRes = await fetch(`${baseUrl}/api/roles/presets/no-such-role`, { headers });
    expect(unknownPresetRes.status).toBe(404);

    const industriesRes = await fetch(`${baseUrl}/api/roles/industries`, { headers });
    expect(industriesRes.status).toBe(200);
    const industries = (await industriesRes.json()) as {
      industries: Array<{ industry: string; presets: Array<{ key: string }> }>;
    };
    expect(industries.industries.some((group) => group.industry === 'engineering')).toBe(true);

    const engineeringRes = await fetch(`${baseUrl}/api/roles/industries/engineering`, { headers });
    expect(engineeringRes.status).toBe(200);
    const engineering = (await engineeringRes.json()) as {
      industry: string;
      presets: Array<{ key: string }>;
    };
    expect(engineering.industry).toBe('engineering');
    expect(engineering.presets.some((preset) => preset.key === 'frontendEngineer')).toBe(true);
  });

  it('lists the single workspace for the authenticated organization', async () => {
    const listRes = await fetch(`${baseUrl}/api/workspaces`, {
      headers: {
        authorization: `Bearer ${TOKEN}`,
        'x-ujima-session': sessionToken,
      },
    });
    expect(listRes.status).toBe(200);
    const list = (await listRes.json()) as {
      workspaces: Array<{ id: string; is_current?: boolean }>;
      current_workspace_id: string | null;
    };
    expect(list.workspaces.length).toBeGreaterThanOrEqual(1);
    expect(list.workspaces.every((w) => w.is_current === true)).toBe(true);
    expect(list.current_workspace_id).toBeTruthy();
  });

  it('saves a heartbeat only for an agent, and lets a person fix one that is not', async () => {
    const send = async (method: string, path: string, body: object) => {
      const response = await fetch(`${baseUrl}/api${path}`, {
        method,
        headers: {
          authorization: `Bearer ${TOKEN}`,
          'x-ujima-session': sessionToken,
          'content-type': 'application/json',
        },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as { message?: string; job: ScheduledJob } };
    };
    const repo = new Repository(host.db.raw);
    const organizationId = repo.listOrganizations()[0]!.id;
    const members = repo.listMembers(organizationId);
    const agent = members.find((member) => member.kind === 'agent')!;
    const owner = members.find((member) => member.kind === 'human')!;
    const channelId = repo.listChannels(organizationId).data.find((channel) => channel.kind === 'general')!.id;
    const heartbeat = { name: 'Check', cronExpression: '*/30 * * * *', prompt: 'Look around', channelId };

    expect((await send('POST', '/heartbeats', heartbeat)).status).toBe(400);
    const personOwned = await send('POST', '/heartbeats', { ...heartbeat, memberId: owner.id });
    expect(personOwned).toMatchObject({ status: 400, body: { message: expect.stringContaining('Choose an agent') } });
    const created = await send('POST', '/heartbeats', { ...heartbeat, memberId: agent.id });
    expect(created).toMatchObject({ status: 201, body: { job: { memberId: agent.id, status: 'active' } } });

    // Saved by an earlier version, for the person who was logged in.
    const old = { ...created.body.job, id: 'old', memberId: owner.id, status: 'paused' as const, lastError: 'Choose an agent' };
    repo.saveScheduledJob(old);
    expect((await send('PATCH', '/heartbeats/old', { status: 'active' })).status).toBe(400);
    const fixed = await send('PATCH', '/heartbeats/old', { status: 'active', memberId: agent.id });
    expect(fixed.body.job).toMatchObject({ status: 'active', memberId: agent.id });
    expect(fixed.body.job.lastError).toBeUndefined();

    // A schedule posts as its owner, so nobody may hand one to someone else.
    repo.saveScheduledJob({ ...old, id: 'schedule', type: 'schedule' });
    await send('PATCH', '/schedules/schedule', { memberId: agent.id });
    expect(repo.getScheduledJob(organizationId, 'schedule')?.memberId).toBe(owner.id);
  });

  it('searches messages only for a signed-in member of the organization', async () => {
    const search = (organizationId: string, headers: Record<string, string> = {}) =>
      fetch(`${baseUrl}/api/messages/search?${new URLSearchParams({ organizationId, query: '"50% (*' })}`, {
        headers: { authorization: `Bearer ${TOKEN}`, ...headers },
      });
    const session = { 'x-ujima-session': sessionToken };
    const bootstrap = await fetch(`${baseUrl}/api/bootstrap`, {
      headers: { authorization: `Bearer ${TOKEN}`, ...session },
    });
    const { organization } = (await bootstrap.json()) as { organization: { id: string } };

    expect((await search(organization.id)).status).toBe(401);
    expect((await search('another-org', session)).status).toBe(403);
    const found = await search(organization.id, session);
    expect(found.status).toBe(200);
    expect(await found.json()).toEqual({ messages: [] });
  });

  it('reports token use only to a signed-in member', async () => {
    const usage = (headers: Record<string, string>) =>
      fetch(`${baseUrl}/api/settings/token-usage?organizationId=another-org`, {
        headers: { authorization: `Bearer ${TOKEN}`, ...headers },
      });
    expect((await usage({})).status).toBe(401);
    expect((await usage({ 'x-ujima-session': sessionToken })).status).toBe(403);
  });

  function openSocket(token: string): Socket {
    return io(baseUrl, {
      path: '/events',
      transports: ['websocket'],
      auth: { token },
      reconnection: false,
    });
  }

  it('delivers organization events to a subscribed socket and reports a bad subscription', async () => {
    const socket = openSocket(TOKEN);
    try {
      await new Promise<void>((resolve, reject) => {
        socket.on('connect', resolve);
        socket.on('connect_error', reject);
      });
      const usage = {
        organizationId,
        runId: 'run-1',
        agentId: 'frontend-engineer',
        inputTokens: 10,
        outputTokens: 2,
      };
      const received = new Promise((resolve) => socket.on('run:tokens', resolve));
      const badRequest = new Promise((resolve) => socket.on('error', resolve));

      // Messages arrive in order, so the error reply proves the first one was handled.
      socket.emit('subscribe', { organizationId });
      socket.emit('subscribe', {});
      expect(await badRequest).toMatchObject({ code: 'ERR_BAD_REQUEST' });

      realtime.emit('run:tokens', usage);
      expect(await received).toEqual(usage);
    } finally {
      socket.disconnect();
    }
  });

  it('rejects a socket with a wrong token', async () => {
    const socket = openSocket('wrong-token');
    try {
      const error = await new Promise<Error>((resolve, reject) => {
        socket.on('connect', () => reject(new Error('connected with a wrong token')));
        socket.on('connect_error', resolve);
      });
      expect(error.message).toBe('ERR_UNAUTHORIZED');
    } finally {
      socket.disconnect();
    }
  });

  it('stops the scheduler when transport closes', async () => {
    const scheduler = {
      start: vi.fn(),
      stop: vi.fn(),
    };
    const repo = new Repository(host.db.raw);
    const schedTransport = createTransport({
      host,
      token: TOKEN,
      logger: createBufferLogger(),
      bindHost: '127.0.0.1',
      port: 0,
      apiServices: {
        repo,
        buildServices: () =>
          ({
            conversations: {},
            runs: {},
            approvals: {},
            auth: {},
            bootstrap: {},
            onboarding: {},
            settings: {},
            taskSessions: {},
            goals: {},
            spirits: {},
            activeSpirits: {},
            mcpRegistry: {},
            scheduler,
            startQueuedWakes: () => undefined,
          }) as never,
      },
    });

    await schedTransport.listen();
    schedTransport.startBackgroundServices();
    expect(scheduler.start).toHaveBeenCalledTimes(1);
    await schedTransport.close();
    expect(scheduler.stop).toHaveBeenCalledTimes(1);
  });
});
