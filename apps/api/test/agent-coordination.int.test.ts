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

/** What the fake model answers: plain text, or one tool call. */
type ModelReply = string | { tool: string; args: Record<string, unknown> };
type ReplyFn = (request: ModelRequest) => ModelReply | Promise<ModelReply>;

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

/** A local OpenAI-compatible server. */
async function startModel(reply: ReplyFn) {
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
      const answer = await reply(request);
      const delta =
        typeof answer === 'string'
          ? { role: 'assistant', content: answer }
          : {
              role: 'assistant',
              tool_calls: [
                { index: 0, id: `call-${requests.length}`, type: 'function', function: { name: answer.tool, arguments: JSON.stringify(answer.args) } },
              ],
            };
      const chunk = (delta: object, finish: string | null) =>
        `data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`;
      res.setHeader('content-type', 'text/event-stream');
      res.end(`${chunk(delta, null)}${chunk({}, typeof answer === 'string' ? 'stop' : 'tool_calls')}data: [DONE]\n\n`);
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  return { requests, baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}

/** The daemon's real service wiring on top of the local model server. */
async function createTeam(
  agentNames: string[],
  reply: ReplyFn = () => 'ok',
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
  /** A run that is busy in `threadId`, so its agent can call tools from the test. */
  const startParentRun = (agentId: string, threadId = 'general') =>
    base.repo.saveRun({
      id: `parent-${agentId}`,
      organizationId: base.organizationId,
      agentId,
      threadId,
      status: 'running',
      step: 'running',
      summary: '',
      startedAt: new Date().toISOString(),
    });
  const delegate = async (parent: { id: string; agentId: string; threadId?: string }, input: Record<string, unknown>) => {
    const result = await services.tools.invoke({
      organizationId: base.organizationId,
      runId: parent.id,
      memberId: parent.agentId,
      threadId: parent.threadId,
      toolCallId: `call-${Math.random()}`,
      toolId: 'agent.delegate',
      action: 'execute',
      resourceType: 'mcp',
      input,
    });
    return (result.output as { result: Record<string, unknown> }).result;
  };
  return { ...base, services, requests: model.requests, runs, settled, startParentRun, delegate };
}

const lastText = (request: ModelRequest) => JSON.stringify(request.messages.slice(-6));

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

describe('agent.delegate', () => {
  const task = 'Count the TODO comments';

  it('returns at once in non_blocking mode and reports the reply when the delegate is done', async () => {
    let finish!: () => void;
    const gate = new Promise<void>((resolve) => (finish = resolve));
    const team = await createTeam(['ava', 'ben'], async () => {
      await gate;
      return 'Seven TODOs.';
    });
    const parent = team.startParentRun('ava');

    const started = await team.delegate(parent, { action: 'start', target: 'ben', task, execution: 'non_blocking' });
    expect(started.status).toBe('dispatched');
    expect((await team.delegate(parent, { action: 'status', task_id: started.task_id })).status).toBe('dispatched');

    finish();
    const joined = await team.delegate(parent, { action: 'join', task_id: started.task_id, timeout_ms: 5_000 });
    expect(joined.results).toMatchObject([{ status: 'completed', reply_content: 'Seven TODOs.' }]);
    expect(await team.delegate(parent, { action: 'status', task_id: started.task_id })).toMatchObject({
      status: 'completed',
      reply_content: 'Seven TODOs.',
    });
  });

  it('reports a finished delegate and keeps follow-ups in its channel thread', async () => {
    const team = await createTeam(['ava', 'ben'], () => 'Done.');
    const parent = team.startParentRun('ava');
    const started = await team.delegate(parent, { action: 'start', target: 'ben', task, timeout_ms: 5_000 });
    expect(started.status).toBe('completed');
    expect(await team.delegate(parent, { action: 'status', task_id: started.task_id })).toMatchObject({
      status: 'completed',
      reply_content: 'Done.',
    });

    const sent = await team.delegate(parent, { action: 'send', task_id: started.task_id, message: 'Also count FIXMEs' });
    const followUp = team.repo.getMessage(team.organizationId, String(sent.messageId));
    expect(followUp?.threadId).toBe(started.thread_id);
    expect(followUp?.channelId).toBe('general');
  });

  it('runs a delegate that shares the DM thread with the agent waiting for it', async () => {
    const team = await createTeam(['ava', 'ben'], () => 'Done.');
    const { threadId } = team.services.conversations.sendDirectMessage({
      organizationId: team.organizationId,
      senderId: 'ben',
      recipientId: 'ava',
      content: 'hello',
      ignore: true,
    });
    const parent = team.startParentRun('ava', threadId);
    const result = await team.delegate(parent, { action: 'start', target: 'ben', task, timeout_ms: 5_000 });
    expect(result).toMatchObject({ status: 'completed', reply_content: 'Done.' });
  });

  it('does not fail or retire a delegate that waits for a person', async () => {
    const team = await createTeam(['ava', 'ben'], () => ({
      tool: 'question_ask',
      args: { question_text: 'Which folder?', options: ['apps (Recommended)', 'packages'] },
    }));
    const ben = team.repo.getMember(team.organizationId, 'ben')!;
    team.repo.saveMember({ ...ben, name: 'delegate:worker:ben' });
    const parent = team.startParentRun('ava');
    const result = await team.delegate(parent, { action: 'start', target: 'ben', task, timeout_ms: 5_000 });

    expect(result).toMatchObject({ status: 'waiting_for_input' });
    const message = team.repo.getMessage(team.organizationId, String(result.task_id));
    expect(message?.metadata?.delegate?.status).toBe('waiting_for_input');
    expect(team.repo.getMember(team.organizationId, 'ben')?.retiredAt).toBeFalsy();
  });

  it('hands a result back when the delegating run ends without collecting it', async () => {
    const team: Awaited<ReturnType<typeof createTeam>> = await createTeam(['ava', 'ben'], async (request) => {
      const text = lastText(request);
      if (text.includes('Delegate result from')) return 'Ben counted seven.';
      if (text.includes('<delegate_turn>')) return 'Seven TODOs.';
      if (request.messages.at(-1)?.role !== 'tool') {
        return { tool: 'agent_delegate', args: { action: 'start', target: 'ben', task, execution: 'non_blocking' } };
      }
      // Ava is still working when Ben finishes.
      await vi.waitFor(() => expect(team.repo.listActiveRuns(team.organizationId)).toHaveLength(1), 5_000);
      return 'I asked Ben.';
    });
    team.services.conversations.postToChannel({
      organizationId: team.organizationId,
      senderId: team.ownerId,
      channelId: 'general',
      body: '@ava how many TODOs?',
    });
    await vi.waitFor(
      () =>
        expect(team.runs().map((run) => [run.agentId, run.wakeReason, run.status])).toEqual([
          ['ava', 'delegate_complete', 'completed'],
          ['ava', 'mention', 'completed'],
        ]),
      8_000,
    );
  });
});
