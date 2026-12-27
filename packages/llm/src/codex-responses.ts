import { randomUUID } from 'node:crypto';
import type { LanguageModel } from 'ai';
import { codexSockets } from './protocols/codex-sockets.js';
import { shouldUseOpenAIResponsesSocket } from './protocols/openai-responses.js';
import { OpenAIResponsesLanguageModel } from './protocols/openai-responses-language-model.js';

export const CODEX_BASE_URL = 'https://chatgpt.com/backend-api/codex';

/** A fixed token, or a function that is asked before each request. It gets the token that Codex just refused. */
export type CodexTokenSource = string | ((rejected?: string) => Promise<string>);

interface CodexResponsesOptions {
  modelId: string;
  accessToken: CodexTokenSource;
  baseUrl?: string;
}

export function createCodexResponsesModel(options: CodexResponsesOptions): LanguageModel {
  return new OpenAIResponsesLanguageModel(options.modelId, {
    preserveItemIds: false,
    supportsMaxOutputTokens: false,
    url: `${options.baseUrl ?? CODEX_BASE_URL}/responses`,
    fetch: codexFetch(options.accessToken),
  }) as unknown as LanguageModel;
}

/**
 * Sends requests to Codex with the ChatGPT sign-in. When Codex refuses the token, a newer one gets one more try.
 * Answers of a model come over a WebSocket where that works, and everything else over HTTP.
 */
export function codexFetch(accessToken: CodexTokenSource): typeof fetch {
  const askOverSocket = codexSockets();
  const sessionId = randomUUID();

  const send = async (request: Parameters<typeof fetch>[0], init: RequestInit | undefined, token: string) => {
    const accountId = process.env.UJIMA_CODEX_ACCOUNT_ID ?? process.env.CHATGPT_ACCOUNT_ID ?? readCodexToken(token).accountId;
    const headers = new Headers(init?.headers);
    headers.set('authorization', `Bearer ${token}`);
    headers.set('originator', 'ujima');
    headers.set('User-Agent', 'ujima');
    if (!headers.has('session-id')) headers.set('session-id', sessionId);
    if (accountId) headers.set('ChatGPT-Account-Id', accountId);

    const question = shouldUseOpenAIResponsesSocket(request, init);
    const answer = question && (await askOverSocket(question.url, headers, question.body, init?.signal ?? undefined));
    if (answer) return new Response(answer, { headers: { 'content-type': 'text/event-stream' } });
    return fetch(request, { ...init, headers });
  };

  return async (request, init) => {
    if (typeof accessToken === 'string') return send(request, init, accessToken);
    const token = await accessToken();
    const response = await send(request, init, token);
    if (response.status !== 401) return response;
    // Without a newer token, the refusal of Codex says best what is wrong.
    const newer = await accessToken(token).catch(() => undefined);
    return newer ? send(request, init, newer) : response;
  };
}

/** What a token of a ChatGPT account says about itself. Empty for a token of another kind. */
export function readCodexToken(token: string): { accountId?: string; endsAt?: number } {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as {
      exp?: number;
      chatgpt_account_id?: string;
      organizations?: { id?: string }[];
      'https://api.openai.com/auth'?: { chatgpt_account_id?: string };
    };
    return {
      accountId:
        claims.chatgpt_account_id ??
        claims['https://api.openai.com/auth']?.chatgpt_account_id ??
        claims.organizations?.[0]?.id,
      endsAt: typeof claims.exp === 'number' ? claims.exp * 1000 : undefined,
    };
  } catch {
    return {};
  }
}
