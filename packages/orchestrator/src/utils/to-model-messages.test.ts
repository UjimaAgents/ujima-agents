import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateText, streamText } from 'ai';
import type { Message } from '@ujima/shared';
import { ALWAYS_AVAILABLE_AGENT_TOOLS } from '@ujima/shared';
import { buildToolDefinitions, probeModelReachable, toModelMessages } from './to-model-messages.js';

vi.mock('ai', async () => {
  const actual = await vi.importActual('ai');
  return {
    ...actual,
    generateText: vi.fn(),
    streamText: vi.fn(),
  };
});

describe('toModelMessages', () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it('drops trace-only rows before building prompt messages', () => {
    const messages: Message[] = [
      {
        id: 'human-1',
        organizationId: 'org-1',
        threadId: 'thread-1',
        senderId: 'human-1',
        senderKind: 'human',
        kind: 'human',
        content: 'hello',
        mentions: [],
        toolCalls: [],
        attachments: [],
        createdAt: '2026-06-07T00:00:00.000Z',
      },
      {
        id: 'trace-1',
        organizationId: 'org-1',
        threadId: 'thread-1',
        senderId: 'agent-1',
        senderKind: 'agent',
        kind: 'agent',
        content: '',
        reasoningContent: 'secret',
        mentions: [],
        toolCalls: [],
        attachments: [],
        metadata: { traceOnly: true },
        createdAt: '2026-06-07T00:00:01.000Z',
      },
    ];

    expect(toModelMessages(messages, 'agent-1')).toEqual([
      {
        role: 'user',
        content: 'From human-1 (human):\nhello',
      },
    ]);
  });

  it('names every other speaker and shows their tool work as text, not as own tool calls', () => {
    const base = {
      organizationId: 'org-1',
      threadId: 'thread-1',
      mentions: [],
      toolCalls: [],
      attachments: [],
      createdAt: '2026-06-07T00:00:00.000Z',
    };
    const messages: Message[] = [
      { ...base, id: '1', senderId: 'owner', senderKind: 'human', kind: 'human', content: 'Fix the build' },
      {
        ...base,
        id: '2',
        senderId: 'bob',
        senderKind: 'agent',
        kind: 'agent',
        content: 'Looking at it.',
        toolCalls: [
          { toolCallId: 'c1', toolName: 'shell', args: { command: 'ls' }, result: { stdout: '' }, isError: false },
          { toolCallId: 'c2', toolName: 'shell', args: { command: 'pwd' }, result: { stdout: '' }, isError: false },
          { toolCallId: 'c3', toolName: 'channel_reply', args: {}, result: {}, isError: false },
        ],
      },
      { ...base, id: '3', senderId: 'bob', senderKind: 'agent', kind: 'agent', content: '' },
      { ...base, id: '4', senderId: 'ada', senderKind: 'agent', kind: 'agent', content: 'I can help.' },
    ];

    expect(
      toModelMessages(messages, 'ada', { speakerNames: new Map([['owner', 'Oluwaseyi'], ['bob', 'Bob']]) }),
    ).toEqual([
      { role: 'user', content: 'From Oluwaseyi (human):\nFix the build' },
      { role: 'user', content: 'From Bob (agent):\nLooking at it.\n(used tools: shell)' },
      { role: 'assistant', content: 'I can help.' },
    ]);
  });

  it('names the sender of a message with attachments', () => {
    const [out] = toModelMessages(
      [
        {
          id: '1',
          organizationId: 'org-1',
          threadId: 'thread-1',
          senderId: 'owner',
          senderKind: 'human',
          kind: 'human',
          content: 'See this',
          mentions: [],
          toolCalls: [],
          attachments: [{ category: 'other', storagePath: 'x', filename: 'x.bin', mimeType: 'application/octet-stream' }],
          createdAt: '2026-06-07T00:00:00.000Z',
        } as unknown as Message,
      ],
      'ada',
    );
    expect(out?.content).toContainEqual({ type: 'text', text: 'From owner (human):\nSee this' });
  });

  it('preserves assistant tool calls and results as structured model messages', () => {
    const messages: Message[] = [
      {
        id: 'agent-1',
        organizationId: 'org-1',
        threadId: 'thread-1',
        senderId: 'agent-1',
        senderKind: 'agent',
        kind: 'agent',
        content: 'Checking the file.',
        mentions: [],
        toolCalls: [
          {
            toolCallId: 'call-1',
            toolName: 'shell',
            args: { command: 'ls' },
            result: { stdout: 'app\n' },
            isError: false,
          },
        ],
        attachments: [],
        createdAt: '2026-06-07T00:00:01.000Z',
      },
    ];

    expect(toModelMessages(messages, 'agent-1')).toEqual([
      {
        role: 'assistant',
        content: [
          { type: 'text', text: 'Checking the file.' },
          {
            type: 'tool-call',
            toolCallId: 'call-1',
            toolName: 'shell',
            input: { command: 'ls' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'call-1',
            toolName: 'shell',
            output: { type: 'json', value: { stdout: 'app\n' } },
          },
        ],
      },
    ]);
  });

  it('leaves stored reasoning out of the replay', () => {
    const messages: Message[] = [
      {
        id: 'agent-1',
        organizationId: 'org-1',
        threadId: 'thread-1',
        senderId: 'agent-1',
        senderKind: 'agent',
        kind: 'agent',
        content: 'Done.',
        reasoningContent: 'private trace',
        mentions: [],
        toolCalls: [],
        attachments: [],
        createdAt: '2026-06-07T00:00:01.000Z',
      },
    ];

    expect(toModelMessages(messages, 'agent-1')).toEqual([
      {
        role: 'assistant',
        content: 'Done.',
      },
    ]);
  });

  it('does not expose the generic mcp tool in the agent palette', () => {
    const tools = buildToolDefinitions(
      ['mcp', 'grep'],
      {
        tools: {
          mcp: { description: 'Generic MCP' },
          grep: { description: 'Search' },
        },
      } as never,
      {} as never,
      {
        organizationId: 'org-1',
        runId: 'run-1',
        memberId: 'agent-1',
        threadId: 'thread-1',
      },
    );

    expect(Object.keys(tools)).toEqual(['grep']);
  });

  it('describes every built-in tool, also when the workspace stored older or no text', () => {
    const tools = buildToolDefinitions(
      [...ALWAYS_AVAILABLE_AGENT_TOOLS, 'custom'],
      { tools: { grep: { description: 'Old text' }, custom: { description: 'Custom text' } } } as never,
      {} as never,
      { organizationId: 'org-1', runId: 'run-1', memberId: 'agent-1', threadId: 'thread-1' },
    );
    for (const [name, { description }] of Object.entries(tools)) {
      expect(description, name).toMatch(/^[A-Z].*\w+ .*\.$|^Custom text$/s);
    }
    expect(tools.grep!.description).not.toBe('Old text');
    expect(tools.custom!.description).toBe('Custom text');
  });

  it('probes Codex responses models with streamText', async () => {
    vi.mocked(streamText).mockReturnValue({ text: Promise.resolve('pong') } as never);
    vi.mocked(generateText).mockRejectedValue(new Error('should not call generateText'));

    const ok = await probeModelReachable({
      organizationId: 'org-1',
      providerName: 'openai-codex',
      modelId: 'gpt-5.4-mini',
      model: { provider: 'openai.responses' } as never,
    });

    expect(ok).toBe(true);
    expect(streamText).toHaveBeenCalledTimes(1);
    expect(generateText).not.toHaveBeenCalled();
  });
});
