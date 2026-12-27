import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { LLMError, readCodexToken, type CodexTokenSource, type ProviderKind } from '@ujima/llm';

export const OPENAI_AUTH_ISSUER = 'https://auth.openai.com';
export const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
export const CODEX_SESSION_MARKER = 'codex-session';
/** Codex itself renews its login this long before the token ends. */
const RENEW_BEFORE_MS = 5 * 60_000;
const RENEW_TIMEOUT_MS = 15_000;

/** What the sign-in service answers to a sign-in and to a renewal. */
export interface CodexTokens {
  access_token: string;
  id_token?: string;
  refresh_token?: string;
}

/** The login that Ujima shares with the Codex program. Fields that are not named here are kept. */
interface CodexAuthFile {
  auth_mode?: unknown;
  OPENAI_API_KEY?: unknown;
  tokens?: { access_token?: unknown; refresh_token?: unknown } | null;
}

function ujimaAuthPath(): string {
  return join(process.env.UJIMA_HOME?.trim() || join(homedir(), '.ujima'), 'codex', 'auth.json');
}

function codexAuthPath(): string {
  const local = ujimaAuthPath();
  if (existsSync(local)) return local;
  return join(process.env.CODEX_HOME?.trim() || join(homedir(), '.codex'), 'auth.json');
}

function readCodexAuthFile(): CodexAuthFile {
  try {
    return (JSON.parse(readFileSync(codexAuthPath(), 'utf8')) as CodexAuthFile | null) ?? {};
  } catch {
    return {};
  }
}

const text = (value: unknown) => (typeof value === 'string' && value.trim()) || undefined;

/** The saved login: the token of a ChatGPT account, or an API key that somebody gave to Codex. */
export function readCodexLogin(): { accessToken?: string; apiKey?: string } | null {
  const auth = readCodexAuthFile();
  const accessToken = text(auth.tokens?.access_token);
  if (accessToken && auth.auth_mode !== 'apikey') return { accessToken };
  const apiKey = text(auth.OPENAI_API_KEY);
  return apiKey ? { apiKey } : null;
}

export function hasCodexLogin(): boolean {
  return !!readCodexLogin()?.accessToken;
}

/** Saves new tokens. The file is replaced in one step, so that Codex never reads half of it. */
export function saveCodexTokens(tokens: CodexTokens): void {
  writeTokens(codexAuthPath(), readCodexAuthFile(), tokens);
}

/** A new sign-in belongs to Ujima. Never mix two accounts or replace the CLI login. */
export function saveUjimaCodexLogin(tokens: CodexTokens): void {
  writeTokens(ujimaAuthPath(), {}, tokens);
}

function writeTokens(file: string, auth: CodexAuthFile, { access_token, id_token, refresh_token }: CodexTokens): void {
  const path = existsSync(file) ? realpathSync(file) : file;
  const accountId = (id_token && readCodexToken(id_token).accountId) || readCodexToken(access_token).accountId;
  const next = {
    ...auth,
    auth_mode: 'chatgpt',
    tokens: {
      ...auth.tokens,
      ...(id_token && { id_token }),
      access_token,
      ...(refresh_token && { refresh_token }),
      ...(accountId && { account_id: accountId }),
    },
    last_refresh: new Date().toISOString(),
  };
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
  renameSync(temp, path);
}

let renewal: Promise<string> | undefined;

/**
 * A ChatGPT token that works now. It is renewed shortly before it ends, or when Codex just `rejected` it.
 * While the old token still works, a failed renewal changes nothing.
 */
export async function codexAccessToken(rejected?: string): Promise<string> {
  const token = readCodexLogin()?.accessToken;
  if (!token) throw new LLMError('auth', 'There is no ChatGPT sign-in on this computer');
  const endsAt = readCodexToken(token).endsAt ?? Infinity;
  if (token !== rejected && endsAt > Date.now() + RENEW_BEFORE_MS) return token;
  renewal ??= renew(token).finally(() => (renewal = undefined));
  return renewal.catch((error: unknown) => {
    if (token !== rejected && endsAt > Date.now()) return token;
    throw error;
  });
}

/** Codex can renew the login at the same time, and a refresh token works only once. So a newer token in the file wins. */
async function renew(token: string): Promise<string> {
  const outcome = await requestTokens(text(readCodexAuthFile().tokens?.refresh_token)).catch((error: Error) => error);
  const saved = readCodexLogin()?.accessToken;
  if (saved && saved !== token) return saved;
  if (outcome instanceof Error) throw outcome;
  // Without a saved token somebody signed out in the meantime.
  if (saved) saveCodexTokens(outcome);
  return outcome.access_token;
}

async function requestTokens(refreshToken: string | undefined): Promise<CodexTokens> {
  if (!refreshToken) throw new LLMError('auth', 'The ChatGPT sign-in has ended');
  const failed = 'The ChatGPT sign-in could not be renewed';
  const response = await fetch(`${OPENAI_AUTH_ISSUER}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ client_id: CODEX_CLIENT_ID, grant_type: 'refresh_token', refresh_token: refreshToken }),
    signal: AbortSignal.timeout(RENEW_TIMEOUT_MS),
  }).catch((cause: unknown) => {
    throw new LLMError('unreachable', failed, { cause });
  });
  const tokens = (await response.json().catch(() => null)) as CodexTokens | null;
  if (response.ok && tokens && text(tokens.access_token)) return tokens;
  const refused = response.status >= 400 && response.status < 500 && response.status !== 429;
  throw new LLMError(refused ? 'auth' : 'unreachable', `${failed} (HTTP ${response.status})`);
}

/** What signs the requests to an OpenAI provider. The Codex login also names the kind of provider that takes it. */
export function resolveOpenAICredential(params: {
  providerName: string;
  authMode?: unknown;
  storedCredential?: string | null;
}): { kind?: ProviderKind; apiKey?: string; codexToken?: CodexTokenSource } | null {
  const stored = params.storedCredential?.trim();
  if (params.authMode !== 'chatgpt' && stored !== CODEX_SESSION_MARKER) {
    if (stored) return { apiKey: stored };
    if (params.providerName !== 'openai-codex') return null;
  }
  const login = readCodexLogin();
  if (!login || (login.apiKey && (params.authMode === 'chatgpt' || stored === CODEX_SESSION_MARKER))) return null;
  return login.apiKey ? { kind: 'openai', apiKey: login.apiKey } : { kind: 'openai-codex', codexToken: codexAccessToken };
}
