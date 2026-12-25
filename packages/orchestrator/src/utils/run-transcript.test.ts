import { describe, expect, it } from 'vitest';
import type { Message, RunStep } from '@ujima/shared';
import { toModelToolOutput } from '../services/tool-loop-result.js';
import { appendMissingRunStepMessages, runStepsToModelMessages, toToolResultOutput } from './run-transcript.js';

describe('runStepsToModelMessages', () => {
  it('emits assistant tool-call and tool result pairs in step order', () => {
    const steps: RunStep[] = [
      {
        id: 'step-1',
        organizationId: 'org-1',
        runId: 'run-1',
        agentId: 'agent-1',
        toolCallId: 'call-1',
        toolId: 'shell',
        action: 'execute',
        resourceType: 'shell',
        resourcePath: '',
        input: { command: 'pwd' },
        output: { stdout: '/tmp\n' },
        status: 'ok',
        createdAt: '2026-06-07T00:00:00.000Z',
      },
      {
        id: 'step-2',
        organizationId: 'org-1',
        runId: 'run-1',
        agentId: 'agent-1',
        toolCallId: 'call-2',
        toolId: 'view',
        action: 'read',
        resourceType: 'file',
        resourcePath: 'README.md',
        input: { path: 'README.md' },
        output: { content: '# Hi' },
        status: 'ok',
        createdAt: '2026-06-07T00:00:01.000Z',
      },
    ];

    expect(runStepsToModelMessages(steps)).toEqual([
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'call-1',
            toolName: 'shell',
            input: { command: 'pwd' },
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
            output: { type: 'json', value: { stdout: '/tmp\n' } },
          },
        ],
      },
      {
        role: 'assistant',
        content: [
          {
            type: 'tool-call',
            toolCallId: 'call-2',
            toolName: 'view',
            input: { path: 'README.md' },
          },
        ],
      },
      {
        role: 'tool',
        content: [
          {
            type: 'tool-result',
            toolCallId: 'call-2',
            toolName: 'view',
            output: { type: 'json', value: { content: '# Hi' } },
          },
        ],
      },
    ]);
  });

  it('skips approval wait placeholders and keeps final replay output', () => {
    const steps: RunStep[] = [
      {
        id: 'step-pending',
        organizationId: 'org-1',
        runId: 'run-1',
        agentId: 'agent-1',
        toolCallId: 'call-1',
        toolId: 'shell',
        action: 'execute',
        resourceType: 'shell',
        resourcePath: '',
        input: { command: 'pwd' },
        output: { status: 'waiting_for_approval', approvalId: 'approval-1' },
        status: 'ok',
        createdAt: '2026-06-07T00:00:00.000Z',
      },
      {
        id: 'step-final',
        organizationId: 'org-1',
        runId: 'run-1',
        agentId: 'agent-1',
        toolCallId: 'call-1',
        toolId: 'shell',
        action: 'execute',
        resourceType: 'shell',
        resourcePath: '',
        input: { command: 'pwd' },
        output: { stdout: '/tmp\n' },
        status: 'ok',
        createdAt: '2026-06-07T00:00:01.000Z',
      },
    ];

    expect(runStepsToModelMessages(steps)).toMatchObject([
      {
        role: 'assistant',
        content: [{ type: 'tool-call', toolCallId: 'call-1' }],
      },
      {
        role: 'tool',
        content: [{ type: 'tool-result', toolCallId: 'call-1' }],
      },
    ]);
    expect(JSON.stringify(runStepsToModelMessages(steps))).not.toContain('waiting_for_approval');
  });
});

describe('appendMissingRunStepMessages', () => {
  it('skips steps already represented in thread tool calls', () => {
    const threadMessages: Message[] = [
      {
        id: 'agent-1',
        organizationId: 'org-1',
        threadId: 'thread-1',
        senderId: 'agent-1',
        senderKind: 'agent',
        kind: 'agent',
        content: 'done',
        mentions: [],
        toolCalls: [
          {
            toolCallId: 'call-1',
            toolName: 'shell',
            args: { command: 'pwd' },
            result: { stdout: '/tmp\n' },
            isError: false,
          },
        ],
        attachments: [],
        createdAt: '2026-06-07T00:00:00.000Z',
      },
    ];
    const messages = [{ role: 'user' as const, content: 'hello' }];
    const steps: RunStep[] = [
      {
        id: 'step-1',
        organizationId: 'org-1',
        runId: 'run-1',
        agentId: 'agent-1',
        toolCallId: 'call-1',
        toolId: 'shell',
        action: 'execute',
        resourceType: 'shell',
        resourcePath: '',
        input: { command: 'pwd' },
        output: { stdout: '/tmp\n' },
        status: 'ok',
        createdAt: '2026-06-07T00:00:00.000Z',
      },
      {
        id: 'step-2',
        organizationId: 'org-1',
        runId: 'run-1',
        agentId: 'agent-1',
        toolCallId: 'call-2',
        toolId: 'view',
        action: 'read',
        resourceType: 'file',
        resourcePath: 'README.md',
        input: { path: 'README.md' },
        output: { content: '# Hi' },
        status: 'ok',
        createdAt: '2026-06-07T00:00:01.000Z',
      },
    ];

    appendMissingRunStepMessages(messages, threadMessages, steps);

    expect(messages).toHaveLength(3);
    expect(messages[1]).toMatchObject({
      role: 'assistant',
      content: [{ type: 'tool-call', toolCallId: 'call-2' }],
    });
  });
});

describe('connector results', () => {
  const output = {
    status: 'completed',
    result: [
      { type: 'text', text: `first${'x'.repeat(100_000)}last` },
      { type: 'image', mimeType: 'image/png', data: 'A'.repeat(500_000) },
      { type: 'resource', resource: { uri: 'file:///a', blob: 'A'.repeat(500_000) } },
      { type: 'text', text: 'short' },
    ],
    attachment_refs: ['tc_1:0'],
  };

  it.each([
    ['in this turn', () => toModelToolOutput({ ok: true, output })],
    [
      'in a later turn',
      () => (toToolResultOutput(output, false) as { value: unknown }).value,
    ],
  ])('are cut to a size a model can use %s', (_when, read) => {
    const seen = read() as typeof output;
    expect(JSON.stringify(seen).length).toBeLessThan(32_000);
    expect(seen.result[0]!.text).toMatch(/^firstx+\n\n\[70009 characters cut here\. .+\]\n\nx+last$/);
    expect(seen.result[1]).toEqual({
      type: 'image',
      mimeType: 'image/png',
      data: '[500000 characters of file data, not shown]',
    });
    expect(seen.result[3]).toEqual({ type: 'text', text: 'short' });
    expect(seen.attachment_refs).toEqual(['tc_1:0']);
    expect(output.result[1]!.data).toHaveLength(500_000);
  });

  it('are cut as a whole when they have many parts', () => {
    const result = Array.from({ length: 20 }, () => ({ type: 'text', text: 'x'.repeat(30_000) }));
    const seen = toModelToolOutput({ ok: true, output: { status: 'completed', result } });
    expect(JSON.stringify(seen).length).toBeLessThan(35_000);
  });
});
