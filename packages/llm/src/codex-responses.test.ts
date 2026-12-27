import { generateText, streamText } from 'ai';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LanguageModelV3 } from '@ai-sdk/provider';
import { createCodexResponsesModel, readCodexToken } from './codex-responses.js';
import { allowCodexSockets } from './protocols/codex-sockets.js';
import { selectLanguageModel } from './select.js';

/** Fails to connect, unless a test sets the frames the server answers with. */
const FakeWebSocket = vi.hoisted(() => class {
  static OPEN = 1;
  static frames: string[] | null = null;
  readyState = 0;
  private listeners = new Map<string, Set<(...args: any[]) => void>>();

  constructor() {
    queueMicrotask(() => {
      if (FakeWebSocket.frames) this.emit('open');
      else this.emit('error', new Error('socket unavailable'));
    });
  }

  once(event: string, listener: (...args: any[]) => void): this {
    const once = (...args: any[]) => {
      this.off(event, once);
      listener(...args);
    };
    return this.on(event, once);
  }

  on(event: string, listener: (...args: any[]) => void): this {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
    return this;
  }

  off(event: string, listener: (...args: any[]) => void): this {
    this.listeners.get(event)?.delete(listener);
    return this;
  }

  terminate(): void {
    this.readyState = 3;
  }

  close(): void {
    this.readyState = 3;
  }

  send(_payload: string, callback?: (error?: Error) => void): void {
    callback?.();
    for (const frame of FakeWebSocket.frames ?? []) this.emit('message', Buffer.from(frame), false);
  }

  private emit(event: string, ...args: any[]): void {
    for (const listener of this.listeners.get(event) ?? []) listener(...args);
  }
});

vi.mock('ws', () => ({ default: FakeWebSocket }));

describe('readCodexToken', () => {
  const token = (claims: object) => `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;

  it('finds the account and the end of a token', () => {
    expect(readCodexToken(token({ exp: 60, 'https://api.openai.com/auth': { chatgpt_account_id: 'acc' } }))).toEqual({
      accountId: 'acc',
      endsAt: 60_000,
    });
    expect(readCodexToken('not-a-jwt')).toEqual({});
  });
});

describe('createCodexResponsesModel', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    FakeWebSocket.frames = null;
    allowCodexSockets();
  });

  const prompt: Parameters<LanguageModelV3['doStream']>[0] = {
    prompt: [{ role: 'user', content: [{ type: 'text', text: 'hi' }] }],
  };
  const codexModel = () =>
    createCodexResponsesModel({
      modelId: 'gpt-5.4-mini',
      accessToken: 'token',
      baseUrl: 'https://codex.test/backend-api/codex',
    }) as LanguageModelV3;

  it.each([
    [{ detail: 'The usage limit has been reached' }, 'Codex returned 429: The usage limit has been reached'],
    [
      { error: { code: 'usage_limit_reached', message: 'Resets at 5pm' } },
      'Codex returned 429: usage_limit_reached: Resets at 5pm',
    ],
    [
      { error: { type: 'usage_limit_reached', message: 'The usage limit has been reached.', resets_at: Date.parse('2027-01-15T17:20') / 1000 } },
      'Codex returned 429: The usage limit has been reached. It resets on January 15 at 5:20 PM',
    ],
  ])('reports the status and message of the server when it refuses the request', async (body, message) => {
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status: 429 }));
    await expect(codexModel().doStream(prompt)).rejects.toMatchObject({
      name: 'AI_APICallError',
      statusCode: 429,
      isRetryable: true,
      message,
    });
  });

  it('streams over the socket without a second HTTP request', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    FakeWebSocket.frames = [
      '{"type":"response.created","response":{"id":"resp_ws","created_at":1,"model":"gpt-5.4-mini"}}',
      '{"type":"response.output_text.delta","item_id":"msg_ws","delta":"over the socket"}',
      '{"type":"response.incomplete","response":{"incomplete_details":{"reason":"max_output_tokens"},"usage":{"input_tokens":1,"output_tokens":2}}}',
    ];
    const result = streamText({ model: codexModel(), prompt: 'hi' });
    expect(await result.text).toBe('over the socket');
    expect(await result.finishReason).toBe('length');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('keeps the error code of a failed stream, which compaction looks for', async () => {
    FakeWebSocket.frames = [
      '{"type":"response.failed","response":{"error":{"code":"context_length_exceeded","message":"Your input exceeds the context window of this model."}}}',
    ];
    const { stream } = await codexModel().doStream(prompt);
    await expect(stream.pipeTo(new WritableStream())).rejects.toMatchObject({
      name: 'AI_APICallError',
      message: 'context_length_exceeded: Your input exceeds the context window of this model.',
    });
  });

  it('replays prior assistant content instead of Codex item references', async () => {
    let requestBody: any;
    vi.stubGlobal('fetch', async (_request: Parameters<typeof fetch>[0], init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({
        id: 'resp_test',
        created_at: Math.floor(Date.now() / 1000),
        model: 'gpt-5.4-mini',
        status: 'completed',
        output: [
          {
            id: 'msg_new',
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'ok', annotations: [] }],
          },
        ],
        usage: { input_tokens: 1, output_tokens: 1 },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const model = createCodexResponsesModel({
      modelId: 'gpt-5.4-mini',
      accessToken: 'token',
      baseUrl: 'https://codex.test/backend-api/codex',
    });

    await generateText({
      model,
      messages: [
        {
          role: 'assistant',
          content: [
            {
              type: 'text',
              text: 'old answer',
              providerOptions: { openai: { itemId: 'msg_old' } },
            },
          ],
        },
        { role: 'user', content: 'follow up' },
      ],
    });

    expect(requestBody.store).toBe(false);
    expect(requestBody.input.some((item: any) => item.type === 'item_reference')).toBe(false);
    expect(requestBody.input.some((item: any) => item.role === 'assistant')).toBe(true);
  });

  it('omits max_output_tokens on Codex responses requests', async () => {
    let requestBody: any;
    vi.stubGlobal('fetch', async (_request: Parameters<typeof fetch>[0], init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({
        id: 'resp_test',
        created_at: Math.floor(Date.now() / 1000),
        model: 'gpt-5.4-mini',
        status: 'completed',
        output: [
          {
            id: 'msg_new',
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'ok', annotations: [] }],
          },
        ],
        usage: { input_tokens: 1, output_tokens: 1 },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const model = createCodexResponsesModel({
      modelId: 'gpt-5.4-mini',
      accessToken: 'token',
      baseUrl: 'https://codex.test/backend-api/codex',
    });

    await generateText({
      model,
      prompt: 'hi',
      maxOutputTokens: 321,
    });

    expect(requestBody.max_output_tokens).toBeUndefined();
  });

  it('preserves encrypted reasoning item ids but regenerates ordinary response item ids', async () => {
    let requestBody: any;
    vi.stubGlobal('fetch', async (_request: Parameters<typeof fetch>[0], init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({
        id: 'resp_test',
        created_at: Math.floor(Date.now() / 1000),
        model: 'gpt-5.4-mini',
        status: 'completed',
        output: [
          {
            id: 'msg_new',
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'ok', annotations: [] }],
          },
        ],
        usage: { input_tokens: 1, output_tokens: 1 },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const model = createCodexResponsesModel({
      modelId: 'gpt-5.4-mini',
      accessToken: 'token',
      baseUrl: 'https://codex.test/backend-api/codex',
    });

    await generateText({
      model,
      messages: [
        {
          role: 'assistant',
          content: [
            {
              type: 'reasoning',
              text: 'prior thinking',
              providerOptions: { openai: { itemId: 'rs_old', reasoningEncryptedContent: 'enc' } },
            },
            {
              type: 'text',
              text: 'old answer',
              providerOptions: { openai: { itemId: 'msg_old' } },
            },
          ],
        },
        { role: 'user', content: 'follow up' },
      ],
    });

    expect(requestBody.input.some((item: any) => item.id === 'rs_old')).toBe(true);
    expect(requestBody.input.some((item: any) => item.id === 'msg_old')).toBe(false);
    const replayedReasoning = requestBody.input.find((item: any) => item.type === 'reasoning');
    expect(replayedReasoning).toMatchObject({ id: 'rs_old', encrypted_content: 'enc' });
  });

  it('falls back to HTTP streaming when WebSocket never opens', async () => {
    vi.stubGlobal('fetch', async () => new Response(
      [
        'data: {"type":"response.created","response":{"id":"resp_http","created_at":1,"model":"gpt-5.4-mini"}}\n\n',
        'data: {"type":"response.output_text.delta","item_id":"msg_http","delta":"http fallback"}\n\n',
        'data: {"type":"response.completed","response":{"usage":{"input_tokens":1,"output_tokens":2}}}\n\n',
        'data: [DONE]\n\n',
      ].join(''),
      { status: 200, headers: { 'content-type': 'text/event-stream' } },
    ));

    const model = createCodexResponsesModel({
      modelId: 'gpt-5.4-mini',
      accessToken: 'token',
      baseUrl: 'https://codex.test/backend-api/codex',
    });

    const result = streamText({ model, prompt: 'hi' });
    expect(await result.text).toBe('http fallback');
  });

  it.each(['gpt-5.4-mini', 'gpt-6-luna'])('forwards reasoning settings for %s like the normal openai path', async (modelId) => {
    let requestBody: any;
    vi.stubGlobal('fetch', async (_request: Parameters<typeof fetch>[0], init?: RequestInit) => {
      requestBody = JSON.parse(String(init?.body));
      return new Response(JSON.stringify({
        id: 'resp_test',
        created_at: Math.floor(Date.now() / 1000),
        model: 'gpt-5.4-mini',
        status: 'completed',
        output: [
          {
            id: 'msg_new',
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: 'ok', annotations: [] }],
          },
        ],
        usage: { input_tokens: 1, output_tokens: 1 },
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });

    const model = selectLanguageModel({
      kind: 'openai-codex',
      modelId,
      apiKey: 'token',
      reasoningEffort: 'high',
      baseUrl: 'https://codex.test/backend-api/codex',
    });

    await generateText({
      model,
      prompt: 'hi',
    });

    expect(requestBody.reasoning).toEqual({ effort: 'high', summary: 'auto' });
    expect(requestBody.include).toEqual(['reasoning.encrypted_content']);
  });
});
