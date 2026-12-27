import { describe, expect, it } from 'vitest';
import { MemberSchema, MessageSchema, type Message, type RunStep } from '@ujima/shared';
import type { ApiRepository } from './repository-reader.js';
import { buildRunContext, visibleHistoryRunSteps } from './agent-run-context.js';

const members = [
  { id: 'owner', name: 'Oluwaseyi', kind: 'human', roleName: 'owner' },
  { id: 'ada', name: 'Ada', kind: 'agent', roleName: 'engineer' },
  { id: 'bob', name: 'Bob', kind: 'agent', roleName: 'engineer' },
].map((member) => MemberSchema.parse({ organizationId: 'org-1', presence: 'online', ...member }));

const message = (overrides: Partial<Message>): Message =>
  MessageSchema.parse({
    id: 'request',
    organizationId: 'org-1',
    threadId: 'general',
    senderId: 'owner',
    senderKind: 'human',
    kind: 'human',
    content: 'hello',
    mentions: [],
    toolCalls: [],
    attachments: [],
    createdAt: '2026-07-28T07:30:00.000Z',
    ...overrides,
  });

const runContextFor = (threadId: string, sourceMessage: Message, threadMessages = [sourceMessage]) =>
  buildRunContext({
    organizationId: 'org-1',
    agentId: 'ada',
    threadId,
    channelId: threadId,
    runId: 'current',
    model: { modelId: 'test-model' } as never,
    team: { workspace: { root: '/nonexistent' } } as never,
    repo: {
      getMember: (_org: string, id: string) => members.find((member) => member.id === id) ?? null,
      listMembers: () => members,
      getChannel: () => ({ name: 'general' }),
      listThreadRuns: () => ({ data: [], hasMore: false }),
      listRunSteps: () => [],
      listHistoryRunSteps: () => [],
    } as unknown as ApiRepository,
    baseSystemPrompt: 'base',
    sourceMessage,
    toolDefs: {},
    mcpServers: [],
    threadMessages,
  });

const step = (runId: string, toolCallId: string): RunStep => ({
  id: `step-${toolCallId}`,
  organizationId: 'org-1',
  runId,
  threadId: 'thread-1',
  agentId: 'agent-1',
  toolCallId,
  toolId: 'view',
  action: 'read',
  resourceType: 'file',
  resourcePath: 'README.md',
  input: { path: 'README.md' },
  output: { content: 'kept' },
  status: 'ok',
  createdAt: '2026-07-28T07:30:00.000Z',
});

describe('visibleHistoryRunSteps', () => {
  it('recovers a crashed run of this agent and leaves out the runs of other agents', () => {
    const repo = {
      listThreadRuns: () => ({
        data: [
          { id: 'current', agentId: 'agent-1' },
          { id: 'other-agent', agentId: 'agent-2' },
          { id: 'crashed', agentId: 'agent-1' },
        ],
        hasMore: false,
      }),
      listHistoryRunSteps: (_org: string, ids: string[]) => ids.map((id) => step(id, id === 'crashed' ? 'call-1' : 'call-2')),
    } as unknown as ApiRepository;

    expect(visibleHistoryRunSteps({
      repo,
      organizationId: 'org-1',
      threadId: 'thread-1',
      agentId: 'agent-1',
      historyMessages: [
        message({ id: 'bubble', senderId: 'agent-2', senderKind: 'agent', kind: 'agent', metadata: { runId: 'other-done' } }),
      ],
      currentRunId: 'current',
    })).toEqual([step('crashed', 'call-1')]);
  });
});

describe('buildRunContext', () => {
  it('tells the agent its DM peer is a person when the peer is a person', async () => {
    const human = await runContextFor('dm:ada:owner', message({ threadId: 'dm:ada:owner' }));
    expect(human.system).not.toContain('ANOTHER AGENT');

    const agent = await runContextFor(
      'dm:ada:bob',
      message({ threadId: 'dm:ada:bob', senderId: 'bob', senderKind: 'agent', kind: 'agent' }),
    );
    expect(agent.system).toContain('ANOTHER AGENT');
  });

  it('tells the agent it was named when a channel message uses its name without @', async () => {
    const context = await runContextFor('general', message({ content: 'Ada can you look at this?' }));
    expect(JSON.stringify(context.contextMessages)).toContain(
      '<you-implicitly-addressed>true</you-implicitly-addressed>',
    );
  });
});
