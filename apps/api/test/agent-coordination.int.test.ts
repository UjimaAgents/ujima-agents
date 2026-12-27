import { rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApiServices, createScheduledJobRecord } from '@ujima/orchestrator';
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
      let answer: ModelReply;
      try {
        answer = await reply(request);
      } catch (error) {
        // 400: the AI SDK does not retry it.
        res.statusCode = 400;
        res.setHeader('content-type', 'application/json');
        res.end(JSON.stringify({ error: { message: String(error) } }));
        return;
      }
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
  const realtime = noopRealtime();
  const emit = vi.spyOn(realtime, 'emit');
  const services = createApiServices({
    teamStore: base.teamStore,
    repo: base.repo,
    workspaces: { get: () => undefined },
    realtime,
    permissions: createPermissionMiddleware({}),
    buildPermissionContext: (input) => ({
      agent: {
        id: input.memberId,
        permissions: {
          allowed_tools: [],
          blocked_tools: [],
        },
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
  return { ...base, services, emit, requests: model.requests, runs, settled, startParentRun, delegate };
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

describe('message.react', () => {
  const react = (emoji: string): ModelReply => ({ tool: 'message_react', args: { emoji } });
  const thank = (team: Awaited<ReturnType<typeof createTeam>>) =>
    team.services.conversations.postToChannel({
      organizationId: team.organizationId,
      senderId: team.ownerId,
      channelId: 'general',
      body: '@ava thanks!',
    });

  it('keeps one reaction per agent when everyone is asked to laugh', async () => {
    const agents = ['ava', 'ben', 'cleo'];
    const team = await createTeam(agents, () => react('😂'));
    const posted = team.services.conversations.postToChannel({
      organizationId: team.organizationId,
      senderId: team.ownerId,
      channelId: 'general',
      body: 'everyone should laugh at my message',
    });
    await team.settled();

    const reactions = team.repo.getMessage(team.organizationId, posted.id)?.metadata?.reactions;
    expect(reactions?.map(({ memberId }) => memberId).sort()).toEqual(agents);
    expect(team.requests).toHaveLength(3);
    expect(team.emit.mock.calls.filter(([event]) => event === 'message:reaction')).toHaveLength(3);
  });

  it('answers a mention with an emoji, ends the turn and wakes nobody', async () => {
    const team = await createTeam(['ava', 'ben'], () => react('🙌'));
    const posted = thank(team);
    await team.settled();

    expect(team.runs().map((run) => [run.agentId, run.status, run.terminatingTool])).toEqual([
      ['ava', 'completed', 'message.react'],
    ]);
    expect(team.requests).toHaveLength(1);
    const visible = team.repo
      .listMessages(team.organizationId, 'general', undefined, 100)
      .data.filter((message) => !message.metadata?.traceOnly);
    expect(visible.map((message) => message.id)).toEqual([posted.id]);
    expect(visible[0].metadata?.reactions).toEqual([{ emoji: '🙌', memberId: 'ava', at: expect.any(String) }]);
    expect(team.emit.mock.calls.filter(([event]) => event === 'message:reaction')).toHaveLength(1);

    // The same emoji again is stored once, and an older copy of the message does not drop it.
    team.services.conversations.addReaction({
      organizationId: team.organizationId,
      messageId: posted.id,
      memberId: 'ava',
      emoji: '🙌',
    });
    team.repo.updateMessage(posted);
    expect(team.repo.getMessage(team.organizationId, posted.id)?.metadata?.reactions).toHaveLength(1);
    expect(team.emit.mock.calls.filter(([event]) => event === 'message:reaction')).toHaveLength(1);
  });

  it('lets the agent try again when the emoji is a word', async () => {
    let calls = 0;
    const team = await createTeam(['ava'], () => react(calls++ === 0 ? 'thanks' : '🇬🇭'));
    const posted = thank(team);
    await team.settled();

    expect(team.requests).toHaveLength(2);
    expect(lastText(team.requests[1])).toContain('exactly one emoji');
    expect(team.repo.getMessage(team.organizationId, posted.id)?.metadata?.reactions?.map((r) => r.emoji)).toEqual(['🇬🇭']);
  });
});

describe('the budget of agent-started turns', () => {
  type Team = Awaited<ReturnType<typeof createTeam>>;
  const post = (team: Team, body: string) =>
    team.services.conversations.postToChannel({
      organizationId: team.organizationId,
      senderId: team.ownerId,
      channelId: 'general',
      body,
    });
  /** Finished turns in the channel that agents started. */
  const spend = (team: Team, turns: number, from = Date.now() + 1) => {
    for (let index = 0; index < turns; index += 1) {
      team.repo.saveRun({
        ...team.startParentRun('ava'),
        id: `spent-${index}-${Math.random()}`,
        status: 'completed',
        startedAt: new Date(from + index).toISOString(),
        wakeReason: 'mention',
        byMemberId: 'ben',
      });
    }
    team.repo.saveRun({ ...team.startParentRun('ava'), status: 'completed' });
  };
  const notices = (team: Team, threadId = 'general') =>
    team.repo
      .listMessages(team.organizationId, threadId, undefined, 200)
      .data.filter((message) => message.kind === 'system' && message.content.includes('without a message from a person'));
  const handTo = (request: ModelRequest, name: string, body: string): ModelReply => ({
    tool: 'channel_reply',
    args: {
      message_id: /<source-message-id>([^<]+)/.exec(lastText(request))?.[1],
      body: `@${name} ${body}`,
      mentions: [name],
    },
  });

  it('lets a task pass through a whole team', async () => {
    const names = ['a1', 'b2', 'c3', 'd4', 'e5', 'f6', 'g7', 'h8'];
    const handedOn = new Set<string>();
    const team = await createTeam(names, (request) => {
      const agent = /You are (\w+),/.exec(JSON.stringify(request.messages[0]))![1]!;
      const next = names[names.indexOf(agent) + 1];
      // A reply also mentions the agent it answers, so most agents get a second turn.
      if (!next || handedOn.has(agent)) return 'Noted.';
      handedOn.add(agent);
      return handTo(request, next, 'my part is done, please go on');
    });
    post(team, '@a1 please start');
    await vi.waitFor(() => expect(team.runs().map((run) => run.agentId)).toContain('h8'), 20_000);
    await team.settled();
    expect(new Set(team.runs().map((run) => run.agentId))).toEqual(new Set(names));
    expect(notices(team)).toEqual([]);
  });

  it('stops agents that keep waking each other, says so once, and goes on after a human message', async () => {
    const team = await createTeam(['ava', 'ben'], (request) =>
      handTo(request, lastText(request).includes('<from>ava') ? 'ava' : 'ben', 'your turn'),
    );
    const agentStarted = () => team.runs().filter((run) => run.byMemberId === 'ava' || run.byMemberId === 'ben').length;
    spend(team, 27, Date.now() - 60_000);
    post(team, '@ava please start'); // these 27 no longer count
    spend(team, 27);
    expect(agentStarted()).toBe(54);

    await vi.waitFor(() => expect(notices(team)).toHaveLength(1), 15_000);
    await team.settled();
    expect(agentStarted()).toBe(27 + 30);
    // An agent cannot start it again, and the notice is not repeated.
    team.services.conversations.postToChannel({
      organizationId: team.organizationId,
      senderId: 'ava',
      channelId: 'general',
      body: '@ben are you there?',
    });
    await team.settled();
    expect(agentStarted()).toBe(27 + 30);
    expect(notices(team)).toHaveLength(1);

    post(team, '@ava go on');
    await vi.waitFor(() => expect(agentStarted()).toBeGreaterThan(27 + 30), 10_000);
  });

  it('also stops two agents in a DM, and a human message in any channel lets them go on', async () => {
    const thread = 'dm:ava:ben';
    const team = await createTeam(['ava', 'ben'], (request) =>
      handTo(request, lastText(request).includes('<from>ava') ? 'ava' : 'ben', 'what do you think about the next part?'),
    );
    team.services.conversations.sendDirectMessage({
      organizationId: team.organizationId,
      senderId: 'ava',
      recipientId: 'ben',
      content: 'Can you look at the release plan with me?',
    });
    await vi.waitFor(() => expect(notices(team, thread)).toHaveLength(1), 25_000);
    await team.settled();
    expect(team.runs(thread)).toHaveLength(30);

    post(team, 'I am back. @ava go on');
    team.services.conversations.sendDirectMessage({
      organizationId: team.organizationId,
      senderId: 'ava',
      recipientId: 'ben',
      content: 'Shall we go on with the plan?',
    });
    await vi.waitFor(() => expect(team.runs(thread).length).toBeGreaterThan(30), 10_000);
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

describe('scheduled jobs', () => {
  const prompt = 'Look for failed nightly builds';

  async function runJob(
    team: Awaited<ReturnType<typeof createTeam>>,
    job: { type: 'heartbeat' | 'schedule'; memberId: string },
  ) {
    const { id } = team.repo.saveScheduledJob({
      ...createScheduledJobRecord({
        organizationId: team.organizationId,
        name: 'Nightly builds',
        cronExpression: '0 9 * * *',
        prompt,
        channelId: 'general',
        ...job,
      }),
      nextRunAt: '2020-01-01T09:00:00.000Z',
    });
    const saved = () => team.repo.getScheduledJob(team.organizationId, id)!;
    team.services.scheduler.start();
    try {
      await vi.waitFor(() => expect(saved().nextRunAt).not.toBe('2020-01-01T09:00:00.000Z'));
      await team.settled();
    } finally {
      team.services.scheduler.stop();
    }
    return saved();
  }
  const visible = (team: Awaited<ReturnType<typeof createTeam>>) =>
    team.repo
      .listMessages(team.organizationId, 'general', undefined, 100)
      .data.filter((message) => !message.metadata?.traceOnly)
      .map((message) => message.content);

  it.each<[string, ModelReply]>([
    ['writes nothing', ''],
    ['closes the turn', { tool: 'message_react', args: { emoji: '👍' } }],
  ])('runs the chosen agent with the heartbeat prompt and stays silent when it %s', async (_name, reply) => {
    const team = await createTeam(['ava', 'ben'], () => reply);
    const before = visible(team);
    const job = await runJob(team, { type: 'heartbeat', memberId: 'ava' });

    expect(team.runs().map((run) => [run.agentId, run.wakeReason, run.status])).toEqual([['ava', 'heartbeat', 'completed']]);
    expect(JSON.stringify(team.requests[0])).toContain(prompt);
    expect(visible(team)).toEqual(before);
    expect(job).toMatchObject({ status: 'active', runCount: 1 });
    expect(job.lastError).toBeUndefined();
  });

  it('posts what the heartbeat found', async () => {
    const team = await createTeam(['ava'], () => 'Build 41 failed.');
    await runJob(team, { type: 'heartbeat', memberId: 'ava' });
    expect(visible(team).at(-1)).toBe('Build 41 failed.');
  });

  it('pauses a heartbeat that belongs to a person and says what to do', async () => {
    const team = await createTeam(['ava']);
    const job = await runJob(team, { type: 'heartbeat', memberId: team.ownerId });
    expect(job).toMatchObject({ status: 'paused', lastError: expect.stringContaining('Choose an agent') });
    expect(team.runs()).toEqual([]);
  });

  it('shows why a heartbeat run failed', async () => {
    const team = await createTeam(['ava'], () => {
      throw new Error('model down');
    });
    const job = await runJob(team, { type: 'heartbeat', memberId: 'ava' });
    expect(team.runs()[0]?.status).toBe('failed');
    expect(job).toMatchObject({ status: 'active', lastError: team.runs()[0]?.summary });
  });

  it("wakes the agent that owns a schedule, and only that agent", async () => {
    const team = await createTeam(['ava', 'ben'], () => 'No failed builds.');
    await runJob(team, { type: 'schedule', memberId: 'ava' });

    expect(team.runs().map((run) => [run.agentId, run.status])).toEqual([['ava', 'completed']]);
    expect(JSON.stringify(team.requests[0])).toContain(prompt);
    expect(JSON.stringify(team.requests[0])).toContain('<you-explicitly-addressed>true');
    expect(visible(team).slice(-2)).toEqual([expect.stringContaining(prompt), 'No failed builds.']);
  });
});
