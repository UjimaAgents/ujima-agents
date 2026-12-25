import type { LanguageModelV2, LanguageModelV2StreamPart } from '@ai-sdk/provider';
import { generateText, tool } from 'ai';
import type { query } from '@anthropic-ai/claude-agent-sdk';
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

describe('Claude Code SDK model', () => {
  it('maps SDK text and usage into generateText', async () => {
    let request: Parameters<typeof query>[0] | undefined;
    const model = createClaudeCodeModel({
      modelId: 'claude-sonnet',
      queryImpl: fakeQuery((input) => {
        request = input;
        return (async function* () {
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
    expect(request?.prompt).toContain('USER:\nping');
    expect(request?.options?.systemPrompt).toBe('Be concise.');
  });

  it('executes AI SDK tools through the Claude MCP bridge', async () => {
    let executed: unknown;
    const model = createClaudeCodeModel({
      modelId: 'claude-sonnet',
      toolExecutor: async (name, args, toolCallId) => {
        executed = { name, args, toolCallId };
        return { ok: true };
      },
      queryImpl: fakeQuery((input) => {
        return (async function* () {
          const server = (input.options?.mcpServers as Record<string, { instance?: { _registeredTools?: Record<string, { handler: (...args: unknown[]) => unknown }> } }> | undefined)?.ujima?.instance;
          const toolHandler = server?._registeredTools?.ping?.handler;
          if (!toolHandler) throw new Error('MCP tool was not registered');
          const toolResult = await toolHandler({ value: 'x' }, { toolUseId: 'call-1' }) as { content?: unknown };
          yield {
            type: 'assistant',
            message: { content: [{ type: 'tool_use', id: 'call-1', name: 'mcp__ujima__ping', input: { value: 'x' } }] },
          };
          yield {
            type: 'user',
            message: { content: [{ type: 'tool_result', tool_use_id: 'call-1', content: toolResult.content }] },
          };
          yield { type: 'assistant', message: { content: [{ type: 'text', text: 'done' }] } };
          yield { type: 'result', is_error: false, result: 'done', usage: { input_tokens: 5, output_tokens: 4 } };
        })();
      }),
    });

    const result = await generateText({
      model,
      prompt: 'run it',
      tools: { ping: tool({ inputSchema: z.object({ value: z.string() }) }) },
    });

    expect(executed).toEqual({ name: 'ping', args: { value: 'x' }, toolCallId: 'call-1' });
    expect(result.text).toBe('done');
    expect(result.toolCalls[0]?.toolName).toBe('ping');
    expect(result.toolResults[0]?.toolName).toBe('ping');
  });

  const callOptions = { prompt: [{ role: 'user' as const, content: [{ type: 'text' as const, text: 'hi' }] }] };
  const partial = (event: Record<string, unknown>) => ({ type: 'stream_event', event });

  function streamModel(run: Parameters<typeof fakeQuery>[0]) {
    return createClaudeCodeModel({ modelId: 'claude-sonnet', queryImpl: fakeQuery(run) }) as LanguageModelV2;
  }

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

  it('keeps personal Claude settings and session history out of the run', async () => {
    let options: Parameters<typeof query>[0]['options'];
    const model = streamModel(async function* (input) {
      options = input.options;
      yield { type: 'result', is_error: false, result: '', usage: {} };
    });
    await model.doGenerate(callOptions);
    // Compare only these: the options also hold the environment, which a failure would print.
    expect([options?.settingSources, options?.persistSession]).toEqual([[], false]);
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
