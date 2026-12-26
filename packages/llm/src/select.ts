import { createAnthropic } from '@ai-sdk/anthropic';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createGoogleGenerativeAI } from '@ai-sdk/google';
import { createOpenAI } from '@ai-sdk/openai';
import type { LanguageModelV3, SharedV3ProviderOptions } from '@ai-sdk/provider';
import { defaultSettingsMiddleware, wrapLanguageModel, type LanguageModel, type LanguageModelMiddleware } from 'ai';
import type { ReasoningEffort } from '@ujima/shared';
import { clampReasoningEffortForProvider, isClaude5OrLater, isKeylessProviderKind, isRouterKind, ROUTERS } from '@ujima/shared';
import { createCodexResponsesModel, type CodexTokenSource } from './codex-responses.js';
import { createClaudeCodeModel } from './claude-code-sdk.js';
import { LLMError, PROVIDER_KINDS, type ProviderKind } from './types.js';

const DEFAULT_OLLAMA_BASE_URL = 'http://127.0.0.1:11434/v1';
const DEEPSEEK_BASE_URL = 'https://api.deepseek.com/v1';

/**
 * Default OpenAI-compatible base URL for kinds that expose a `/v1/models`
 * endpoint. Returns `undefined` for kinds whose model list is not discoverable
 * via the OpenAI shape (anthropic, google native SDKs, codex).
 */
export function getDefaultOpenAiCompatBaseUrl(kind: ProviderKind): string | undefined {
  if (isRouterKind(kind)) return ROUTERS[kind].baseUrl;
  switch (kind) {
    case 'openai': return 'https://api.openai.com/v1';
    case 'meta': return 'https://api.meta.ai/v1';
    case 'ollama': return DEFAULT_OLLAMA_BASE_URL;
    case 'deepseek': return DEEPSEEK_BASE_URL;
    case 'xai': return 'https://api.x.ai/v1';
    case 'mistral': return 'https://api.mistral.ai/v1';
    case 'kimi': return 'https://api.moonshot.ai/v1';
    case 'zhipu': return 'https://open.bigmodel.cn/api/paas/v4';
    default: return undefined;
  }
}

function reasoningSettings(
  kind: ProviderKind,
  reasoningEffort?: ReasoningEffort,
  modelId?: string,
) {
  const effort = clampReasoningEffortForProvider(kind, reasoningEffort, modelId);
  if (effort === 'none') return null;
  if (kind === 'google') {
    return defaultSettingsMiddleware({
      settings: {
        providerOptions: {
          google: {
            thinkingConfig: {
              thinkingLevel: effort === 'extra_high' ? 'high' : effort,
              includeThoughts: true,
            },
          },
        },
      },
    });
  }

  const openAiEffort = effort === 'extra_high' ? 'xhigh' : effort;
  if (kind === 'anthropic') {
    return defaultSettingsMiddleware({
      settings: {
        providerOptions: {
          anthropic: {
            effort: (openAiEffort === 'xhigh' ? 'high' : openAiEffort) as 'low' | 'medium' | 'high',
          },
        },
      },
    });
  }

  return defaultSettingsMiddleware({
    settings: {
      providerOptions: {
        openai: {
          reasoningEffort: openAiEffort as 'low' | 'medium' | 'high' | 'xhigh',
          // The installed adapter does not know these models, and would leave the effort out.
          ...(/^gpt-([6-9]|\d\d)/.test(modelId ?? '') && { forceReasoning: true }),
        },
      },
    },
  });
}

/**
 * Enables provider-native reasoning defaults for **official** SDK adapters only.
 *
 * Do **not** apply this to OpenAI-*compatible* HTTP proxies (Moonshot, Zhipu, OpenRouter,
 * DeepSeek, etc.): `providerOptions.openai.reasoningEffort` is forwarded and can put the
 * remote model into "thinking" mode that requires `reasoning_content` to be echoed on every
 * follow-up turn. Our chat history is rebuilt from persisted {@link Message} rows, so we
 * only enable this where we also persist reasoning (see orchestrator `reasoningContent`).
 */
function withReasoning(
  model: LanguageModel,
  kind: ProviderKind,
  reasoningEffort?: ReasoningEffort,
  modelId?: string,
): LanguageModel {
  const middleware = reasoningSettings(kind, reasoningEffort, modelId);
  if (!middleware) return model;
  return wrapLanguageModel({
    model: model as LanguageModelV3,
    middleware,
  }) as LanguageModel;
}

/**
 * For models that always think, which counts towards their limit of tokens.
 * Claude 5 and later also reject sampling settings, and Meta advises against
 * them. The installed Anthropic adapter does not know the new Claude ids: it
 * would send the temperature and stop every reply at 4,096 tokens.
 */
const roomToThink: LanguageModelMiddleware = {
  specificationVersion: 'v3',
  transformParams: async ({ params }) => ({
    ...params,
    temperature: undefined,
    topP: undefined,
    topK: undefined,
    maxOutputTokens: params.maxOutputTokens === undefined ? 128_000 : params.maxOutputTokens + 16_000,
  }),
};

/**
 * Put this in the `providerOptions` of the last message that the next request
 * will repeat unchanged. Only Anthropic models read it.
 */
export const PROMPT_CACHE_BOUNDARY = {
  anthropic: { cacheControl: { type: 'ephemeral' } },
} satisfies SharedV3ProviderOptions;

function markCacheBoundary<T extends { providerOptions?: SharedV3ProviderOptions }>(item: T): T {
  return {
    ...item,
    providerOptions: {
      ...item.providerOptions,
      anthropic: { ...item.providerOptions?.anthropic, ...PROMPT_CACHE_BOUNDARY.anthropic },
    },
  };
}

/**
 * Marks the tools, the system prompt and the latest message of every agent
 * step. With the caller's own marker at the end of the history that makes
 * four, which is the most Anthropic accepts. A call without tools runs once,
 * so a cache write would only cost more.
 */
const cacheAgentPrompt: LanguageModelMiddleware = {
  specificationVersion: 'v3',
  transformParams: async ({ params }) => {
    // MCP servers may list their tools in another order next time.
    const tools = [...(params.tools ?? [])].sort((left, right) => (left.name < right.name ? -1 : 1));
    const lastTool = tools.at(-1);
    if (lastTool?.type !== 'function') return params;
    const lastIndex = params.prompt.length - 1;
    return {
      ...params,
      tools: [...tools.slice(0, -1), markCacheBoundary(lastTool)],
      prompt: params.prompt.map((message, index) =>
        index === lastIndex || (index === 0 && message.role === 'system') ? markCacheBoundary(message) : message),
    };
  },
};

/**
 * For services that pass a request on to many makers. Some of their models
 * refuse a temperature. And the OpenAI adapter takes a bare id such as
 * `gpt-5.4` for a model of OpenAI itself, and would send it a `developer`
 * message in place of the system prompt.
 */
const plainChat: LanguageModelMiddleware = {
  specificationVersion: 'v3',
  transformParams: async ({ params }) => ({
    ...params,
    temperature: undefined,
    providerOptions: {
      ...params.providerOptions,
      openai: { ...params.providerOptions?.openai, forceReasoning: false, systemMessageMode: 'system' },
    },
  }),
};

/** The adapter does not know these models. Meta keeps no copy, so each step sends the thinking of the earlier ones back. */
const META_SETTINGS = defaultSettingsMiddleware({
  settings: { providerOptions: { openai: { forceReasoning: true, store: false } } },
});

/** What to add to a request, so that the service caches the prompt of a Claude model. The others need nothing for it. */
const CACHE_CLAUDE: Partial<Record<ProviderKind, object>> = {
  vercel: { caching: 'auto' },
  requesty: { requesty: { auto_cache: true } },
};

/** As in {@link cacheAgentPrompt}, a call without tools runs once and is not worth a cache write. */
function fetchWithClaudeCache(kind: ProviderKind, modelId: string): typeof fetch | undefined {
  const extra = CACHE_CLAUDE[kind];
  if (!extra || !modelId.includes('claude')) return undefined;
  return ((url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { tools?: unknown[] };
    return fetch(url, body.tools?.length ? { ...init, body: JSON.stringify({ ...body, ...extra }) } : init);
  }) as typeof fetch;
}

export interface SelectLanguageModelInput {
  /** Provider kind. See {@link ProviderKind}. */
  kind: ProviderKind;
  /** Model id (e.g. `claude-opus-4-7`, `gpt-4o-mini`, `anthropic/claude-opus-4-7`). */
  modelId: string;
  /** Working directory used by providers that need a repo-local app-server. */
  cwd?: string;
  /** API key. Required unless {@link isKeylessProviderKind}. */
  apiKey?: string;
  /** The ChatGPT sign-in of this computer, for `openai-codex`. It is used before `apiKey`. */
  codexToken?: CodexTokenSource;
  /** Custom base URL. Hosted kinds default to their public address; `ollama` defaults to `http://127.0.0.1:11434/v1`. */
  baseUrl?: string;
  reasoningEffort?: ReasoningEffort;
}

/**
 * Resolve a provider kind + model id to an AI SDK {@link LanguageModel}.
 *
 * This is the single canonical entrypoint for LLM selection. Every code path
 * that runs an agent turn — the `/api/runs` AiService, the legacy task runner
 * under `engine='ai-sdk'`, the conflict referee, the task promoter — goes
 * through here.
 *
 * Adding a new provider is one branch + one `PROVIDER_KINDS` entry; if the
 * provider is OpenAI-compatible it's a base-URL-only change with zero new
 * dependencies.
 */
export function selectLanguageModel(input: SelectLanguageModelInput): LanguageModel {
  if (!PROVIDER_KINDS.includes(input.kind)) {
    throw new LLMError('unsupported_kind', `Unsupported provider kind "${input.kind}"`);
  }

  if (input.kind === 'openai-codex') {
    const accessToken =
      input.codexToken ?? input.apiKey ?? process.env.UJIMA_CODEX_ACCESS_TOKEN ?? process.env.CHATGPT_ACCESS_TOKEN;
    if (!accessToken) {
      throw new LLMError('not_configured', 'openai-codex responses transport requires apiKey or UJIMA_CODEX_ACCESS_TOKEN');
    }

    return withReasoning(
      createCodexResponsesModel({
        modelId: input.modelId,
        accessToken,
        baseUrl: input.baseUrl,
      }),
      input.kind,
      input.reasoningEffort,
      input.modelId,
    );
  }

  if (input.kind === 'anthropic-claude-code') {
    // Claude Code auth is handled by the SDK reading ~/.claude/ credentials
    // The SDK launches the `claude` CLI as a subprocess which handles auth internally
    return createClaudeCodeModel({
      modelId: input.modelId,
      cwd: input.cwd,
      reasoningEffort: input.reasoningEffort,
    });
  }

  // The OpenAI SDK requires a non-empty key even for servers that ignore it.
  const apiKey = input.apiKey ?? (isKeylessProviderKind(input.kind) ? input.kind : undefined);
  if (!apiKey) throw new LLMError('not_configured', `${input.kind} provider requires apiKey`);
  const reasoning = (model: LanguageModel) =>
    withReasoning(model, input.kind, input.reasoningEffort, input.modelId);
  const baseURL = input.baseUrl ?? getDefaultOpenAiCompatBaseUrl(input.kind);

  switch (input.kind) {
    case 'anthropic': {
      return reasoning(
        wrapLanguageModel({
          model: createAnthropic({ apiKey, baseURL: input.baseUrl }).messages(input.modelId),
          middleware: isClaude5OrLater(input.modelId) ? [cacheAgentPrompt, roomToThink] : cacheAgentPrompt,
        }),
      );
    }
    case 'openai':
      return reasoning(createOpenAI({ apiKey, baseURL: input.baseUrl }).responses(input.modelId));
    case 'meta':
      return reasoning(
        wrapLanguageModel({
          model: createOpenAI({ apiKey, baseURL }).responses(input.modelId),
          middleware: [META_SETTINGS, roomToThink],
        }),
      );
    case 'google':
      return reasoning(createGoogleGenerativeAI({ apiKey, baseURL: input.baseUrl }).languageModel(input.modelId));
    case 'deepseek':
      // DeepSeek's direct chat API rejects multimodal `image_url`
      // blocks. The official SDK silently drops non-text parts so the
      // run still completes against the sender's text + inventory
      // block; vision-capable DeepSeek lives behind OpenRouter.
      return createDeepSeek({ apiKey, baseURL }).chat(input.modelId);
    case 'openrouter':
    case 'ollama':
    case 'xai':
    case 'mistral':
    case 'kimi':
    case 'zhipu':
      return createOpenAI({ apiKey, baseURL }).chat(input.modelId);
    case 'vercel':
    case 'requesty':
    case 'kilo':
    case 'poe':
    case 'edenai':
      return wrapLanguageModel({
        model: createOpenAI({ apiKey, baseURL, fetch: fetchWithClaudeCache(input.kind, input.modelId) }).chat(input.modelId),
        middleware: isClaude5OrLater(input.modelId) ? [plainChat, roomToThink] : plainChat,
      });
  }

  const exhaustive: never = input.kind;
  throw new LLMError('unsupported_kind', `unreachable: ${String(exhaustive)}`);
}
