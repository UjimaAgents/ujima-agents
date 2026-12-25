import { rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiServices } from '@ujima/orchestrator';
import { createPermissionMiddleware } from '@ujima/permissions';
import { createOnboardedFixture } from './helpers/create-onboarded-fixture.js';
import { noopRealtime } from './helpers/noop-realtime.js';
import { spiritsOnboardTeam } from './helpers/onboarded-team-presets.js';

interface ModelRequest {
  messages: { role: string; content: unknown }[];
}

const tempDirs: string[] = [];
const servers: Server[] = [];

// Channel runs build their own provider client, so the model has to be faked at
// the network. Anything that is not the local server fails the test instead of
// reaching a real provider.
beforeEach(() => {
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname !== '127.0.0.1') throw new Error(`Test tried to reach ${url.hostname}`);
    return realFetch(input, init);
  });
});

afterEach(async () => {
  vi.unstubAllGlobals();
  for (const server of servers.splice(0)) {
    server.closeAllConnections();
    server.close();
  }
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

/** A local OpenAI-compatible server. `reply` returns the assistant text for one request. */
async function startModel(reply: (request: ModelRequest) => string | Promise<string>) {
  const requests: ModelRequest[] = [];
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => (raw += chunk));
    req.on('end', async () => {
      if (!req.url?.endsWith('/chat/completions')) {
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ object: 'list', data: [] }));
        return;
      }
      const request = JSON.parse(raw) as ModelRequest;
      requests.push(request);
      const text = await reply(request);
      const chunk = (delta: object, finish: string | null) =>
        `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      res.setHeader('content-type', 'text/event-stream');
      res.end(`${chunk({ role: 'assistant', content: text }, null)}${chunk({}, 'stop')}data: [DONE]\n\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { requests, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}

/** The daemon's real service wiring on top of the local model server. */
async function createTeam(
  agentNames: string[],
  reply: (request: ModelRequest) => string | Promise<string> = () => 'ok',
) {
  const model = await startModel(reply);
  const base = await createOnboardedFixture({
    providerKeys: { local: 'unused' },
    team: {
      ...spiritsOnboardTeam(agentNames),
      providers: { local: { kind: 'ollama', baseUrl: model.baseUrl, defaultModel: 'm' } },
    },
  });
  tempDirs.push(base.archiveRoot);
  const services = createApiServices({
    teamStore: base.teamStore,
    repo: base.repo,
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
          allowed_tools: [],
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
  });
  const runs = (threadId = 'general') =>
    base.repo.listThreadRuns(base.organizationId, threadId, undefined, 200).data;
  const settled = async () => {
    let seen = -1;
    for (let quiet = 0; quiet < 5; ) {
      await new Promise((resolve) => setTimeout(resolve, 20));
      const active = base.repo.listActiveRuns(base.organizationId).length;
      quiet = active === 0 && model.requests.length === seen ? quiet + 1 : 0;
      seen = model.requests.length;
    }
  };
  return { ...base, services, requests: model.requests, runs, settled };
}

const EIGHT_AGENTS = ['ava', 'ben', 'cam', 'dee', 'eli', 'fay', 'gus', 'hal'];

describe('waking agents from a channel post', () => {
  it('starts one run when a person mentions one agent of eight', async () => {
    const team = await createTeam(EIGHT_AGENTS);
    team.services.conversations.postToChannel({
      organizationId: team.organizationId,
      senderId: team.ownerId,
      channelId: 'general',
      body: '@ava fix this',
    });
    await team.settled();
    expect(team.runs().map((run) => [run.agentId, run.status])).toEqual([['ava', 'completed']]);
  });

  it('still wakes every active reader when nobody is mentioned', async () => {
    const team = await createTeam(EIGHT_AGENTS);
    team.services.conversations.postToChannel({
      organizationId: team.organizationId,
      senderId: team.ownerId,
      channelId: 'general',
      body: 'Morning everyone, any blockers?',
    });
    await team.settled();
    expect(team.runs().map((run) => run.agentId).sort()).toEqual(EIGHT_AGENTS);
  });
});
