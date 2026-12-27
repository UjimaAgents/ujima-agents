import { runAgentLoop } from '@ujima/agent-core';
import { selectLanguageModel } from '@ujima/llm';
import { MessageSchema, type Message } from '@ujima/shared';
import { stepCountIs, tool, type ModelMessage } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { buildPromptMessages } from '../utils/prompt-assembly.js';

interface WireBlock {
  type: string;
  cache_control?: unknown;
}
interface WireRequest {
  tools: { name: string; cache_control?: unknown }[];
  system: (WireBlock & { text: string })[];
  messages: { role: string; content: WireBlock[] }[];
}

function sse(events: Record<string, unknown>[]): Response {
  const body = events.map((event) => `event: ${String(event.type)}\ndata: ${JSON.stringify(event)}\n\n`).join('');
  return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
}

function anthropicReply(block: 'text' | { toolId: string }, stopReason: string): Response {
  const content =
    block === 'text'
      ? [
          { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
          { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'Done.' } },
        ]
      : [
          {
            type: 'content_block_start',
            index: 0,
            content_block: { type: 'tool_use', id: block.toolId, name: 'read_file', input: {} },
          },
          { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: '{"path":"a"}' } },
        ];
  return sse([
    {
      type: 'message_start',
      message: {
        id: 'msg',
        type: 'message',
        role: 'assistant',
        model: 'claude-sonnet-4-6',
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 10, cache_creation_input_tokens: 0, cache_read_input_tokens: 9_000, output_tokens: 1 },
      },
    },
    ...content,
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: stopReason, stop_sequence: null }, usage: { output_tokens: 5 } },
    { type: 'message_stop' },
  ]);
}

function openAiReply(): Response {
  const chunk = { id: 'x', object: 'chat.completion.chunk', created: 1, model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content: 'Done.' }, finish_reason: 'stop' }] };
  return new Response(`data: ${JSON.stringify(chunk)}\n\ndata: [DONE]\n\n`, { headers: { 'content-type': 'text/event-stream' } });
}

/** Runs the agent loop against a fake endpoint (three steps for Anthropic) and returns the request bodies. */
async function captureRequests(input: {
  kind?: 'anthropic' | 'openrouter';
  messages?: ModelMessage[];
  loadInterruptMessages?: () => ModelMessage[];
}): Promise<{ requests: WireRequest[]; usage: unknown }> {
  const { kind = 'anthropic' } = input;
  const requests: WireRequest[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: { body: string }) => {
      requests.push(JSON.parse(init.body) as WireRequest);
      if (kind === 'openrouter') return openAiReply();
      return requests.length < 3
        ? anthropicReply({ toolId: `call-${requests.length}` }, 'tool_use')
        : anthropicReply('text', 'end_turn');
    }),
  );
  const result = await runAgentLoop({
    model: selectLanguageModel({ kind, modelId: 'claude-sonnet-4-6', apiKey: 'test-key' }),
    system: 'You are Ada.',
    messages: input.messages ?? [{ role: 'user', content: 'Read the file.' }],
    tools: {
      read_file: tool({
        description: 'Read a file',
        inputSchema: z.object({ path: z.string() }),
        execute: async () => 'file body',
      }),
      list_files: tool({ description: 'List files', inputSchema: z.object({}), execute: async () => 'a' }),
    },
    stopWhen: stepCountIs(5),
    loadInterruptMessages: input.loadInterruptMessages,
  });
  return { requests, usage: result.usage };
}

/** Every content block in order, and the positions that carry a cache marker. */
function flatten(request: WireRequest) {
  const blocks = request.messages.flatMap(({ role, content }) => content.map((block) => ({ role, block })));
  return {
    markers: blocks.flatMap(({ block }, index) => (block.cache_control ? [index] : [])),
    blocks: blocks.map(({ role, block }) => JSON.stringify({ role, ...block, cache_control: undefined })),
  };
}

const historyMessage = (id: string, minute: number, senderId = 'owner'): Message =>
  MessageSchema.parse({
    id, organizationId: 'org-1', threadId: 'general', senderId,
    senderKind: senderId === 'ada' ? 'agent' : 'human', kind: senderId === 'ada' ? 'agent' : 'human',
    content: `Message ${id}`, mentions: [], toolCalls: [], attachments: [],
    createdAt: `2026-05-04T10:0${minute}:00.000Z`,
  });

const turnMessages = (historyMessages: Message[], request: Message, time: string): ModelMessage[] =>
  buildPromptMessages({
    historyMessages,
    currentMemberId: 'ada',
    contextMessages: [{ role: 'user', content: `Current time: ${time}` }],
    currentRequestMessage: request,
  });

afterEach(() => vi.unstubAllGlobals());

describe('Anthropic cache markers', () => {
  const [first, reply, second, reply2, third] = [
    historyMessage('m1', 1), historyMessage('m2', 2, 'ada'), historyMessage('m3', 3),
    historyMessage('m4', 4, 'ada'), historyMessage('m5', 5),
  ] as [Message, Message, Message, Message, Message];
  const marker = { type: 'ephemeral' };

  it('marks the last tool, the system prompt, the end of the history and the latest message', async () => {
    const { requests } = await captureRequests({ messages: turnMessages([first, reply], second, '10:03') });

    expect(requests).toHaveLength(3);
    for (const request of requests) {
      // Sorted, because an MCP server may list its tools in another order next time.
      expect(request.tools.map((item) => [item.name, item.cache_control])).toEqual([
        ['list_files', undefined],
        ['read_file', marker],
      ]);
      expect(request.system.map((block) => block.cache_control)).toEqual([marker]);
      const { markers, blocks } = flatten(request);
      expect(markers).toEqual([1, blocks.length - 1]);
    }
  });

  it('keeps everything before the latest message identical from step to step', async () => {
    const { requests } = await captureRequests({ messages: turnMessages([first, reply], second, '10:03') });
    const steps = requests.map(flatten);

    for (const index of [1, 2]) {
      expect(requests[index]!.tools).toEqual(requests[0]!.tools);
      expect(requests[index]!.system).toEqual(requests[0]!.system);
      const previous = steps[index - 1]!.blocks;
      expect(steps[index]!.blocks.slice(0, previous.length)).toEqual(previous);
    }
  });

  it('sends the marked history of one turn again at the start of the next turn', async () => {
    const earlier = await captureRequests({ messages: turnMessages([first, reply], second, '10:03') });
    const later = await captureRequests({ messages: turnMessages([first, reply, second, reply2], third, '10:05') });
    const [before, after] = [flatten(earlier.requests[0]!), flatten(later.requests[0]!)];
    const cached = before.markers[0]! + 1;

    expect(cached).toBe(2);
    expect(after.blocks.slice(0, cached)).toEqual(before.blocks.slice(0, cached));
  });

  it('counts cached reads as input tokens', async () => {
    const { usage } = await captureRequests({});
    expect(usage).toMatchObject({ inputTokens: 9_010 });
  });

  it('sends no marker to other providers', async () => {
    const { requests } = await captureRequests({
      kind: 'openrouter',
      messages: turnMessages([first, reply], second, '10:03'),
    });
    expect(requests).toHaveLength(1);
    expect(JSON.stringify(requests)).not.toMatch(/cache_?control/i);
  });
});

describe('model requests of one run', () => {
  it('sends a message that arrives during the run once and repeats no earlier step', async () => {
    let sent = false;
    const { requests } = await captureRequests({
      loadInterruptMessages: () => {
        if (sent) return [];
        sent = true;
        return [{ role: 'user', content: 'Use the other file.' }];
      },
    });
    const last = JSON.stringify(requests.at(-1)?.messages);
    expect(last.split('Use the other file.')).toHaveLength(2);
    expect(last.match(/"type":"tool_use"/g)).toHaveLength(2);
  });
});
