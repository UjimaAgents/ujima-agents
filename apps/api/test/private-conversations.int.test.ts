import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Repository, createBufferLogger, createRuntimeHost, type RuntimeHost } from '@ujima/runtime-core';
import { AuthService, createApiServices, createTeamStore } from '@ujima/orchestrator';
import { MemberSchema, OrganizationSchema, getDirectMessageThreadId, type SocketEventName } from '@ujima/shared';
import { io, type Socket } from 'socket.io-client';
import { createTransport, type Transport } from '../src/transport/server';
import type { RealtimeService } from '../src/transport/realtime';

const TOKEN = 'a'.repeat(64);
const organizationId = 'org-1';
const createdAt = new Date().toISOString();
const annaDm = getDirectMessageThreadId('anna', 'ava');
const agentDm = getDirectMessageThreadId('ava', 'bo');

const EVENTS = ['dm:message', 'approval:requested', 'run:updated', 'run:chunk', 'channel:message'] as const;

describe('private conversations in a workspace with two people', () => {
  let homeDir: string;
  let host: RuntimeHost;
  let transport: Transport;
  let repo: Repository;
  let realtime: RealtimeService;
  const sessions: Record<string, string> = {};
  const sockets: Socket[] = [];

  beforeAll(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'ujima-private-'));
    host = await createRuntimeHost({ homeDir, logger: createBufferLogger() });
    repo = new Repository(host.db.raw);
    // Counts the default skills as installed. Without this, start-up clones them from GitHub.
    Object.assign(repo, { getPluginInstallBySourceUrl: () => ({}) });
    repo.saveOrganization(
      OrganizationSchema.parse({
        id: organizationId,
        name: 'Two people',
        workspace: { root: homeDir, roleScopes: {} },
        organizationChart: { reportsTo: {} },
      }),
    );
    const auth = new AuthService(repo);
    for (const [id, kind] of [['anna', 'human'], ['ben', 'human'], ['ava', 'agent'], ['bo', 'agent']] as const) {
      repo.saveMember(MemberSchema.parse({ id, organizationId, name: id, kind, roleName: 'owner' }));
      if (kind === 'human') {
        sessions[id] = auth.registerOwnerAccount({
          organizationId,
          memberId: id,
          email: `${id}@example.com`,
          password: 'password',
        }).sessionToken;
      }
    }
    for (const [threadId, memberIds] of [[annaDm, ['anna', 'ava']], [agentDm, ['ava', 'bo']]] as const) {
      repo.saveChannel({ id: threadId, organizationId, name: threadId, kind: 'dm', topic: '', memberIds: [...memberIds] });
      repo.ensureThread({
        id: threadId, organizationId, channelId: threadId, title: threadId, memberIds: [...memberIds], createdAt,
      });
      repo.saveRun({
        id: `run-${threadId}`, organizationId, agentId: 'ava', threadId, status: 'running', step: '', summary: 'secret', startedAt: createdAt,
      });
      repo.saveApproval({
        id: `approval-${threadId}`, organizationId, runId: `run-${threadId}`, threadId, requestedBy: 'ava',
        resourceType: 'shell', resourcePath: homeDir, action: 'execute', status: 'pending', reason: 'secret', createdAt,
      });
    }

    transport = createTransport({
      host,
      token: TOKEN,
      logger: createBufferLogger(),
      bindHost: '127.0.0.1',
      port: 0,
      apiServices: {
        repo,
        buildServices: (service) => {
          realtime = service;
          return createApiServices({
            repo,
            teamStore: createTeamStore(),
            workspaces: host.workspaces,
            realtime,
            permissions: host.permissions,
            buildPermissionContext: () => ({}),
          });
        },
      },
    });
    await transport.listen();
  }, 20_000);

  afterAll(async () => {
    sockets.forEach((socket) => socket.disconnect());
    await transport.close();
    await host.shutdown();
    await rm(homeDir, { recursive: true, force: true });
  });

  /** Subscribes as the web server does for one browser. */
  async function watch(memberId: string, threadId?: string) {
    const socket = io(transport.url, {
      path: '/events', transports: ['websocket'], auth: { token: TOKEN }, reconnection: false,
    });
    sockets.push(socket);
    const events: SocketEventName[] = [];
    for (const event of EVENTS) socket.on(event, () => events.push(event));
    await socket.emitWithAck('subscribe', { organizationId, memberId, threadId });
    return {
      events,
      /** Everything sent before this has arrived: messages keep their order. */
      settled: () => new Promise((resolve) => socket.on('channel:message', resolve)),
    };
  }

  function emitAll(threadId: string) {
    const message = {
      id: 'm-1', organizationId, threadId, channelId: threadId, senderId: 'ava', senderKind: 'agent', kind: 'agent',
      content: 'secret', createdAt,
    };
    realtime.emit('dm:message', { organizationId, message });
    realtime.emit('approval:requested', { organizationId, threadId, approval: repo.getApproval(organizationId, `approval-${threadId}`) });
    realtime.emit('run:updated', { organizationId, run: repo.getRun(organizationId, `run-${threadId}`) });
    realtime.emit('run:chunk', { organizationId, runId: 'run-1', threadId, agentId: 'ava', kind: 'text', delta: 'secret' });
    repo.saveChannel({ id: 'general', organizationId, name: 'general', kind: 'general', topic: '', memberIds: [] });
    realtime.emit('channel:message', {
      organizationId, channelId: 'general', message: { ...message, threadId: 'general', channelId: 'general' },
    });
  }

  it("sends a person's direct message, its approvals and runs to that person only", async () => {
    const [anna, annaInDm, ben] = await Promise.all([watch('anna'), watch('anna', annaDm), watch('ben')]);
    const settled = Promise.all([anna.settled(), annaInDm.settled(), ben.settled()]);
    emitAll(annaDm);
    await settled;

    expect(anna.events).toEqual(['dm:message', 'approval:requested', 'run:updated', 'channel:message']);
    expect(annaInDm.events).toEqual([...EVENTS]);
    expect(ben.events).toEqual(['channel:message']);
  });

  it('lets everybody follow a conversation between agents', async () => {
    const ben = await watch('ben');
    const settled = ben.settled();
    emitAll(agentDm);
    await settled;
    expect(ben.events).toEqual(['dm:message', 'approval:requested', 'run:updated', 'channel:message']);
  });

  it('refuses a subscription to an unknown organization', async () => {
    const socket = io(transport.url, {
      path: '/events', transports: ['websocket'], auth: { token: TOKEN }, reconnection: false,
    });
    sockets.push(socket);
    expect(await socket.emitWithAck('subscribe', { organizationId: 'org-2', memberId: 'anna' })).toEqual({
      ok: false,
      message: 'Organization not found: org-2',
    });
  });

  it('answers the same way over HTTP', async () => {
    const call = async (person: string, path: string, body?: object) => {
      const query = body ? '' : `?organizationId=${organizationId}`;
      const response = await fetch(`${transport.url}/api${path}${query}`, {
        method: body ? 'POST' : 'GET',
        headers: {
          authorization: `Bearer ${TOKEN}`,
          'x-ujima-session': sessions[person]!,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        body: body && JSON.stringify({ organizationId, ...body }),
      });
      return { status: response.status, body: await response.json() };
    };
    const ids = (rows: { id: string }[]) => rows.map((row) => row.id).sort();
    const run = `/runs/${encodeURIComponent(`run-${annaDm}`)}`;
    const both = [annaDm, agentDm];

    const bootstrap = { anna: (await call('anna', '/bootstrap')).body, ben: (await call('ben', '/bootstrap')).body };
    expect(ids(bootstrap.anna.pendingApprovals)).toEqual(both.map((id) => `approval-${id}`).sort());
    expect(ids(bootstrap.ben.pendingApprovals)).toEqual([`approval-${agentDm}`]);
    expect(ids(bootstrap.ben.activeRuns)).toEqual([`run-${agentDm}`]);

    expect(ids((await call('ben', '/approvals')).body)).toEqual([`approval-${agentDm}`]);
    expect(ids((await call('ben', '/runs')).body.data)).toEqual([`run-${agentDm}`]);
    expect((await call('anna', `/threads/${annaDm}/traces`)).status).toBe(200);
    expect((await call('ben', `/threads/${annaDm}/traces`)).status).toBe(403);
    expect((await call('anna', run)).status).toBe(200);
    expect((await call('ben', run)).status).toBe(404);
    expect((await call('ben', `${run}/jobs`)).status).toBe(404);
    expect((await call('ben', `${run}/cancel`, {})).status).toBe(404);
    expect(
      (await call('ben', `/approvals/${encodeURIComponent(`approval-${annaDm}`)}/resolve`, { resolution: 'allow_once' })).status,
    ).toBe(404);
    expect(repo.getApproval(organizationId, `approval-${annaDm}`)?.status).toBe('pending');
  });
});
