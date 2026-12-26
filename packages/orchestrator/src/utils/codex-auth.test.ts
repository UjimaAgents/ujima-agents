import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { codexAccessToken, readCodexLogin, resolveOpenAICredential, saveCodexTokens } from './codex-auth.js';

const MINUTE = 60_000;
/** A made-up token that ends in some minutes. */
const token = (name: string, minutes: number) => {
  const claims = { name, exp: Math.floor((Date.now() + minutes * MINUTE) / 1000), chatgpt_account_id: `acc-${name}` };
  return `x.${Buffer.from(JSON.stringify(claims)).toString('base64url')}.y`;
};

describe('the Codex login', () => {
  let home: string;
  let service: ReturnType<typeof vi.fn>;
  const file = () => join(home, 'auth.json');
  const read = () => JSON.parse(readFileSync(file(), 'utf8')) as Record<string, any>;
  const save = (access_token: string, more: object = {}) =>
    writeFileSync(file(), JSON.stringify({ auth_mode: 'chatgpt', tokens: { access_token, refresh_token: 'refresh-1' }, ...more }));

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'ujima-codex-auth-'));
    vi.stubEnv('CODEX_HOME', home);
    service = vi.fn(async () => Response.json({ access_token: token('new', 60), refresh_token: 'refresh-2' }));
    vi.stubGlobal('fetch', service);
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    rmSync(home, { recursive: true, force: true });
  });

  it('uses a token that still works for a while as it is', async () => {
    const good = token('good', 6);
    save(good);
    expect(await codexAccessToken()).toBe(good);
    save('token-without-an-end');
    expect(await codexAccessToken()).toBe('token-without-an-end');
    expect(service).not.toHaveBeenCalled();
  });

  it('renews a token that ends soon, once for all who ask, and keeps everything else in the file', async () => {
    save(token('old', 4), { other: 'kept', tokens: { access_token: token('old', 4), refresh_token: 'refresh-1', id_token: 'id', extra: 1 } });
    const [first, second] = await Promise.all([codexAccessToken(), codexAccessToken()]);
    expect(first).toBe(second);
    expect(service).toHaveBeenCalledTimes(1);
    const [url, request] = service.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://auth.openai.com/oauth/token');
    expect(JSON.parse(String(request.body))).toEqual({
      client_id: 'app_EMoamEEZ73f0CkXaXp7hrann',
      grant_type: 'refresh_token',
      refresh_token: 'refresh-1',
    });
    expect(read()).toEqual({
      auth_mode: 'chatgpt',
      other: 'kept',
      tokens: { access_token: first, refresh_token: 'refresh-2', id_token: 'id', extra: 1, account_id: 'acc-new' },
      last_refresh: expect.stringMatching(/^\d{4}-\d\d-\d\dT.*Z$/),
    });
    expect(statSync(file()).mode & 0o777).toBe(0o600);
    expect(readdirSync(home)).toEqual(['auth.json']);
  });

  it('goes on with the old token while it works, and fails only after that', async () => {
    service.mockImplementation(async () => Response.json({ error: { code: 'refresh_token_reused' } }, { status: 401 }));
    const old = token('old', 4);
    save(old);
    expect(await codexAccessToken()).toBe(old);
    save(token('ended', -1));
    await expect(codexAccessToken()).rejects.toMatchObject({ code: 'auth' });
    service.mockRejectedValue(new TypeError('fetch failed'));
    await expect(codexAccessToken()).rejects.toMatchObject({ code: 'unreachable' });
  });

  it('uses the token that Codex saved in the meantime', async () => {
    const byCodex = token('by-codex', 60);
    // Codex was faster, so the refresh token is used up.
    service.mockImplementation(async () => {
      save(byCodex);
      return new Response('{}', { status: 400 });
    });
    save(token('old', -1));
    expect(await codexAccessToken()).toBe(byCodex);
    expect(readCodexLogin()).toEqual({ accessToken: byCodex });

    // Codex refused an older token than the one in the file.
    expect(await codexAccessToken('older')).toBe(byCodex);
    expect(service).toHaveBeenCalledTimes(1);
  });

  it('renews a token that Codex refused although it has not ended', async () => {
    const refused = token('refused', 60);
    save(refused);
    expect(await codexAccessToken(refused)).toBe(read().tokens.access_token);
    expect(service).toHaveBeenCalledTimes(1);
  });

  it('does not bring back a login that was removed while it was renewed', async () => {
    service.mockImplementation(async () => {
      rmSync(file());
      return Response.json({ access_token: token('new', 60) });
    });
    save(token('old', 4));
    await codexAccessToken();
    expect(readCodexLogin()).toBeNull();
  });

  it('sends the API key of a login without an account to OpenAI', () => {
    writeFileSync(file(), JSON.stringify({ auth_mode: 'apikey', OPENAI_API_KEY: 'sk-fake', tokens: null }));
    expect(resolveOpenAICredential({ providerName: 'openai-codex' })).toEqual({ kind: 'openai', apiKey: 'sk-fake' });
    // A sign-in with an account comes first from then on, and the key stays in the file.
    saveCodexTokens({ access_token: token('new', 60) });
    expect(read()).toMatchObject({ auth_mode: 'chatgpt', OPENAI_API_KEY: 'sk-fake' });
    expect(resolveOpenAICredential({ providerName: 'openai-codex' })).toEqual({ kind: 'openai-codex', codexToken: codexAccessToken });
    // A key that a person entered in Ujima stays as it is.
    expect(resolveOpenAICredential({ providerName: 'openai-codex', storedCredential: 'fixed' })).toEqual({ apiKey: 'fixed' });
  });
});
