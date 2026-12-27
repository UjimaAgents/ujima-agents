import { afterEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as UjimaLlm from '@ujima/llm';
import { resolveSpiritModel, defaultResolveProviderName, defaultResolveModelId } from './to-model-messages.js';

vi.mock('@ujima/llm', async (importOriginal) => ({
  ...(await importOriginal<typeof UjimaLlm>()),
  selectLanguageModel: vi.fn((input) => ({ input })),
}));

/**
 * Minimal fake `AgentTeamHandle` covering only the surface that
 * `resolveSpiritModel` touches. Avoids loading the real
 * `@ujima/framework` team builder for these unit tests.
 */
function buildTeam(input: {
  agentName: string;
  roleName: string;
  rolePreferredProvider: string;
  roleModel?: string;
  providers: Record<string, { kind: string; defaultModel?: string; authMode?: 'chatgpt' | 'claude-code'; models?: string[] }>;
}) {
  const agent = { id: input.agentName, name: input.agentName, roleName: input.roleName };
  const role = {
    name: input.roleName,
    provider: input.rolePreferredProvider,
    model: input.roleModel,
  };
  return {
    kind: 'ujima.agent-team' as const,
    workspace: { root: '/workspace' },
    providers: input.providers,
    getAgent: (name: string) => (name === input.agentName ? agent : undefined),
    getRole: (name: string) => (name === input.roleName ? role : undefined),
    getProvider: (name: string) => input.providers[name],
  } as unknown as Parameters<typeof resolveSpiritModel>[0]['team'];
}

// A probe stub that reports a fixed set of providers as reachable.
function probeOnly(...reachable: string[]) {
  return vi.fn(async (input: { providerName: string }) => reachable.includes(input.providerName));
}

afterEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

describe('resolveSpiritModel', () => {
  it('uses the preferred provider when it has a key (no probe)', async () => {
    const team = buildTeam({
      agentName: 'agent-1',
      roleName: 'engineer',
      rolePreferredProvider: 'deepseek',
      roleModel: 'deepseek-v4-flash',
      providers: {
        deepseek: { kind: 'deepseek', defaultModel: 'deepseek-v4-flash' },
        google: { kind: 'google', defaultModel: 'gemini-3.1-pro' },
      },
    });
    const getKey = vi.fn((_org: string, providerName: string) =>
      providerName === 'deepseek' ? 'deepseek-key' : null,
    );
    const probe = probeOnly('deepseek', 'google');
    const result = (await resolveSpiritModel({
      organizationId: 'org-1',
      memberId: 'agent-1',
      member: { id: 'agent-1', name: 'agent-1' },
      team,
      getProviderCredential: getKey,
      resolveProviderName: defaultResolveProviderName,
      resolveModelId: defaultResolveModelId,
      probeFallbackModel: probe,
    })) as unknown as { input: { kind: string; modelId: string } };

    expect(result.input.kind).toBe('deepseek');
    expect(getKey).toHaveBeenCalledWith('org-1', 'deepseek');
    // Preferred is used as-is — the probe is fallback-only.
    expect(probe).not.toHaveBeenCalled();
  });

  it('uses openai-codex when stale member preference says openai without an API key', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'ujima-codex-auth-'));
    try {
      await writeFile(
        join(homeDir, 'auth.json'),
        JSON.stringify({
          auth_mode: 'chatgpt',
          tokens: { access_token: 'token' },
        }),
      );
      vi.stubEnv('CODEX_HOME', homeDir);

      const team = buildTeam({
        agentName: 'agent-1',
        roleName: 'engineer',
        rolePreferredProvider: 'openai',
        providers: {
          openai: { kind: 'openai', defaultModel: 'gpt-5.4-mini' },
          'openai-codex': { kind: 'openai-codex', defaultModel: 'gpt-5.4-mini' },
        },
      });
      const result = (await resolveSpiritModel({
        organizationId: 'org-1',
        memberId: 'agent-1',
        member: { id: 'agent-1', name: 'agent-1', llm: 'openai', model: 'gpt-5.4-mini' },
        team,
        getProviderCredential: () => null,
        resolveProviderName: defaultResolveProviderName,
        resolveModelId: defaultResolveModelId,
        probeFallbackModel: probeOnly(),
      })) as unknown as { input: { kind: string; modelId: string } };

      expect(result.input.kind).toBe('openai-codex');
      expect(result.input.modelId).toBe('gpt-5.4-mini');
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('uses the OpenAI API when the Codex login is an API key', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'ujima-codex-auth-'));
    try {
      await writeFile(join(homeDir, 'auth.json'), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-fake' }));
      vi.stubEnv('CODEX_HOME', homeDir);
      const result = (await resolveSpiritModel({
        organizationId: 'org-1',
        memberId: 'agent-1',
        member: { id: 'agent-1', name: 'agent-1' },
        team: buildTeam({
          agentName: 'agent-1',
          roleName: 'engineer',
          rolePreferredProvider: 'openai-codex',
          providers: { 'openai-codex': { kind: 'openai-codex', defaultModel: 'gpt-5.4-mini' } },
        }),
        getProviderCredential: () => null,
        resolveProviderName: defaultResolveProviderName,
        resolveModelId: defaultResolveModelId,
      })) as unknown as { input: object };
      expect(result.input).toMatchObject({ kind: 'openai', apiKey: 'sk-fake', codexToken: undefined });
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('uses Claude Code when Anthropic has a local Claude login', async () => {
    const homeDir = await mkdtemp(join(tmpdir(), 'ujima-claude-auth-'));
    try {
      vi.stubEnv('CLAUDE_CODE_HOME', homeDir);
      await writeFile(
        join(homeDir, 'credentials.json'),
        JSON.stringify({ accessToken: 'token' }),
      );
      const team = buildTeam({
        agentName: 'agent-1',
        roleName: 'engineer',
        rolePreferredProvider: 'anthropic',
        providers: {
          anthropic: { kind: 'anthropic', defaultModel: 'claude-sonnet-4-6' },
          'anthropic-claude-code': { kind: 'anthropic-claude-code', authMode: 'claude-code', defaultModel: 'claude-sonnet-4-6' },
        },
      });
      const result = (await resolveSpiritModel({
        organizationId: 'org-1',
        memberId: 'agent-1',
        member: { id: 'agent-1', name: 'agent-1', llm: 'anthropic', model: 'claude-sonnet-4-6' },
        team,
        getProviderCredential: () => null,
        resolveProviderName: defaultResolveProviderName,
        resolveModelId: defaultResolveModelId,
        probeFallbackModel: probeOnly(),
      })) as unknown as { input: { kind: string; apiKey: string } };

      expect(result.input.kind).toBe('anthropic-claude-code');
      expect(result.input.apiKey).toBe('claude-code-session');
    } finally {
      await rm(homeDir, { recursive: true, force: true });
    }
  });

  it('uses a local Ollama provider that was saved without a key', async () => {
    const team = buildTeam({
      agentName: 'agent-1',
      roleName: 'engineer',
      rolePreferredProvider: 'ollama',
      roleModel: 'llama3.1',
      providers: { ollama: { kind: 'ollama' } },
    });
    const result = (await resolveSpiritModel({
      organizationId: 'org-1',
      memberId: 'agent-1',
      member: { id: 'agent-1', name: 'agent-1' },
      team,
      getProviderCredential: () => null,
      resolveProviderName: defaultResolveProviderName,
      resolveModelId: defaultResolveModelId,
    })) as unknown as { input: { kind: string; modelId: string; apiKey?: string } };

    expect(result.input).toMatchObject({ kind: 'ollama', modelId: 'llama3.1' });
    // An empty string would reach the SDK as a real (invalid) key.
    expect(result.input.apiKey).toBeUndefined();
  });

  describe('an agent set to Ollama, which nobody added in Settings', () => {
    const resolveOllama = (model?: string) =>
      resolveSpiritModel({
        organizationId: 'org-1',
        memberId: 'agent-1',
        member: { id: 'agent-1', name: 'agent-1', llm: 'ollama', model },
        team: buildTeam({
          agentName: 'agent-1',
          roleName: 'engineer',
          rolePreferredProvider: 'openai',
          providers: { openai: { kind: 'openai' } },
        }),
        getProviderCredential: () => null,
        resolveProviderName: defaultResolveProviderName,
        resolveModelId: defaultResolveModelId,
      });

    it('runs on the local server without a key', async () => {
      expect(await resolveOllama('qwen3:8b')).toMatchObject({
        input: { kind: 'ollama', modelId: 'qwen3:8b', apiKey: undefined },
      });
    });

    it('asks for a model, not for a key, when none is set', async () => {
      await expect(resolveOllama()).rejects.toMatchObject({
        code: 'model_not_found',
        message: expect.stringContaining('"ollama" has no model'),
      });
    });
  });

  it('throws when neither the preferred nor any fallback is usable', async () => {
    const team = buildTeam({
      agentName: 'agent-1',
      roleName: 'engineer',
      rolePreferredProvider: 'deepseek',
      providers: {
        deepseek: { kind: 'deepseek', defaultModel: 'deepseek-v4-flash' },
        google: { kind: 'google', defaultModel: 'gemini-3.1-pro' },
      },
    });
    const getKey = vi.fn(() => null);
    await expect(
      resolveSpiritModel({
        organizationId: 'org-1',
        memberId: 'agent-1',
        member: { id: 'agent-1', name: 'agent-1' },
        team,
        getProviderCredential: getKey,
        resolveProviderName: defaultResolveProviderName,
        resolveModelId: defaultResolveModelId,
        listConfiguredProviders: () => ({ deepseek: true, google: true }),
        probeFallbackModel: probeOnly(), // nothing reachable
      }),
    ).rejects.toThrow(/No usable provider|health check/i);
  });

  it('validates the fallback with a live probe and uses the first that passes', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const team = buildTeam({
      agentName: 'agent-1',
      roleName: 'engineer',
      rolePreferredProvider: 'google',
      roleModel: 'gemini-3.1-pro',
      providers: {
        deepseek: { kind: 'deepseek', defaultModel: 'deepseek-v4-flash' },
        google: { kind: 'google', defaultModel: 'gemini-3.1-pro' },
      },
    });
    const getKey = vi.fn((_org: string, providerName: string) =>
      providerName === 'deepseek' ? 'deepseek-key' : null,
    );
    const result = (await resolveSpiritModel({
      organizationId: 'org-1',
      memberId: 'agent-1',
      member: { id: 'agent-1', name: 'agent-1', llm: 'google', model: 'gemini-3.1-pro' },
      team,
      getProviderCredential: getKey,
      resolveProviderName: defaultResolveProviderName,
      resolveModelId: defaultResolveModelId,
      listConfiguredProviders: () => ({ deepseek: true, google: true }),
      probeFallbackModel: probeOnly('deepseek'),
    })) as unknown as { input: { kind: string; modelId: string } };

    // Fell back to deepseek on ITS default model (not the member's gemini model).
    expect(result.input.kind).toBe('deepseek');
    expect(result.input.modelId).toBe('deepseek-v4-flash');
    warn.mockRestore();
  });

  it('SKIPS an unreachable fallback (probe fails) and picks the next reachable one', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // ollama sorts/used first but is DOWN; deepseek is reachable.
    const team = buildTeam({
      agentName: 'agent-1',
      roleName: 'engineer',
      rolePreferredProvider: 'google',
      providers: {
        deepseek: { kind: 'deepseek', defaultModel: 'deepseek-v4-flash' },
        ollama: { kind: 'ollama', defaultModel: 'qwen2.5:0.5b' },
        google: { kind: 'google' },
      },
    });
    const getKey = vi.fn((_org: string, p: string) => (p === 'google' ? null : `${p}-key`));
    const probe = probeOnly('deepseek'); // ollama probe fails
    const result = (await resolveSpiritModel({
      organizationId: 'org-1',
      memberId: 'agent-1',
      member: { id: 'agent-1', name: 'agent-1', llm: 'google' },
      team,
      getProviderCredential: getKey,
      resolveProviderName: defaultResolveProviderName,
      resolveModelId: defaultResolveModelId,
      listConfiguredProviders: () => ({ deepseek: true, ollama: true, google: true }),
      // both deepseek + ollama have in-use models, so ordering is alphabetical:
      // deepseek before ollama. deepseek probes OK first anyway.
      listProviderModelsInUse: (name) =>
        name === 'deepseek' ? ['deepseek-v4-flash'] : name === 'ollama' ? ['qwen2.5:0.5b'] : [],
      probeFallbackModel: probe,
    })) as unknown as { input: { kind: string } };

    expect(result.input.kind).toBe('deepseek');
    warn.mockRestore();
  });

  it('derives the fallback model from in-use models when the provider has no defaultModel', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const team = buildTeam({
      agentName: 'agent-1',
      roleName: 'engineer',
      rolePreferredProvider: 'google',
      providers: {
        deepseek: { kind: 'deepseek' }, // no defaultModel, no models[]
        google: { kind: 'google', defaultModel: 'gemini-3.1-pro' },
      },
    });
    const getKey = vi.fn((_org: string, providerName: string) =>
      providerName === 'deepseek' ? 'deepseek-key' : null,
    );
    const result = (await resolveSpiritModel({
      organizationId: 'org-1',
      memberId: 'agent-1',
      member: { id: 'agent-1', name: 'agent-1', llm: 'google' },
      team,
      getProviderCredential: getKey,
      resolveProviderName: defaultResolveProviderName,
      resolveModelId: defaultResolveModelId,
      listConfiguredProviders: () => ({ deepseek: true, google: true }),
      listProviderModelsInUse: (name) => (name === 'deepseek' ? ['deepseek-v4-flash'] : []),
      probeFallbackModel: probeOnly('deepseek'),
    })) as unknown as { input: { kind: string; modelId: string } };

    expect(result.input.kind).toBe('deepseek');
    expect(result.input.modelId).toBe('deepseek-v4-flash');
    warn.mockRestore();
  });

  it('does not fall back when listConfiguredProviders is absent (strict mode)', async () => {
    const team = buildTeam({
      agentName: 'agent-1',
      roleName: 'engineer',
      rolePreferredProvider: 'google',
      providers: {
        deepseek: { kind: 'deepseek', defaultModel: 'deepseek-v4-flash' },
        google: { kind: 'google', defaultModel: 'gemini-3.1-pro' },
      },
    });
    const getKey = vi.fn((_org: string, providerName: string) =>
      providerName === 'deepseek' ? 'deepseek-key' : null,
    );
    await expect(
      resolveSpiritModel({
        organizationId: 'org-1',
        memberId: 'agent-1',
        member: { id: 'agent-1', name: 'agent-1', llm: 'google' },
        team,
        getProviderCredential: getKey,
        resolveProviderName: defaultResolveProviderName,
        resolveModelId: defaultResolveModelId,
        // no listConfiguredProviders → no fallback attempted
        probeFallbackModel: probeOnly('deepseek'),
      }),
    ).rejects.toThrow();
  });
});
