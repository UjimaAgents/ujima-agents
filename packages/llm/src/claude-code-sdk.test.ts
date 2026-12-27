import type { LanguageModelV2, LanguageModelV2StreamPart } from '@ai-sdk/provider';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { generateText, stepCountIs, tool } from 'ai';
import type { query, SDKUserMessage } from '@anthropic-ai/claude-agent-sdk';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { createClaudeCodeModel, findClaudeCodeExecutable } from './claude-code-sdk.js';
import { classifyProviderError } from './errors.js';

function fakeQuery(
  run: (input: Parameters<typeof query>[0]) => AsyncIterable<Record<string, unknown>>,
) {
  return run as unknown as typeof query;
}

async function sentContent(input: Parameters<typeof query>[0]) {
  for await (const { message } of input.prompt as AsyncIterable<SDKUserMessage>) return message.content;
}

/** Talks to the tools of the run, as the real program does. */
async function toolClient({ options }: Parameters<typeof query>[0]) {
  const server = options!.mcpServers!.ujima as unknown as { instance: { connect(transport: InMemoryTransport): Promise<void> } };
  const [ours, theirs] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'claude', version: '1' });
  await Promise.all([server.instance.connect(theirs), client.connect(ours)]);
  return {
    tools: async () => (await client.listTools()).tools,
    call: (id: string, name: string, args: Record<string, unknown>) =>
      client.callTool({ name, arguments: args, _meta: { 'claudecode/toolUseId': id } }),
  };
}

const stepOf = (...calls: { id: string; name: string; input: Record<string, unknown> }[]) => [
  { type: 'assistant', message: { content: calls.map((call) => ({ type: 'tool_use', ...call, name: `mcp__ujima__${call.name}` })) } },
  { type: 'stream_event', event: { type: 'message_stop' } },
];
const answerOf = (text: string) => [
  { type: 'assistant', message: { content: [{ type: 'text', text }] } },
  { type: 'result', is_error: false, usage: {} },
];

describe('Claude Code SDK model', () => {
  it('maps SDK text and usage into generateText', async () => {
    let request: Parameters<typeof query>[0] | undefined;
    let sent: unknown;
    const model = createClaudeCodeModel({
      modelId: 'claude-sonnet',
      queryImpl: fakeQuery((input) => {
        request = input;
        return (async function* () {
          sent = await sentContent(input);
          yield { type: 'assistant', message: { content: [{ type: 'text', text: 'pong' }] } };
          yield {
            type: 'result',
            is_error: false,
            result: 'pong',
            usage: { input_tokens: 3, cache_read_input_tokens: 100, cache_creation_input_tokens: 20, output_tokens: 2 },
          };
        })();
      }),
    });

    const result = await generateText({ model, system: 'Be concise.', prompt: 'ping' });

    expect(result.text).toBe('pong');
    expect(result.usage).toMatchObject({ inputTokens: 123, cachedInputTokens: 100, totalTokens: 125 });
    expect(sent).toEqual([{ type: 'text', text: 'USER:\nping' }]);
    expect(request?.options?.systemPrompt).toBe('Be concise.');
  });

  it('runs tools between the steps, with their own ids and full descriptions', async () => {
    const executed: unknown[] = [];
    let offered: unknown;
    const answers: unknown[] = [];
    const model = createClaudeCodeModel({
      modelId: 'claude-sonnet',
      queryImpl: fakeQuery(async function* (input) {
        const client = await toolClient(input);
        offered = await client.tools();
        yield* stepOf({ id: 'call-1', name: 'ping', input: { value: 'x' } }, { id: 'call-2', name: 'ping', input: { value: 'too long' } });
        answers.push(await client.call('call-1', 'ping', { value: 'x' }), await client.call('call-2', 'ping', { value: 'too long' }));
        yield* answerOf('done');
      }),
    });

    const result = await generateText({
      model,
      prompt: 'run it',
      stopWhen: stepCountIs(5),
      tools: {
        ping: tool({
          description: 'Pings.',
          inputSchema: z.object({ value: z.string().max(3).describe('What to send') }),
          execute: async (args, { toolCallId }) => {
            executed.push({ args, toolCallId });
            return { ok: true };
          },
        }),
      },
    });

    expect(executed).toEqual([{ args: { value: 'x' }, toolCallId: 'call-1' }]);
    expect(offered).toMatchObject([
      { name: 'ping', description: 'Pings.', inputSchema: { properties: { value: { maxLength: 3, description: 'What to send' } } } },
    ]);
    expect(answers).toEqual([
      { content: [{ type: 'text', text: '{"ok":true}' }], isError: false },
      { content: [{ type: 'text', text: expect.stringContaining('value') }], isError: true },
    ]);
    expect(result.steps.map(({ finishReason, text }) => [finishReason, text])).toEqual([['tool-calls', ''], ['stop', 'done']]);
  });

  const callOptions = { prompt: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }] };
  const partial = (event: Record<string, unknown>) => ({ type: 'stream_event', event });

  function streamModel(run: Parameters<typeof fakeQuery>[0]) {
    return createClaudeCodeModel({ modelId: 'claude-sonnet', queryImpl: fakeQuery(run) }) as LanguageModelV2;
  }

  it('shows pictures and documents to Claude in their place', async () => {
    let sent: unknown;
    const model = streamModel(async function* (input) {
      sent = await sentContent(input);
      yield* answerOf('ok');
    });
    const file = (mediaType: string, filename: string) => ({
      type: 'file' as const, mediaType, filename, data: new TextEncoder().encode('data'),
    });
    await model.doGenerate({
      prompt: [
        { role: 'assistant', content: [{ type: 'text', text: 'Show me.' }] },
        {
          role: 'user',
          content: [
            { type: 'text', text: 'Look:' }, file('image/png', 'a.png'), { type: 'text', text: 'and' },
            file('application/pdf', 'b.pdf'), file('text/csv', 'c.csv'), file('audio/mpeg', 'd.mp3'),
          ],
        },
      ],
    });
    expect(sent).toEqual([
      { type: 'text', text: 'ASSISTANT:\nShow me.' },
      { type: 'text', text: 'USER:\nLook:' },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'ZGF0YQ==' } },
      { type: 'text', text: 'and' },
      { type: 'document', title: 'b.pdf', source: { type: 'base64', media_type: 'application/pdf', data: 'ZGF0YQ==' } },
      { type: 'document', title: 'c.csv', source: { type: 'text', media_type: 'text/plain', data: 'data' } },
      { type: 'text', text: '[d.mp3 (audio/mpeg) cannot be shown to you]' },
    ]);
  });

  describe('after a step with a tool call', () => {
    const tools = [{ type: 'function' as const, name: 'ping', inputSchema: { type: 'object' as const } }];
    const toolResult = {
      role: 'tool' as const,
      content: [{ type: 'tool-result' as const, toolCallId: 'call-1', toolName: 'ping', output: { type: 'text' as const, value: 'pong' } }],
    };
    let starts: number;
    let answer: unknown;
    let stopped: boolean;

    async function waitingModel() {
      starts = 0;
      answer = undefined;
      stopped = false;
      const model = streamModel(async function* (input) {
        starts++;
        input.options!.abortController!.signal.addEventListener('abort', () => (stopped = true));
        if (starts > 1) return yield* answerOf('from the start');
        const client = await toolClient(input);
        yield* stepOf({ id: 'call-1', name: 'ping', input: {} });
        answer = await client.call('call-1', 'ping', {});
        yield* answerOf('went on');
      });
      const step = await model.doGenerate({ ...callOptions, tools });
      expect(step.finishReason).toBe('tool-calls');
      return model as LanguageModelV2 & { close(): void };
    }
    const assistant = {
      role: 'assistant' as const,
      content: [{ type: 'tool-call' as const, toolCallId: 'call-1', toolName: 'ping', input: {} }],
    };

    it('brings new messages with the answer of the tool', async () => {
      const model = await waitingModel();
      const news = { role: 'user' as const, content: [{ type: 'text' as const, text: 'Also check the logs' }] };
      const next = await model.doGenerate({ prompt: [...callOptions.prompt, assistant, toolResult, news], tools });
      expect(next.content).toEqual([{ type: 'text', text: 'went on' }]);
      expect(answer).toMatchObject({
        content: [{ text: 'pong' }, { text: 'New messages, sent while you worked:' }, { text: 'USER:\nAlso check the logs' }],
      });
      expect(starts).toBe(1);
    });

    it('starts again when the conversation was shortened', async () => {
      const model = await waitingModel();
      const next = await model.doGenerate({ ...callOptions, tools });
      expect(next.content).toEqual([{ type: 'text', text: 'from the start' }]);
    });

    it('stops the program when nobody goes on', async () => {
      const model = await waitingModel();
      expect(stopped).toBe(false);
      model.close();
      expect(stopped).toBe(true);
    });
  });

  it('streams text while the query is still running, and only once', async () => {
    let finishQuery!: () => void;
    const queryMayFinish = new Promise<void>((resolve) => (finishQuery = resolve));
    const model = streamModel(async function* () {
      yield partial({ type: 'message_start', message: { id: 'msg_1' } });
      yield partial({ type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: 'hmm' } });
      yield partial({ type: 'content_block_stop', index: 0 });
      yield partial({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'po' } });
      yield partial({ type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: 'ng' } });
      await queryMayFinish;
      yield partial({ type: 'content_block_stop', index: 1 });
      yield { type: 'assistant', message: { id: 'msg_1', content: [{ type: 'thinking', thinking: 'hmm' }, { type: 'text', text: 'pong' }] } };
      yield { type: 'result', is_error: false, result: 'pong', usage: { input_tokens: 3, output_tokens: 2 } };
    });

    const reader = (await model.doStream(callOptions)).stream.getReader();
    const parts: LanguageModelV2StreamPart[] = [];
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parts.push(value);
      if (value.type === 'text-delta' && value.delta === 'ng') finishQuery();
    }

    expect(parts.map((part) => ('delta' in part ? `${part.type}:${part.delta}` : part.type))).toEqual([
      'stream-start',
      'reasoning-start',
      'reasoning-delta:hmm',
      'reasoning-end',
      'text-start',
      'text-delta:po',
      'text-delta:ng',
      'text-end',
      'finish',
    ]);
  });

  it('reports the tokens of a step that ends with a tool call', async () => {
    const model = streamModel(async function* () {
      const [call, stop] = stepOf({ id: 'call-1', name: 'ping', input: {} });
      yield partial({ type: 'message_start', message: { id: 'msg_1', usage: { input_tokens: 3, cache_read_input_tokens: 100, output_tokens: 1 } } });
      yield call!;
      yield partial({ type: 'message_delta', usage: { output_tokens: 20 } });
      yield stop!;
    });

    const { finishReason, usage } = await model.doGenerate(callOptions);

    expect(finishReason).toBe('tool-calls');
    expect(usage).toMatchObject({ inputTokens: 103, outputTokens: 20 });
  });

  it.each([
    ['the run is stopped', (stop: AbortController) => stop.abort()],
    ['the reader goes away', (_stop: AbortController, reader: ReadableStreamDefaultReader) => void reader.cancel()],
  ])('stops Claude Code when %s', async (_name, stopRun) => {
    let waiting = false;
    let stopped = false;
    const model = streamModel(async function* ({ options }) {
      yield partial({ type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'working' } });
      const { signal } = options!.abortController!;
      waiting = true;
      await new Promise((resolve) => signal.addEventListener('abort', resolve));
      stopped = true;
      throw new Error('process aborted');
    });

    const stop = new AbortController();
    const reader = (await model.doStream({ ...callOptions, abortSignal: stop.signal })).stream.getReader();
    while ((await reader.read()).value?.type !== 'text-delta');
    const rest = reader.read();
    await expect.poll(() => waiting).toBe(true);
    stopRun(stop, reader);

    const { value } = await rest;
    await expect.poll(() => stopped).toBe(true);
    if (value) expect(value).toMatchObject({ type: 'error', error: { name: 'AbortError' } });
  });

  it('keeps personal settings, session history and API keys out of the run', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'a key that costs money');
    try {
      let options: Parameters<typeof query>[0]['options'];
      const model = createClaudeCodeModel({
        modelId: 'claude-sonnet',
        reasoningEffort: 'none',
        queryImpl: fakeQuery(async function* (input) {
          options = input.options;
          yield* answerOf('');
        }),
      }) as LanguageModelV2;
      await model.doGenerate(callOptions);
      // Compare only these: the options also hold the environment, which a failure would print.
      expect([options?.settingSources, options?.persistSession]).toEqual([[], false]);
      expect('ANTHROPIC_API_KEY' in options!.env!).toBe(false);
      expect(options!.env!.CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC).toBe('1');
      expect(options?.thinking).toEqual({ type: 'disabled' });
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it('reports why Claude Code stopped', async () => {
    const outOfTurns = streamModel(async function* () {
      yield { type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['Reached maximum number of turns (100)'] };
    });
    await expect(outOfTurns.doGenerate(callOptions)).rejects.toThrow('Reached maximum number of turns (100)');

    const limited = streamModel(async function* () {
      yield { type: 'assistant', error: 'rate_limit', message: { content: [{ type: 'text', text: 'Limit resets at 5pm' }] } };
    });
    await expect(limited.doGenerate(callOptions)).rejects.toMatchObject({
      code: 'rate_limited',
      message: 'Claude Code rate_limit: Limit resets at 5pm',
    });
  });

  it.skipIf(process.platform === 'win32')("runs the user's own claude program", async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ujima-claude-bin-'));
    try {
      // Answers the SDK's handshake, then ends the query, like the real program.
      writeFileSync(
        join(dir, 'claude'),
        `#!${process.execPath}
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.type === 'control_request') {
    console.log(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id: message.request_id, response: {} } }));
  } else if (message.type === 'user') {
    console.log(JSON.stringify({ type: 'assistant', message: { id: 'msg_1', content: [{ type: 'text', text: 'from the installed program' }] } }));
    console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, usage: {} }));
    process.exit(0);
  }
});
`,
        { mode: 0o755 },
      );
      vi.stubEnv('PATH', `${dir}${delimiter}${process.env.PATH}`);
      const result = await generateText({ model: createClaudeCodeModel({ modelId: 'claude-sonnet' }), prompt: 'ping' });
      expect(result.text).toBe('from the installed program');
    } finally {
      vi.unstubAllEnvs();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('says how to install Claude Code when the program is missing', () => {
    const find = () => findClaudeCodeExecutable(['/no/such/folder']);
    expect(find).toThrow('Claude Code is not installed on this computer');
    try {
      find();
    } catch (error) {
      // "unknown" keeps this text; every known code replaces it with general copy.
      expect(classifyProviderError(error).code).toBe('unknown');
    }
  });

  it('follows the launcher that npm installs on Windows', () => {
    const folder = mkdtempSync(join(tmpdir(), 'ujima-claude-cmd-'));
    const program = join(folder, 'node_modules', '@anthropic-ai', 'claude-code', 'bin', 'claude.exe');
    const platform = vi.spyOn(process, 'platform', 'get').mockReturnValue('win32');
    try {
      mkdirSync(dirname(program), { recursive: true });
      writeFileSync(program, '');
      writeFileSync(
        join(folder, 'claude.cmd'),
        [
          '@ECHO off',
          'GOTO start',
          ':find_dp0',
          'SET dp0=%~dp0',
          'EXIT /b',
          ':start',
          'SETLOCAL',
          'CALL :find_dp0',
          '"%dp0%\\node_modules\\@anthropic-ai\\claude-code\\bin\\claude.exe"   %*',
        ].join('\r\n'),
      );
      expect(findClaudeCodeExecutable([folder])).toBe(program);
    } finally {
      platform.mockRestore();
      rmSync(folder, { recursive: true, force: true });
    }
  });
});
