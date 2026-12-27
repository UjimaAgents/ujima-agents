import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ApiRepository, AuthService } from '@ujima/orchestrator';
import { registerOauthRoutes } from '../src/transport/routes/oauth.js';

describe('the sign-in to Codex', () => {
  let home: string;
  let app: FastifyInstance;
  /** What the sign-in service answers to each question after the start, in order. */
  let answers: (() => Response)[];

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] });
    home = mkdtempSync(join(tmpdir(), 'ujima-codex-sign-in-'));
    vi.stubEnv('CODEX_HOME', home);
    vi.stubEnv('UJIMA_HOME', home);
    vi.stubGlobal('fetch', async (url: string) =>
      url.endsWith('/usercode')
        ? Response.json({ device_auth_id: 'device', user_code: 'CODE', interval: 1, expires_in: 60 })
        : (answers.shift() ?? (() => new Response('{}', { status: 403 })))(),
    );
    app = Fastify().setValidatorCompiler(validatorCompiler).setSerializerCompiler(serializerCompiler);
    registerOauthRoutes(app, {
      auth: { getAuthState: () => ({}) } as unknown as AuthService,
      repo: { listOrganizations: () => [] } as unknown as ApiRepository,
    });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(home, { recursive: true, force: true });
  });

  const start = async () =>
    (await app.inject({ method: 'POST', url: '/auth/openai/codex/start' })).json<{ loginId: string }>().loginId;
  const status = async (loginId: string) =>
    (await app.inject({ url: `/auth/openai/codex/status?loginId=${loginId}` })).json<{ status: string; error?: string }>();
  const approved = () => Response.json({ authorization_code: 'code', code_verifier: 'verifier' });
  const offline = () => {
    throw new TypeError('fetch failed');
  };

  it('tells how the new sign-in goes, not that there is an older one', async () => {
    writeFileSync(join(home, 'auth.json'), JSON.stringify({ kept: 1, tokens: { access_token: 'old', account_id: 'old' } }));
    expect(await status('check')).toEqual({ status: 'completed' });
    const claims = Buffer.from(JSON.stringify({ chatgpt_account_id: 'new' })).toString('base64url');
    answers = [
      () => new Response('{}', { status: 403 }),
      // A bad connection only makes it slower, also after the person approved the code.
      offline,
      approved,
      offline,
      () => new Response('{}', { status: 502 }),
      () => Response.json({ id_token: `x.${claims}.y`, access_token: 'access', refresh_token: 'refresh' }),
    ];
    const loginId = await start();
    for (let question = 0; question < 4; question += 1) {
      await vi.advanceTimersByTimeAsync(4_000);
      expect(await status(loginId)).toEqual({ status: 'pending' });
    }
    await vi.advanceTimersByTimeAsync(4_000);
    // The answer stays the same when the web app asks again.
    expect(await status(loginId)).toEqual({ status: 'completed' });
    expect(await status(loginId)).toEqual({ status: 'completed' });
    expect(JSON.parse(readFileSync(join(home, 'auth.json'), 'utf8'))).toEqual({ kept: 1, tokens: { access_token: 'old', account_id: 'old' } });
    expect(JSON.parse(readFileSync(join(home, 'codex', 'auth.json'), 'utf8'))).toEqual({
      auth_mode: 'chatgpt',
      tokens: { id_token: `x.${claims}.y`, access_token: 'access', refresh_token: 'refresh', account_id: 'new' },
      last_refresh: new Date().toISOString(),
    });
  });

  it('ends when the service refuses the code or the time is over', async () => {
    answers = [approved, () => new Response('{}', { status: 400 })];
    const refused = await start();
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await status(refused)).toEqual({ status: 'failed', error: 'Token exchange failed: 400' });

    const forgotten = await start();
    await vi.advanceTimersByTimeAsync(64_000);
    expect(await status(forgotten)).toEqual({ status: 'timeout' });
    expect(await status('check')).toEqual({ status: 'not_found' });
  });
});
