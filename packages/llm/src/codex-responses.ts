import { createHash } from 'node:crypto';
import type { LanguageModel } from 'ai';
import WebSocket from 'ws';
import {
  isOpenAIResponsesTerminalEvent,
  parseOpenAIResponsesEvent,
  shouldUseOpenAIResponsesSocket,
  stripOpenAIResponsesTransportFields,
  type OpenAIResponsesRequestBody,
} from './protocols/openai-responses.js';
import { OpenAIResponsesLanguageModel } from './protocols/openai-responses-language-model.js';

const CODEX_RESPONSES_BASE_URL = 'https://chatgpt.com/backend-api/codex';
const RESPONSES_WS_PROTOCOL = 'responses_websockets=2026-02-06';
const CODEX_WS_ATTEMPTS = 3;
const CODEX_WS_CONNECT_TIMEOUT_MS = 15_000;
const CODEX_WS_IDLE_TIMEOUT_MS = 5 * 60_000;

interface CodexResponsesOptions {
  modelId: string;
  accessToken: string;
  baseUrl?: string;
}

export function createCodexResponsesModel(options: CodexResponsesOptions): LanguageModel {
  return new OpenAIResponsesLanguageModel(options.modelId, {
    preserveItemIds: false,
    supportsMaxOutputTokens: false,
    url: `${options.baseUrl ?? CODEX_RESPONSES_BASE_URL}/responses`,
    fetch: codexFetch(options.accessToken),
  }) as unknown as LanguageModel;
}

/**
 * Codex answers over a WebSocket. When the socket delivers nothing, the same
 * request goes over HTTP, whose response carries the server's real status and
 * message if the server is what refused it.
 */
function codexFetch(accessToken: string): typeof fetch {
  const accountId = envAccountId() ?? extractAccountId(accessToken);
  const sessionId = stableCodexSessionId(accessToken, accountId);

  return async (request, init) => {
    const headers = new Headers(init?.headers);
    headers.set('authorization', `Bearer ${accessToken}`);
    headers.set('originator', 'ujima');
    headers.set('User-Agent', 'ujima');
    headers.set('session-id', sessionId);
    if (accountId) headers.set('ChatGPT-Account-Id', accountId);

    const signal = init?.signal ?? undefined;
    const target = shouldUseOpenAIResponsesSocket(request, init);
    for (let attempt = 0; target && attempt < CODEX_WS_ATTEMPTS; attempt += 1) {
      try {
        return new Response(await openSocketStream(target.url, headers, target.body, signal), {
          headers: { 'content-type': 'text/event-stream' },
        });
      } catch (error) {
        if (signal?.aborted) throw error;
      }
    }
    return fetch(request, { ...init, headers });
  };
}

export function stableCodexSessionId(accessToken: string, accountId: string | undefined): string {
  const seed = `ujima:${accountId || accessToken}`;
  const hex = createHash('sha256').update(seed).digest('hex');
  const variant = ((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

/** Resolves on the server's first frame, so a failure before that leaves the caller free to retry. */
function openSocketStream(
  url: URL,
  headersInit: Headers,
  body: OpenAIResponsesRequestBody,
  signal: AbortSignal | undefined,
): Promise<ReadableStream<Uint8Array>> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const headers: Record<string, string> = Object.fromEntries(headersInit);
    headers['openai-beta'] ??= RESPONSES_WS_PROTOCOL;
    delete headers['content-length'];
    const socket = new WebSocket(url.toString().replace(/^http/, 'ws'), {
      headers,
      handshakeTimeout: CODEX_WS_CONNECT_TIMEOUT_MS,
    });

    const encoder = new TextEncoder();
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    let started = false;
    let done = false;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;

    const release = () => {
      done = true;
      clearTimeout(idleTimer);
      signal?.removeEventListener('abort', onAbort);
      socket.terminate();
    };
    const fail = (error: Error) => {
      if (done) return;
      release();
      if (started) controller.error(error);
      else reject(error);
    };
    const onAbort = () => fail(new DOMException('Aborted', 'AbortError'));
    const resetIdle = () => {
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => fail(new Error('Codex WebSocket idle timeout')), CODEX_WS_IDLE_TIMEOUT_MS);
    };
    const stream = new ReadableStream<Uint8Array>({
      start: (c) => {
        controller = c;
      },
      cancel: release,
    });

    signal?.addEventListener('abort', onAbort, { once: true });
    socket.on('error', fail);
    socket.on('close', (code: number, reason: Buffer) =>
      fail(new Error(`Codex WebSocket closed (${code}: ${reason.toString()})`)),
    );
    socket.on('open', () => {
      resetIdle();
      const payload = { type: 'response.create', ...stripOpenAIResponsesTransportFields(body) };
      socket.send(JSON.stringify(payload), (error?: Error) => {
        if (error) fail(error);
      });
    });
    socket.on('message', (data: WebSocket.RawData, isBinary: boolean) => {
      if (done) return;
      if (isBinary) {
        fail(new Error('Unexpected binary Codex WebSocket frame'));
        return;
      }
      resetIdle();
      if (!started) {
        started = true;
        resolve(stream);
      }
      const text = data.toString();
      controller.enqueue(encoder.encode(`data: ${text.replace(/\r?\n/g, '\ndata: ')}\n\n`));
      const event = parseOpenAIResponsesEvent(text);
      if (event && isOpenAIResponsesTerminalEvent(event)) {
        release();
        controller.close();
      }
    });
  });
}

function envAccountId(): string | undefined {
  return process.env.UJIMA_CODEX_ACCOUNT_ID ?? process.env.CHATGPT_ACCOUNT_ID;
}

function extractAccountId(token: string): string | undefined {
  const payload = token.split('.')[1];
  if (!payload) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
      chatgpt_account_id?: string;
      organizations?: { id?: string }[];
      'https://api.openai.com/auth'?: { chatgpt_account_id?: string };
    };
    return claims.chatgpt_account_id ?? claims['https://api.openai.com/auth']?.chatgpt_account_id ?? claims.organizations?.[0]?.id;
  } catch {
    return undefined;
  }
}
