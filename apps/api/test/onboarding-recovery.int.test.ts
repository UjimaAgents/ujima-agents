import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createBufferLogger, createRuntimeHost, Repository, type RuntimeHost } from '@ujima/runtime-core';
import { AuthService, BootstrapService, OnboardingService, createTeamStore } from '@ujima/orchestrator';
import type { LanguageModel } from 'ai';
import { createTransport, type Transport } from '../src/transport/server';

const TOKEN = 'c'.repeat(64);
const OWNER_EMAIL = 'owner@example.com';
const ORG_EXISTS =
  'This Ujima already has an organization. Sign in at /login. Forgot the password? Run: ujima reset-password --email <owner email>';

// Covers the recovery surfaces of a fresh daemon:
//   * POST /api/onboarding/test-provider (pre-org only)
//   * POST /api/onboarding with `team: {}` (CLI quick start)
//   * the 409 copy once an org exists
//   * POST /api/auth/reset-owner-password (daemon token only)
describe('onboarding recovery routes', () => {
  let homeDir: string;
  let host: RuntimeHost;
  let transport: Transport;
  let baseUrl: string;
  let providerStub: Server;
  let providerStubUrl: string;
  let closedPortUrl: string;

  const post = (path: string, body: unknown, token: string | null = TOKEN) =>
    fetch(`${baseUrl}${path}`, {
      method: 'POST',
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        'content-type': 'application/json',
      },
      body: JSON.stringify(body),
    });

  beforeAll(async () => {
    providerStub = createServer((req, res) => {
      if (req.headers.authorization === 'Bearer bad-key') {
        res.writeHead(401, { 'content-type': 'application/json' }).end('{"error":"invalid api key"}');
        return;
      }
      res
        .writeHead(200, { 'content-type': 'application/json' })
        .end(JSON.stringify({ data: [{ id: 'qwen2.5:0.5b' }, { id: 'llama3.1:latest' }] }));
    });
    await new Promise<void>((resolve) => providerStub.listen(0, '127.0.0.1', resolve));
    providerStubUrl = `http://127.0.0.1:${(providerStub.address() as AddressInfo).port}/v1`;

    // Grab a free port, then close it so connections are refused.
    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
    closedPortUrl = `http://127.0.0.1:${(probe.address() as AddressInfo).port}/v1`;
    await new Promise<void>((resolve) => probe.close(() => resolve()));

    homeDir = await mkdtemp(join(tmpdir(), 'ujima-recovery-'));
    host = await createRuntimeHost(
      {
        homeDir,
        logger: createBufferLogger(),
        loadAgent: async () => undefined,
        loadTeam: async () => undefined,
        resolveMCPDef: async (_w, id) => {
          throw new Error(`no mcp ${id}`);
        },
        getModel: () => ({}) as unknown as LanguageModel,
      },
      {},
    );
    const repo = new Repository(host.db.raw);
    const teamStore = createTeamStore();
    const auth = new AuthService(repo);
    transport = createTransport({
      host,
      token: TOKEN,
      logger: createBufferLogger(),
      bindHost: '127.0.0.1',
      port: 0,
      apiServices: {
        repo,
        buildServices: () =>
          ({
            conversations: {},
            runs: {},
            approvals: {},
            auth,
            bootstrap: new BootstrapService(repo, teamStore, auth),
            onboarding: new OnboardingService(repo, teamStore),
            settings: {},
            goals: {},
          }) as any,
      },
    });
    await transport.listen();
    baseUrl = transport.url;
  }, 15_000);

  afterAll(async () => {
    await transport.close();
    await host.shutdown({ drainMs: 500 });
    await new Promise<void>((resolve) => providerStub.close(() => resolve()));
    await rm(homeDir, { recursive: true, force: true });
  });

  it('test-provider: reports models from a reachable provider', async () => {
    const res = await post('/api/onboarding/test-provider', { provider: 'ollama', baseUrl: providerStubUrl });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, models: ['qwen2.5:0.5b', 'llama3.1:latest'] });
  });

  it('test-provider: flags a model that is not pulled, with the ollama pull hint', async () => {
    const res = await post('/api/onboarding/test-provider', {
      provider: 'ollama',
      baseUrl: providerStubUrl,
      model: 'mistral',
    });
    expect(await res.json()).toEqual({
      ok: false,
      code: 'model_not_found',
      message: 'Model "mistral" isn\'t available on Ollama. Pick another model in the agent\'s settings, or run: ollama pull mistral',
    });
    // `llama3.1` matches `llama3.1:latest`.
    const ok = await post('/api/onboarding/test-provider', {
      provider: 'ollama',
      baseUrl: providerStubUrl,
      model: 'llama3.1',
    });
    expect((await ok.json()).ok).toBe(true);
  });

  it('test-provider: maps a rejected key to auth', async () => {
    const res = await post('/api/onboarding/test-provider', {
      provider: 'openrouter',
      apiKey: 'bad-key',
      baseUrl: providerStubUrl,
    });
    expect(await res.json()).toEqual({
      ok: false,
      code: 'auth',
      message: 'OpenRouter rejected the API key. Update it in Settings → Organization → Providers, then retry.',
    });
  });

  it('test-provider: maps a refused connection to unreachable', async () => {
    const res = await post('/api/onboarding/test-provider', { provider: 'ollama', baseUrl: closedPortUrl });
    const body = await res.json();
    expect(body).toMatchObject({ ok: false, code: 'unreachable' });
    expect(body.message).toBe(
      `Can't reach Ollama at ${closedPortUrl.replace(/\/v1$/, '')}. Start it with "ollama serve", then retry.`,
    );
  });

  it('test-provider: requires an API key for keyed providers', async () => {
    const res = await post('/api/onboarding/test-provider', { provider: 'anthropic' });
    expect(await res.json()).toEqual({ ok: false, code: 'auth', message: 'Enter an API key for Anthropic.' });
  });

  it('onboarding with team {} (CLI quick start) succeeds with the starter agent', async () => {
    const res = await post('/api/onboarding', {
      organizationName: 'Recovery Org',
      ownerName: 'Owner',
      ownerEmail: OWNER_EMAIL,
      ownerPassword: 'original-password',
      workspaceRoot: homeDir,
      providerKeys: {},
      team: {},
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { members: { kind: string; name: string }[]; channels: { name: string }[] };
    expect(body.members.filter((m) => m.kind === 'agent').map((m) => m.name)).toEqual(['Senior Engineer']);
    expect(body.channels.map((c) => c.name)).toContain('general');
  });

  it('onboarding again returns 409 with recovery guidance and no email', async () => {
    const res = await post('/api/onboarding', {
      organizationName: 'Second',
      ownerName: 'Owner',
      ownerEmail: 'someone@example.com',
      ownerPassword: 'whatever-password',
      workspaceRoot: homeDir,
      team: {},
    });
    expect(res.status).toBe(409);
    const body = (await res.json()) as { message: string };
    expect(body.message).toBe(ORG_EXISTS);
    expect(body.message).not.toContain(OWNER_EMAIL);
  });

  it('test-provider is closed once an organization exists', async () => {
    const res = await post('/api/onboarding/test-provider', { provider: 'ollama', baseUrl: providerStubUrl });
    expect(res.status).toBe(409);
    expect(((await res.json()) as { message: string }).message).toBe(ORG_EXISTS);
  });

  it('reset-owner-password requires the daemon bearer token', async () => {
    const res = await post(
      '/api/auth/reset-owner-password',
      { email: OWNER_EMAIL, newPassword: 'brand-new-password' },
      null,
    );
    expect(res.status).toBe(401);
  });

  it('reset-owner-password rejects short passwords', async () => {
    const res = await post('/api/auth/reset-owner-password', { email: OWNER_EMAIL, newPassword: 'short' });
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: 'Use at least 8 characters for the password.' });
  });

  it('reset-owner-password 404s for unknown emails', async () => {
    const res = await post('/api/auth/reset-owner-password', {
      email: 'nobody@example.com',
      newPassword: 'brand-new-password',
    });
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: 'No member with email nobody@example.com.' });
  });

  it('reset-owner-password updates the hash so login uses the new password', async () => {
    const sessionState = async (sessionToken: string) => {
      const res = await fetch(`${baseUrl}/api/auth/session`, {
        headers: { authorization: `Bearer ${TOKEN}`, 'x-ujima-session': sessionToken },
      });
      return ((await res.json()) as { authenticated: boolean }).authenticated;
    };
    const priorLogin = await post('/api/auth/login', { email: OWNER_EMAIL, password: 'original-password' });
    expect(priorLogin.status).toBe(200);
    const { sessionToken: priorToken } = (await priorLogin.json()) as { sessionToken: string };
    expect(await sessionState(priorToken)).toBe(true);

    const res = await post('/api/auth/reset-owner-password', {
      email: OWNER_EMAIL.toUpperCase(),
      newPassword: 'brand-new-password',
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });

    const oldLogin = await post('/api/auth/login', { email: OWNER_EMAIL, password: 'original-password' });
    expect(oldLogin.status).toBe(401);
    const newLogin = await post('/api/auth/login', { email: OWNER_EMAIL, password: 'brand-new-password' });
    expect(newLogin.status).toBe(200);

    // Sessions issued before the reset are revoked; the new one works.
    expect(await sessionState(priorToken)).toBe(false);
    const { sessionToken: newToken } = (await newLogin.json()) as { sessionToken: string };
    expect(await sessionState(newToken)).toBe(true);
  });
});
