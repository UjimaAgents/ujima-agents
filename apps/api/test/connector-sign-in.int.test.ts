import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type RequestListener, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { McpServerPublic } from '@ujima/shared';
import { createMCPPool, type MCPPool } from '@ujima/mcp-client';
import { buildMcpToolDefinitionsV2, createApiServices, createTeamStore, type ApiServices } from '@ujima/orchestrator';
import { createBufferLogger, createFileSecretStore, createRuntimeHost, Repository, type RuntimeHost } from '@ujima/runtime-core';
import { createTransport, type Transport } from '../src/transport/server.js';

const TOKEN = 'c'.repeat(64);
const DASHBOARD = 'http://localhost:4000';

/** What the provider and the connector do. A test changes it to cause trouble. */
interface Provider {
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
  refreshes: number;
  declines: boolean;
  revoked: boolean;
  /** Answers with an access token and nothing else, which the standard allows. */
  sendsOnlyToken: boolean;
  tool: string;
  /** Runs before the provider answers a refresh. A status it returns is the answer. */
  onRefresh?: () => Promise<number | void>;
}

function newProvider(): Provider {
  return {
    accessToken: '',
    refreshToken: '',
    expiresIn: 3600,
    refreshes: 0,
    declines: false,
    revoked: false,
    sendsOnlyToken: false,
    tool: 'read_notes',
  };
}

async function readBody(req: IncomingMessage): Promise<string> {
  let body = '';
  for await (const chunk of req) body += chunk;
  return body;
}

async function listen(handler: RequestListener): Promise<{ server: Server; url: string }> {
  const server = createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

/** An authorization server that checks what OAuth 2.1 tells it to check. */
function providerHandler(provider: () => Provider): RequestListener {
  const codes = new Map<string, { challenge: string; clientId: string; redirectUri: string; resource: string }>();
  return async (req, res) => {
    const issuer = `http://${req.headers.host}`;
    const url = new URL(req.url!, issuer);
    const json = (status: number, body: unknown) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    const p = provider();
    switch (url.pathname) {
      case '/.well-known/oauth-authorization-server':
        return json(200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          registration_endpoint: `${issuer}/register`,
          response_types_supported: ['code'],
          code_challenge_methods_supported: ['S256'],
        });
      case '/register':
        return json(201, { ...JSON.parse(await readBody(req)), client_id: 'ujima-client' });
      case '/authorize': {
        const back = new URL(url.searchParams.get('redirect_uri')!);
        back.searchParams.set('state', url.searchParams.get('state')!);
        if (p.declines) {
          back.searchParams.set('error', 'access_denied');
        } else {
          const code = randomUUID();
          codes.set(code, {
            challenge: url.searchParams.get('code_challenge')!,
            clientId: url.searchParams.get('client_id')!,
            redirectUri: url.searchParams.get('redirect_uri')!,
            resource: url.searchParams.get('resource')!,
          });
          back.searchParams.set('code', code);
          back.searchParams.set('iss', issuer);
        }
        return res.writeHead(302, { location: back.href }).end();
      }
      case '/token': {
        const form = new URLSearchParams(await readBody(req));
        if (form.get('grant_type') === 'refresh_token') {
          p.refreshes += 1;
          const status = await p.onRefresh?.();
          if (status) return json(status, {});
          if (p.revoked || form.get('refresh_token') !== p.refreshToken) return json(400, { error: 'invalid_grant' });
        } else {
          const code = codes.get(form.get('code')!);
          codes.delete(form.get('code')!);
          const challenge = createHash('sha256').update(form.get('code_verifier')!).digest('base64url');
          if (
            code?.challenge !== challenge ||
            code.clientId !== form.get('client_id') ||
            code.redirectUri !== form.get('redirect_uri') ||
            code.resource !== form.get('resource')
          ) {
            return json(400, { error: 'invalid_grant' });
          }
        }
        p.accessToken = `secret-access-${randomUUID()}`;
        p.refreshToken = `secret-refresh-${randomUUID()}`;
        return json(200, {
          access_token: p.accessToken,
          token_type: 'Bearer',
          ...(p.sendsOnlyToken ? {} : { refresh_token: p.refreshToken, expires_in: p.expiresIn }),
        });
      }
      default:
        return json(404, {});
    }
  };
}

/** An MCP server that only answers to the provider's current access token. */
function connectorHandler(provider: () => Provider, providerUrl: string): RequestListener {
  return async (req, res) => {
    const origin = `http://${req.headers.host}`;
    const json = (status: number, body: unknown) =>
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
    if (req.url === '/.well-known/oauth-protected-resource/mcp') {
      return json(200, { resource: `${origin}/mcp`, authorization_servers: [providerUrl], scopes_supported: ['notes'] });
    }
    if (req.url !== '/mcp') return json(404, {});
    if (req.headers.authorization !== `Bearer ${provider().accessToken}`) return json(401, { error: 'invalid_token' });
    if (req.method !== 'POST') return res.writeHead(405).end();
    const { id, method, params } = JSON.parse(await readBody(req));
    if (id === undefined) return res.writeHead(202).end();
    const results: Record<string, unknown> = {
      initialize: {
        protocolVersion: params?.protocolVersion,
        capabilities: { tools: {} },
        serverInfo: { name: 'notes', version: '1' },
      },
      'tools/list': { tools: [{ name: provider().tool, inputSchema: { type: 'object' } }] },
      'tools/call': { content: [{ type: 'text', text: 'the notes' }] },
    };
    return json(200, { jsonrpc: '2.0', id, result: results[method] });
  };
}

describe('connector sign-in', () => {
  let homeDir: string;
  let host: RuntimeHost;
  let transport: Transport;
  let repo: Repository;
  let services: ApiServices;
  let pool: MCPPool;
  let organizationId: string;
  let ownerSession: string;
  let provider = newProvider();
  let fakes: { server: Server; url: string }[];
  let connectorUrl: string;
  let connectorId: string;

  beforeAll(async () => {
    homeDir = await mkdtemp(join(tmpdir(), 'ujima-sign-in-'));
    host = await createRuntimeHost({ homeDir, logger: createBufferLogger() });
    repo = new Repository(host.db.raw, createFileSecretStore({ homeDir }));
    // Counts the default skills as installed. Without this, start-up clones them from GitHub.
    Object.assign(repo, { getPluginInstallBySourceUrl: () => ({}) });
    pool = createMCPPool();
    transport = createTransport({
      host,
      token: TOKEN,
      logger: createBufferLogger(),
      bindHost: '127.0.0.1',
      port: 0,
      apiServices: {
        repo,
        buildServices: (realtime) => {
          services = createApiServices({
            repo,
            teamStore: createTeamStore(),
            workspaces: host.workspaces,
            realtime,
            permissions: host.permissions,
            buildPermissionContext: () => ({}),
            mcpPool: pool,
          });
          return services;
        },
      },
    });
    await transport.listen();

    const onboarded = await api('POST', '/onboarding', {
      organizationName: 'Sign-in Org',
      ownerName: 'Owner',
      ownerEmail: 'owner@sign-in.test',
      ownerPassword: 'correct horse battery staple',
      workspaceRoot: homeDir,
      providerKeys: { openai: 'test-key' },
      team: {
        channels: [{ name: 'general', kind: 'general', topic: 'General' }],
        roles: [
          {
            name: 'engineer',
            title: 'Engineer',
            instructions: 'Build',
            provider: 'openai',
            model: 'gpt-4.1',
            workspaceScopes: ['.'],
            channels: ['general'],
          },
        ],
        agents: [{ name: 'agent-x', roleName: 'engineer' }],
        providers: { openai: { kind: 'openai' } },
      },
    });
    organizationId = onboarded.body.organization.id;
    ownerSession = onboarded.body.sessionToken;

    const authorization = await listen(providerHandler(() => provider));
    const connector = await listen(connectorHandler(() => provider, authorization.url));
    fakes = [authorization, connector];
    connectorUrl = `${connector.url}/mcp`;
  }, 20_000);

  afterAll(async () => {
    await pool.closeAll();
    await transport.close();
    await host.shutdown();
    await Promise.all(
      fakes.map(({ server }) => {
        server.closeAllConnections();
        return new Promise((resolve) => server.close(resolve));
      }),
    );
    await rm(homeDir, { recursive: true, force: true });
  });

  beforeEach(async () => {
    provider = newProvider();
    const created = await api('POST', '/settings/mcps', {
      organizationId,
      createdBy: 'owner',
      name: `notes-${randomUUID()}`,
      transport: 'http-streamable',
      url: connectorUrl,
    });
    connectorId = created.body.server.id;
    services.mcpRegistry.attach({ organizationId, memberId: 'agent-x', mcpServerId: connectorId });
  });

  afterEach(() => vi.useRealTimers());

  async function api(method: string, path: string, body?: unknown, session = ownerSession) {
    const response = await fetch(`${transport.url}/api${path}`, {
      method,
      headers: {
        authorization: `Bearer ${TOKEN}`,
        ...(session ? { 'x-ujima-session': session } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    return { status: response.status, body: text ? JSON.parse(text) : null };
  }

  async function connector(): Promise<McpServerPublic> {
    const { body } = await api('GET', `/settings/mcps?organizationId=${organizationId}`);
    return body.servers.find((server: McpServerPublic) => server.id === connectorId);
  }

  const start = (origin = DASHBOARD, session?: string) =>
    api('POST', `/settings/mcps/${connectorId}/sign-in`, { organizationId, origin }, session);

  const finish = (answer: Record<string, string>, session?: string) =>
    api('POST', '/settings/mcps/sign-in/finish', answer, session);

  const signOut = (session?: string) =>
    api('DELETE', `/settings/mcps/${connectorId}/sign-in?organizationId=${organizationId}`, undefined, session);

  const stored = async () => (await readdir(join(homeDir, 'secrets'))).includes(`connector-sign-in-${connectorId}`);

  /** What the browser does: opens the provider's page and follows it back to the callback address. */
  async function visitProvider(origin?: string): Promise<Record<string, string>> {
    const { status, body } = await start(origin);
    expect(status).toBe(200);
    const page = await fetch(body.authorizationUrl, { redirect: 'manual' });
    const back = new URL(page.headers.get('location')!);
    expect(`${back.origin}${back.pathname}`).toBe(`${DASHBOARD}/api/connectors/callback`);
    return Object.fromEntries(back.searchParams);
  }

  async function signIn(): Promise<void> {
    expect((await finish(await visitProvider())).status).toBe(204);
  }

  const callTool = () =>
    services.tools.invoke({
      organizationId,
      runId: 'run-1',
      memberId: 'agent-x',
      toolCallId: randomUUID(),
      toolId: 'mcp',
      action: 'mcp',
      resourceType: 'mcp',
      resourcePath: `${connectorId}:read_notes`,
      permissionMcpId: connectorId,
      bypassPermission: true,
      input: { mcpServerId: connectorId, toolName: 'read_notes', args: {} },
    });

  function addHuman(id: string, roleName: string): string {
    repo.saveMember({
      id,
      organizationId,
      name: id,
      kind: 'human',
      roleName,
      presence: 'offline',
      createdAt: new Date().toISOString(),
    });
    return services.auth.registerOwnerAccount({
      organizationId,
      memberId: id,
      email: `${id}@sign-in.test`,
      password: 'correct horse battery staple',
    }).sessionToken;
  }

  it('signs in, then uses the token for the tool list, a Test and a tool call', async () => {
    expect((await connector()).signIn).toBeUndefined();
    const refused = await api('POST', `/settings/mcps/${connectorId}/test?organizationId=${organizationId}`);
    expect(refused.body.error).toContain('needs sign-in');
    expect((await connector()).signIn).toBe('needed');

    await signIn();
    expect(await connector()).toMatchObject({ signIn: 'signed_in' });
    expect((await connector()).lastTestError).toBeUndefined();
    expect(repo.getMcpToolCache(organizationId, connectorId)?.tools.map((tool) => tool.name)).toEqual(['read_notes']);

    const tested = await api('POST', `/settings/mcps/${connectorId}/test?organizationId=${organizationId}`);
    expect(tested.body.ok).toBe(true);
    expect((await connector()).signIn).toBe('signed_in');
    expect(await callTool()).toMatchObject({ ok: true, output: { result: [{ type: 'text', text: 'the notes' }] } });

    // Only a live answer knows the new name. The last known list has the old one.
    provider.tool = 'search_notes';
    const { servers } = await buildMcpToolDefinitionsV2(
      { mcpPool: pool, repo, tools: services.tools },
      { organizationId, memberId: 'agent-x', runId: 'run-1', threadId: 't', taskSessionId: '', role: 'worker' },
    );
    expect(servers.find((server) => server.serverId === connectorId)?.toolNames).toEqual(['search_notes']);
  });

  it('keeps the tokens out of every answer and out of the database', async () => {
    await signIn();
    const called = await callTool();
    const listed = await api('GET', `/settings/mcps?organizationId=${organizationId}`);
    const tables = host.db.raw.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[];
    const rows = tables
      .filter(({ name }) => !name.includes('_fts'))
      .map(({ name }) => host.db.raw.prepare(`SELECT * FROM "${name}"`).all());
    const seen = JSON.stringify([called, listed.body, rows]);
    expect(seen).toContain(connectorId);
    expect(seen).not.toContain('secret-access-');
    expect(seen).not.toContain('secret-refresh-');
  });

  it('renews an expired token once, for calls that run side by side', async () => {
    provider.expiresIn = 1;
    await signIn();
    const before = provider.refreshes;
    provider.expiresIn = 3600;
    const results = await Promise.all([callTool(), callTool(), callTool()]);
    expect(results.map((result) => result.ok)).toEqual([true, true, true]);
    expect(provider.refreshes).toBe(before + 1);
  });

  it('renews a token that the connector refuses before it expires', async () => {
    await signIn();
    expect((await callTool()).ok).toBe(true);
    provider.accessToken = 'rotated by the provider';
    expect((await callTool()).ok).toBe(true);
    expect(provider.refreshes).toBe(1);
  });

  it('asks for a new sign-in once the provider ends the old one', async () => {
    await signIn();
    provider.accessToken = 'ended';
    provider.revoked = true;
    await expect(callTool()).rejects.toThrow('This connector needs sign-in');
    expect((await connector()).signIn).toBe('needed');
    expect(await stored()).toBe(false);

    provider.revoked = false;
    await signIn();
    expect((await callTool()).ok).toBe(true);
  });

  it('uses a token without an expiry or a refresh token until the connector refuses it', async () => {
    provider.sendsOnlyToken = true;
    await signIn();
    expect((await callTool()).ok).toBe(true);
    expect((await connector()).signIn).toBe('signed_in');

    provider.accessToken = 'ended';
    await expect(callTool()).rejects.toThrow('This connector needs sign-in');
    expect((await connector()).signIn).toBe('needed');
    expect(provider.refreshes).toBe(0);
  });

  it('stays signed in while the provider is down', async () => {
    await signIn();
    provider.accessToken = 'rotated by the provider';
    provider.onRefresh = async () => 503;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    await expect(callTool()).rejects.toThrow('This connector needs sign-in');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('secret-');
    warn.mockRestore();
    expect((await connector()).signIn).toBe('signed_in');

    provider.onRefresh = undefined;
    expect((await callTool()).ok).toBe(true);
  });

  it('stays signed out when the owner signs out during a renewal', async () => {
    await signIn();
    provider.accessToken = 'rotated by the provider';
    provider.onRefresh = async () => {
      await signOut();
    };
    await expect(callTool()).rejects.toThrow('This connector needs sign-in');
    expect(await stored()).toBe(false);
  });

  it('refuses a state that is wrong, used, too old, or from another member or organization', async () => {
    const { state: _state, ...answer } = await visitProvider();
    expect((await finish({ ...answer, state: 'made up' })).status).toBe(400);

    // The provider would still take this code, so only the used state stands in the way.
    const used = await visitProvider();
    expect((await finish({ state: used.state!, error: 'access_denied' })).status).toBe(400);
    expect((await finish(used)).status).toBe(400);

    const coOwner = addHuman('co-owner', 'owner');
    expect((await finish(await visitProvider(), coOwner)).status).toBe(400);

    const { state, code } = await visitProvider();
    const memberId = repo.listMembers(organizationId).find((member) => member.roleName === 'owner')!.id;
    await expect(
      services.mcpRegistry.signIns.finish({ organizationId: 'other', memberId, state: state!, code }),
    ).rejects.toThrow('not known here');

    const late = await visitProvider();
    vi.useFakeTimers({ now: Date.now() + 11 * 60_000, toFake: ['Date'] });
    expect((await finish(late)).status).toBe(400);
    vi.useRealTimers();
    expect((await connector()).signIn).toBe('needed');
  });

  it('says so when the owner declines at the provider', async () => {
    provider.declines = true;
    expect((await finish(await visitProvider())).status).toBe(400);
    expect(await connector()).toMatchObject({
      signIn: 'needed',
      lastTestError: expect.stringContaining('did not grant access'),
    });
  });

  it('refuses a code from another provider', async () => {
    expect((await finish({ ...(await visitProvider()), iss: 'https://other.example' })).status).toBe(400);
    expect((await connector()).signIn).toBe('needed');
  });

  it('only lets the owner sign in and out, and only from this computer', async () => {
    const guest = addHuman('guest', 'guest');
    expect((await start(DASHBOARD, guest)).status).toBe(403);
    expect((await finish({ state: 'x', code: 'y' }, guest)).status).toBe(403);
    expect((await signOut(guest)).status).toBe(403);
    expect((await start(DASHBOARD, '')).status).toBe(401);

    for (const origin of ['http://192.168.1.5:3000', 'https://ujima.example', 'http://localhost@evil.example']) {
      expect((await start(origin)).status).toBe(400);
    }
  });

  it('forgets the tokens on sign-out, on delete, and when the address changes', async () => {
    await signIn();
    expect(await stored()).toBe(true);
    await signOut();
    expect(await stored()).toBe(false);
    expect((await connector()).signIn).toBe('needed');
    await expect(callTool()).rejects.toThrow('This connector needs sign-in');

    await signIn();
    const server = repo.getMcpServer(organizationId, connectorId)!;
    repo.saveMcpServer({ ...server, url: `${connectorUrl}?v=2` });
    expect((await connector()).signIn).toBeUndefined();
    repo.saveMcpServer(server);

    await api('PATCH', `/settings/mcps/${connectorId}`, { organizationId, url: `${connectorUrl}?v=2` });
    expect(await stored()).toBe(false);

    await api('PATCH', `/settings/mcps/${connectorId}`, { organizationId, url: connectorUrl });
    await signIn();
    await api('DELETE', `/settings/mcps/${connectorId}?organizationId=${organizationId}`);
    expect(await stored()).toBe(false);
  });
});
