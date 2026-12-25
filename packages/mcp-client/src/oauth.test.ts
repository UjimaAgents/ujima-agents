import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { connectMCP } from './connection';
import { SIGN_IN_NEEDED, beginSignIn, finishSignIn, signedInFetch, type ConnectorAuth } from './oauth';

const CONNECTOR = 'https://mcp.example.com/mcp';

afterEach(() => vi.unstubAllGlobals());

/** Answers like a connector and its provider, with the given parts changed. */
function stubProvider(changes: { resource?: object; provider?: object; token?: () => Response } = {}) {
  const asked: string[] = [];
  vi.stubGlobal('fetch', async (address: string | URL) => {
    const { href, pathname } = new URL(address);
    asked.push(href);
    if (pathname.startsWith('/.well-known/oauth-protected-resource')) {
      return Response.json({ resource: CONNECTOR, authorization_servers: ['https://auth.example.com'], ...changes.resource });
    }
    if (pathname === '/.well-known/oauth-authorization-server') {
      return Response.json({
        issuer: 'https://auth.example.com',
        authorization_endpoint: 'https://auth.example.com/authorize',
        token_endpoint: 'https://auth.example.com/token',
        registration_endpoint: 'https://auth.example.com/register',
        response_types_supported: ['code'],
        code_challenge_methods_supported: ['S256'],
        ...changes.provider,
      });
    }
    if (pathname === '/register') return Response.json({ client_id: 'ujima', redirect_uris: [] });
    if (pathname === '/token' && changes.token) return changes.token();
    return new Response(null, { status: 404 });
  });
  return asked;
}

const begin = () =>
  beginSignIn({ connectorUrl: CONNECTOR, redirectUrl: 'http://localhost:4000/callback', state: 'state-1' });

describe('beginSignIn', () => {
  it('sends the owner to the provider with PKCE, the state and the exact callback address', async () => {
    stubProvider();
    const page = new URL((await begin()).authorizationUrl);
    expect(page.origin).toBe('https://auth.example.com');
    expect(Object.fromEntries(page.searchParams)).toMatchObject({
      client_id: 'ujima',
      code_challenge_method: 'S256',
      code_challenge: expect.stringMatching(/^[\w-]{43}$/),
      redirect_uri: 'http://localhost:4000/callback',
      resource: CONNECTOR,
      state: 'state-1',
    });
  });

  it.each([
    ['a provider without https', { resource: { authorization_servers: ['http://auth.example.com'] } }, 'is not safe'],
    ['a provider on this machine', { resource: { authorization_servers: ['https://localhost:8443'] } }, 'is not safe'],
    ['a sign-in page that is a script', { provider: { authorization_endpoint: 'javascript:alert(1)' } }, 'as expected'],
    ['a sign-in page without https', { provider: { authorization_endpoint: 'http://auth.example.com/a' } }, 'is not safe'],
    ['a registration on this machine', { provider: { registration_endpoint: 'http://127.0.0.1:7511/x' } }, 'is not safe'],
    ['another resource', { resource: { resource: 'https://other.example.com/' } }, 'another address'],
    ['no PKCE', { provider: { code_challenge_methods_supported: undefined } }, 'PKCE'],
    ['no registration', { provider: { registration_endpoint: undefined } }, 'register themselves'],
  ])('refuses %s', async (_name, changes, message) => {
    const asked = stubProvider(changes);
    await expect(begin()).rejects.toThrow(message);
    expect(asked.filter((address) => !/^https:\/\/(mcp|auth)\.example\.com\//.test(address))).toEqual([]);
  });
});

it('sends the code only to a provider address that is safe', async () => {
  const asked = stubProvider({ provider: { token_endpoint: 'http://auth.example.com/token' } });
  const { pending } = await begin();
  await expect(finishSignIn(pending, { code: 'code-1' })).rejects.toThrow('is not safe');
  expect(asked).not.toContain('http://auth.example.com/token');
});

it('does not repeat what the provider answered, because that may hold a token', async () => {
  stubProvider({ token: () => new Response('oops secret-token', { status: 500 }) });
  const { pending } = await begin();
  const error = await finishSignIn(pending, { code: 'code-1' }).catch((reason: Error) => reason);
  expect(String(error)).toContain('The provider refused the sign-in');
  expect(String(error)).not.toContain('secret-token');
});

it('sends the token to the connector only', async () => {
  const sent: (string | null)[] = [];
  vi.stubGlobal('fetch', async (_address: unknown, init?: RequestInit) => {
    sent.push(new Headers(init?.headers).get('authorization'));
    return new Response();
  });
  const send = signedInFetch(CONNECTOR, { id: '1', token: async () => 'secret-token', renew: async () => undefined });
  await send(CONNECTOR);
  await send('https://mcp.example.com.evil.example/mcp');
  expect(sent).toEqual(['Bearer secret-token', null]);
});

it.each(['sse', 'http-streamable'] as const)('says that an %s connector needs sign-in, and stops asking', async (transport) => {
  let requests = 0;
  const server = createServer((_req, res) => {
    requests += 1;
    res.writeHead(401).end('who are you');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
  const auth: ConnectorAuth = { id: undefined, token: async () => undefined, renew: async () => undefined };
  const def = { id: 'x', name: 'x', version: '0', description: '', category: 'general', args: [], env: {}, isolation: 'shared' as const };

  await expect(connectMCP({ ...def, transport, url }, { auth })).rejects.toThrow(SIGN_IN_NEEDED);
  expect(requests).toBe(1);
  await new Promise((resolve) => server.close(resolve));
});
