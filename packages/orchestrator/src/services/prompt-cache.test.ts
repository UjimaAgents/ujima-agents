import { runAgentLoop } from '@ujima/agent-core';
import { selectLanguageModel } from '@ujima/llm';
import { stepCountIs, tool, type ModelMessage } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

interface WireBlock {
  type: string;
  cache_control?: unknown;
}
interface WireRequest {
  cache_control?: unknown;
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

/** Runs three model steps against a fake endpoint and returns the request bodies. */
async function captureRequests(input: {
  kind?: 'anthropic' | 'openrouter';
  messages?: ModelMessage[];
  loadInterruptMessages?: () => ModelMessage[];
}): Promise<{ requests: WireRequest[]; usage: unknown }> {
  const requests: WireRequest[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url: string, init: { body: string }) => {
      requests.push(JSON.parse(init.body) as WireRequest);
      return requests.length < 3
        ? anthropicReply({ toolId: `call-${requests.length}` }, 'tool_use')
        : anthropicReply('text', 'end_turn');
    }),
  );
  const result = await runAgentLoop({
    model: selectLanguageModel({ kind: 'anthropic', modelId: 'claude-sonnet-4-6', apiKey: 'test-key' }),
    system: 'You are Ada.',
    messages: input.messages ?? [{ role: 'user', content: 'Read the file.' }],
    tools: {
      read_file: tool({
        description: 'Read a file',
        inputSchema: z.object({ path: z.string() }),
        execute: async () => 'file body',
      }),
    },
    stopWhen: stepCountIs(5),
    loadInterruptMessages: input.loadInterruptMessages,
  });
  return { requests, usage: result.usage };
}

afterEach(() => vi.unstubAllGlobals());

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
