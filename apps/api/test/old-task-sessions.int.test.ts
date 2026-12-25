import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase } from '@ujima/context-store';
import { MessageCardSchema, type MessageCard } from '@ujima/shared';
import { closeOrphanedActiveRuns } from '../src/orphaned-runs.js';
import { makeScriptedModel, textParts } from './helpers/mock-language-models.js';
import { createServiceStack, type AgentModels, type ServiceStack } from './helpers/service-stack.js';

const SLUG = 'fix-the-login-bug';
const WHEN = '2026-01-02T03:04:05.000Z';

/**
 * Task sessions are gone, but databases from older versions still hold their
 * rows. The rows below are what an older daemon stored for a session with two
 * agents: alice waits for an approval and bob still works.
 */
function seedOldTaskSession(stack: ServiceStack) {
  const { repo, organizationId, ownerId } = stack;
  const channelId = `task:${organizationId}:${SLUG}`;
  const sessionId = randomUUID();
  const memberIds = [ownerId, 'alice', 'bob'];
  repo.saveChannel({
    id: channelId, organizationId, name: SLUG, kind: 'task-run', topic: 'Fix the login bug', memberIds, createdAt: WHEN,
  });
  repo.setChannelMembers(organizationId, channelId, memberIds);
  repo.ensureThread({ id: channelId, organizationId, channelId, title: SLUG, memberIds, createdAt: WHEN });

  const card = (threadId: string, content: string, payload: MessageCard) =>
    repo.saveMessage({
      id: randomUUID(),
      organizationId,
      threadId,
      channelId: threadId,
      senderId: 'system',
      senderKind: 'human',
      kind: 'system',
      content,
      mentions: [],
      createdAt: WHEN,
      toolCalls: [{ toolCallId: payload.cardId, toolName: `card.${payload.kind}`, args: payload, isError: false }],
    });
  const common = () => ({ cardId: randomUUID(), taskSessionId: sessionId });
  card(channelId, 'alice, bob joined', { ...common(), kind: 'task.join', memberIds });
  card(channelId, 'The login works again.', { ...common(), kind: 'task.summary', outcome: 'completed', summary: 'The login works again.' });
  card('general', `Started #${SLUG}`, { ...common(), kind: 'task.origin-link', taskChannelId: channelId, taskSlug: SLUG });

  const command = 'echo approved >> ran.log';
  const [waitingRun, runningRun] = (['waiting_for_approval', 'running'] as const).map((status, index) =>
    repo.saveRun({
      id: randomUUID(),
      organizationId,
      agentId: ['alice', 'bob'][index]!,
      threadId: channelId,
      status,
      step: status,
      summary: `Spirit (worker) for #${SLUG}`,
      startedAt: WHEN,
    }),
  );
  const approvalId = randomUUID();
  repo.saveRunStep({
    id: randomUUID(),
    organizationId,
    runId: waitingRun!.id,
    threadId: channelId,
    agentId: 'alice',
    toolCallId: 'first',
    toolId: 'shell',
    action: 'execute',
    resourceType: 'shell',
    resourcePath: stack.root,
    input: { operation: 'execute', command, cwd: stack.root },
    output: { status: 'waiting_for_approval', approvalId },
    status: 'ok',
    createdAt: WHEN,
  });
  repo.saveApproval({
    id: approvalId,
    organizationId,
    runId: waitingRun!.id,
    threadId: channelId,
    toolCallId: 'first',
    requestedBy: 'alice',
    resourceType: 'shell',
    resourcePath: stack.root,
    action: 'execute',
    status: 'pending',
    reason: `Tool action requires approval;scope=${encodeURIComponent(`shell:${JSON.stringify({ cwd: stack.root, command })}`)}`,
    createdAt: WHEN,
  });

  const db = openDatabase({ dbPath: join(stack.root, 'ujima.db') });
  db.prepare(
    `INSERT INTO task_sessions (id, organization_id, slug, channel_id, requested_by, execution_mode, status,
       prompt, summary, team_member_ids, origin_channel_id, promotion_metadata, supervisor_turn_count, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, 'concurrent', 'running', 'Fix the login bug', '', '["alice","bob"]', 'general', '{}', 0, ?, ?)`,
  ).run(sessionId, organizationId, SLUG, channelId, ownerId, WHEN, WHEN);
  for (const run of [waitingRun!, runningRun!]) {
    db.prepare(
      `INSERT INTO spirits (id, organization_id, task_session_id, member_id, role, run_id, status, iteration, tokens_used, created_at, updated_at)
       VALUES (?, ?, ?, ?, 'worker', ?, ?, 0, 0, ?, ?)`,
    ).run(randomUUID(), organizationId, sessionId, run.agentId, run.id, run.status, WHEN, WHEN);
  }
  return {
    channelId,
    approvalId,
    waitingRunId: waitingRun!.id,
    runningRunId: runningRun!.id,
    sessionRows: () => ['task_sessions', 'spirits'].map((table) => db.prepare(`SELECT * FROM ${table}`).all()),
  };
}

describe('a database that still holds task sessions of an older version', () => {
  const roots: string[] = [];

  afterEach(async () => {
    await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  /** Seeds the old rows, then starts the services on them as a daemon does after an upgrade. */
  async function upgrade(models: Partial<AgentModels> = {}) {
    const idle = () => makeScriptedModel([]).model;
    const all = { alice: models.alice ?? idle(), bob: models.bob ?? idle() };
    const old = await createServiceStack(all);
    roots.push(old.root);
    const seeded = seedOldTaskSession(old);
    return { ...seeded, stack: old.restart(all, closeOrphanedActiveRuns) };
  }

  const repliesIn = (stack: ServiceStack, threadId: string, senderId: string) =>
    stack.repo
      .listMessages(stack.organizationId, threadId, undefined, 50)
      .data.filter((message) => message.senderId === senderId)
      .map((message) => message.content);

  it('lists and opens the old channel with its cards', async () => {
    const { stack, channelId, runningRunId } = await upgrade();
    const { conversations } = stack.services;

    expect(conversations.listChannels(stack.organizationId).data.find((channel) => channel.id === channelId)).toMatchObject({
      name: SLUG,
      kind: 'task-run',
    });
    const page = conversations.listMessages(stack.organizationId, channelId);
    const cards = page.data.map((message) => MessageCardSchema.parse(message.toolCalls[0]?.args).kind);
    expect(cards.sort()).toEqual(['task.join', 'task.summary']);
    expect(stack.repo.getRun(stack.organizationId, runningRunId)?.status).toBe('failed');
  });

  it('wakes an agent of the old session for a mention elsewhere with an ordinary run', async () => {
    const { stack } = await upgrade({ bob: makeScriptedModel([textParts('On it.')]).model });

    const message = stack.say('@bob can you look at this?');

    await vi.waitFor(() => expect(repliesIn(stack, message.threadId, 'bob')).toEqual(['On it.']), 5_000);
    const run = stack.repo
      .listRuns(stack.organizationId, undefined, 100)
      .data.find((item) => item.threadId === message.threadId && item.agentId === 'bob');
    expect(run).toMatchObject({ status: 'completed', sourceMessageId: message.id });
  });

  it('continues an old run that waits for approval as an ordinary run and leaves the old rows alone', async () => {
    const { model, prompts } = makeScriptedModel([textParts('The command ran.')]);
    const { stack, channelId, approvalId, waitingRunId, sessionRows } = await upgrade({ alice: model });
    const before = sessionRows();

    await stack.services.approvals.resolveApproval({
      organizationId: stack.organizationId,
      approvalId,
      status: 'approved',
      resolution: 'allow_once',
    });

    await vi.waitFor(() => expect(repliesIn(stack, channelId, 'alice')).toEqual(['The command ran.']), 5_000);
    expect(stack.repo.getRun(stack.organizationId, waitingRunId)?.status).toBe('completed');
    expect(await readFile(join(stack.root, 'ran.log'), 'utf8')).toBe('approved\n');
    expect(prompts).toHaveLength(1);
    expect(sessionRows()).toEqual(before);
  });
});
