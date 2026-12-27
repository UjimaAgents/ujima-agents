import { describe, expect, it } from 'vitest';
import { LLMError } from '@ujima/llm';
import {
  describeRunFailure,
  errorMessage,
  friendlyProviderErrorMessage,
  runFailureContextForMember,
} from './error-message.js';

function apiCallError(statusCode: number, responseBody = '', url = 'https://api.openai.com/v1/responses') {
  const error = new Error(`HTTP ${statusCode}`) as Error & Record<string, unknown>;
  error.name = 'AI_APICallError';
  error.statusCode = statusCode;
  error.responseBody = responseBody;
  error.url = url;
  return error;
}

function connectionRefused() {
  return new TypeError('fetch failed', {
    cause: Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:11434'), { code: 'ECONNREFUSED' }),
  });
}

describe('describeRunFailure', () => {
  it('maps 401 to the update-your-key copy', () => {
    const failure = describeRunFailure(apiCallError(401, '{"error":"bad key"}'), {
      agentName: 'Senior Engineer',
      providerKind: 'anthropic',
    });
    expect(failure).toMatchObject({
      code: 'auth',
      message: 'Anthropic rejected the API key. Update it in Settings → Providers, then retry.',
    });
    expect(failure.detail).toContain('bad key');
  });

  it('maps connection refused on Ollama to the "ollama serve" copy with the default base URL', () => {
    const failure = describeRunFailure(connectionRefused(), { providerKind: 'ollama', model: 'llama3.1' });
    expect(failure).toMatchObject({
      code: 'unreachable',
      message: 'Can\'t reach Ollama at http://127.0.0.1:11434. Start it with "ollama serve", then retry.',
    });
  });

  it('uses the configured base URL for unreachable non-Ollama providers', () => {
    const failure = describeRunFailure(connectionRefused(), {
      providerKind: 'openrouter',
      baseUrl: 'http://localhost:9000/v1',
    });
    expect(failure.message).toBe("Can't reach OpenRouter at http://localhost:9000. Check that it's running or change its address in Settings → Providers.");
  });

  it('maps 429 to rate-limit copy', () => {
    expect(describeRunFailure(apiCallError(429), { providerKind: 'openai' }).message).toBe(
      'OpenAI is rate-limiting requests. Wait a minute, then retry.',
    );
  });

  it("shows the server's reason for providers that use a local sign-in", () => {
    const limit = Object.assign(apiCallError(429), { message: 'Codex returned 429: The usage limit has been reached' });
    expect(describeRunFailure(limit, { providerKind: 'openai-codex' }).message).toBe(
      'OpenAI Codex is limiting your usage. Choose a fallback model in Settings → Providers. (Codex returned 429: The usage limit has been reached)',
    );
    const signedOut = Object.assign(apiCallError(401), { message: 'Codex returned 401: Unauthorized' });
    expect(describeRunFailure(signedOut, { providerKind: 'openai-codex' }).message).toBe(
      'OpenAI Codex rejected your sign-in. Reconnect it in Settings → Providers, then retry. (Codex returned 401: Unauthorized)',
    );
  });

  it('maps not_configured to the add-a-provider copy naming the agent', () => {
    const failure = describeRunFailure(new LLMError('not_configured', 'Role is missing a provider'), {
      agentName: 'Senior Engineer',
    });
    expect(failure).toMatchObject({
      code: 'not_configured',
      message: 'No model provider is connected for Senior Engineer. Add one in Settings → Providers.',
    });
  });

  it('maps an Ollama missing model to the pull hint (covers the llama3.1 default)', () => {
    const failure = describeRunFailure(
      apiCallError(404, '{"error":{"message":"model \\"llama3.1\\" not found, try pulling it first"}}', 'http://127.0.0.1:11434/v1/chat/completions'),
      { providerKind: 'ollama', model: 'llama3.1' },
    );
    expect(failure).toMatchObject({
      code: 'model_not_found',
      message: 'Model "llama3.1" isn\'t available on Ollama. Pick another model in Settings → Team, or run: ollama pull llama3.1',
    });
  });

  it('maps a missing OpenAI model without the pull hint', () => {
    expect(
      describeRunFailure(apiCallError(404, '{"error":{"code":"model_not_found"}}'), {
        providerKind: 'openai',
        model: 'gpt-9',
      }).message,
    ).toBe('Model "gpt-9" isn\'t available on OpenAI. Pick another model in Settings → Team.');
  });

  it('leaves unclassified errors on the existing errorMessage path', () => {
    const err = new Error('tool exploded');
    expect(describeRunFailure(err)).toEqual({ message: errorMessage(err), detail: 'tool exploded' });
  });
});

describe('friendlyProviderErrorMessage', () => {
  it('returns null for unknown codes', () => {
    expect(friendlyProviderErrorMessage('unknown')).toBeNull();
  });
});

describe('runFailureContextForMember', () => {
  const team = {
    getAgent: (name: string) => (name === 'Senior Engineer' ? { roleName: 'senior-engineer' } : undefined),
    getRole: (name: string) => (name === 'senior-engineer' ? { provider: 'ollama', model: 'llama3.1' } : undefined),
    getProvider: (name: string) => (name === 'ollama' ? { kind: 'ollama', baseUrl: 'http://box:11434/v1' } : undefined),
  };

  it('resolves provider kind, model and base URL from member → role → provider', () => {
    expect(runFailureContextForMember(team, { id: 'Senior Engineer', name: 'Senior Engineer' })).toEqual({
      agentName: 'Senior Engineer',
      providerKind: 'ollama',
      baseUrl: 'http://box:11434/v1',
      model: 'llama3.1',
    });
  });

  it('prefers member overrides', () => {
    expect(
      runFailureContextForMember(team, { id: 'Senior Engineer', name: 'Senior Engineer', llm: 'openai', model: 'gpt-5.4' }),
    ).toMatchObject({ providerKind: 'openai', model: 'gpt-5.4' });
  });
});
