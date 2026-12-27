import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LanguageModel } from 'ai';

vi.mock('ai', () => ({
  streamText: vi.fn(),
}));

import { streamText } from 'ai';
import {
  classifyModelError,
  ContextLengthExceededError,
  isContextLengthExceededError,
  ModelNotFoundError,
  runAgentLoop,
  SchemaTooLargeError,
  stepTerminatesRun,
} from './loop.js';

const mockStreamText = streamText as ReturnType<typeof vi.fn>;

function model(): LanguageModel {
  return {
    specificationVersion: 'v1',
    provider: 'mock',
    modelId: 'mock',
  } as unknown as LanguageModel;
}

describe('stepTerminatesRun', () => {
  const reply = (output: unknown) => ({
    toolCalls: [{ toolCallId: 'c1', toolName: 'channel_reply' }],
    toolResults: [{ toolCallId: 'c1', toolName: 'channel_reply', output }],
  });

  it.each([
    { status: 'completed', result: 'noop' },
    { status: 'completed', result: { status: 'sent', message_sent: true } },
    { status: 'completed', result: { status: 'mirror_suppressed', terminator: 'message.react' } },
  ])('ends the run when the reply went out: %j', (output) => {
    expect(stepTerminatesRun(reply(output))).toBe(true);
  });

  it.each([
    { error: 'Message not found' },
    { status: 'completed', result: { ok: false, status: 'attachments_rejected', message_sent: false, error: 'x' } },
    { status: 'completed', result: { status: 'rejected', error: 'You were mentioned.' } },
    { status: 'blocked', reason: 'Tool blocked by policy' },
  ])('keeps the run going when the reply failed: %j', (output) => {
    expect(stepTerminatesRun(reply(output))).toBe(false);
  });

  it('keeps the run going when the reply tool threw', () => {
    expect(
      stepTerminatesRun({
        toolCalls: [{ toolCallId: 'c1', toolName: 'channel_reply' }],
        content: [{ type: 'tool-error', toolCallId: 'c1', toolName: 'channel_reply' }],
      }),
    ).toBe(false);
  });

  it('ends the run when a second reply in the same step went out', () => {
    expect(
      stepTerminatesRun({
        toolCalls: [
          { toolCallId: 'c1', toolName: 'channel_reply' },
          { toolCallId: 'c2', toolName: 'channel_reply' },
        ],
        toolResults: [
          { toolCallId: 'c1', output: { error: 'Message not found' } },
          { toolCallId: 'c2', output: { status: 'completed', result: { status: 'sent' } } },
        ],
      }),
    ).toBe(true);
  });
});

describe('classifyModelError', () => {
  it('finds provider context failures through nested adapter causes', () => {
    const classified = classifyModelError({
      name: 'ClaudeCodeError',
      cause: { error: { name: 'AI_APICallError', message: 'maximum context length exceeded' } },
    });
    expect(classified).toBeInstanceOf(ContextLengthExceededError);
  });

  it('classifies OpenAI Responses failures that fold the code into the message', () => {
    const classified = classifyModelError({
      name: 'AI_APICallError',
      message: 'context_length_exceeded: too long',
    });
    expect(classified).toBeInstanceOf(ContextLengthExceededError);
  });

  it('classifies deepseek-style maximum-context-length phrasings', () => {
    const classified = classifyModelError({
      name: 'AI_APICallError',
      message: "this model's maximum context length is 128000 tokens. Please reduce the length of the messages.",
    });
    expect(classified).toBeInstanceOf(ContextLengthExceededError);
  });

  it.each([
    'prompt is too long: 210000 tokens > 200000 maximum',
    'input length and `max_tokens` exceed context limit: 195000 + 8192 > 200000',
    'The input token count (1200000) exceeds the maximum number of tokens allowed (1048576).',
    'Your input exceeds the context window of this model.',
  ])('classifies "%s"', (message) => {
    expect(classifyModelError({ name: 'AI_APICallError', statusCode: 400, message })).toBeInstanceOf(
      ContextLengthExceededError,
    );
  });

  it('classifies raw provider errors by the context_length_exceeded code string', () => {
    const classified = classifyModelError({
      error: { code: 'context_length_exceeded', message: 'too long' },
    });
    expect(classified).toBeInstanceOf(ContextLengthExceededError);
  });

  it('classifies already-classified instances by name across layers', () => {
    const classified = classifyModelError({
      message: 'wrapped',
      cause: { name: 'ContextLengthExceededError', message: 'whatever happened first' },
    });
    expect(classified).toBeInstanceOf(ContextLengthExceededError);
  });

  it('classifies Gemini schema-too-large as SchemaTooLargeError', () => {
    const classified = classifyModelError({
      name: 'AI_APICallError',
      statusCode: 400,
      message: 'Request payload size exceeds the limit: too many states for serving',
    });
    expect(classified).toBeInstanceOf(SchemaTooLargeError);
  });

  it('classifies Gemini/Azure model-not-found errors as ModelNotFoundError', () => {
    const classified = classifyModelError({
      name: 'AI_APICallError',
      statusCode: 404,
      url: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent',
      message: 'models/gemini-2.5-pro is not found for API version',
    });
    expect(classified).toBeInstanceOf(ModelNotFoundError);
    const notFound = classified as ModelNotFoundError;
    expect(notFound.modelId).toBe('gemini-2.5-pro');
    expect(notFound.providerKindHint).toBe('google');
  });

  it('leaves non-context provider failures unclassified', () => {
    expect(classifyModelError({ name: 'AI_APICallError', message: 'rate limit exceeded' })).toBeNull();
  });

  it('leaves aborts unclassified so they propagate unchanged', () => {
    expect(classifyModelError({ name: 'AI_AbortError', message: 'aborted' })).toBeNull();
  });
});

describe('isContextLengthExceededError', () => {
  it('is true for classified instances', () => {
    expect(isContextLengthExceededError(new ContextLengthExceededError('too long'))).toBe(true);
  });

  it('is true for raw provider context failures', () => {
    expect(
      isContextLengthExceededError({ error: { code: 'context_length_exceeded', message: 'too long' } }),
    ).toBe(true);
  });

  it('is false for unrelated errors and non-objects', () => {
    expect(isContextLengthExceededError(new Error('boom'))).toBe(false);
    expect(isContextLengthExceededError({ name: 'AI_APICallError', message: 'rate limit exceeded' })).toBe(false);
    expect(isContextLengthExceededError(null)).toBe(false);
    expect(isContextLengthExceededError('nope')).toBe(false);
  });
});

describe('runAgentLoop classification', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('rethrows streamed provider context errors as ContextLengthExceededError', async () => {
    mockStreamText.mockImplementation(() => ({
      fullStream: {
        async *[Symbol.asyncIterator]() {
          yield {
            type: 'error',
            error: { name: 'AI_APICallError', message: 'context_length_exceeded: too long' },
          };
        },
      },
      text: new Promise(() => undefined),
      totalUsage: new Promise(() => undefined),
    }));

    await expect(
      runAgentLoop({
        model: model(),
        system: 'system',
        messages: [{ role: 'user', content: 'start' }],
        tools: {},
        stopWhen: () => false,
      }),
    ).rejects.toBeInstanceOf(ContextLengthExceededError);
  });
});

it('goes on without the pictures when the model cannot see', async () => {
  mockStreamText.mockReset();
  const refused = Object.assign(new Error('No endpoints found that support image input'), { name: 'AI_APICallError', statusCode: 404 });
  const stream = (parts: object[]) => ({ fullStream: (async function* () { yield* parts; })(), text: Promise.resolve('Done.'), totalUsage: Promise.resolve({}), finishReason: Promise.resolve('stop') });
  mockStreamText.mockReturnValueOnce(stream([{ type: 'start-step' }, { type: 'error', error: refused }])).mockReturnValueOnce(stream([{ type: 'start-step' }]));
  const result = await runAgentLoop({
    model: model(), system: '', tools: {}, stopWhen: () => false,
    messages: [{ role: 'user', content: [{ type: 'text', text: 'Look' }, { type: 'image', image: 'aGk=' }] }],
  });
  expect(result.text).toBe('Done.');
  const sent = JSON.stringify(mockStreamText.mock.calls[1]![0].messages);
  expect(sent).toContain('You cannot see this picture');
  expect(sent).not.toContain('aGk=');
});
