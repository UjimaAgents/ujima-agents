import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ApiErrorSchema } from '@ujima/api-schema';
import {
  CODEX_CLIENT_ID,
  OPENAI_AUTH_ISSUER,
  hasClaudeCodeLogin,
  hasCodexLogin,
  saveUjimaCodexLogin,
  verifyChatGPTLogin,
  type ApiRepository,
  type AuthService,
  type CodexTokens,
} from '@ujima/orchestrator';
import { readSessionToken } from '../session-token.js';
import { openCodexBrowserLogin } from './codex-browser.js';
import { apiError, errorMessage } from './route-errors.js';

interface CodexLoginSession {
  loginId: string;
  controller: AbortController;
  status: 'pending' | 'completed' | 'failed' | 'timeout';
  error?: string;
}

interface DeviceCode {
  deviceAuthId: string;
  userCode: string;
  intervalMs: number;
}

const DEVICE_VERIFICATION_URL = `${OPENAI_AUTH_ISSUER}/codex/device`;
const OAUTH_POLLING_SAFETY_MARGIN_MS = 3000;
const LOGIN_TIMEOUT_MS = 10 * 60 * 1000;

function finish(session: CodexLoginSession, status: 'completed' | 'failed' | 'timeout', error?: string) {
  if (session.status !== 'pending') return;
  session.status = status;
  session.error = error;
  session.controller.abort();
}

function saveLogin(session: CodexLoginSession, tokens: CodexTokens) {
  if (session.status !== 'pending') return false;
  saveUjimaCodexLogin(tokens);
  finish(session, 'completed');
  return true;
}

/** Asks the sign-in service. The answer is null when it cannot be reached or is busy, and then the caller asks again. */
async function askSignInService(path: string, init: RequestInit): Promise<Response | null> {
  const signal = AbortSignal.timeout(30_000);
  const response = await fetch(`${OPENAI_AUTH_ISSUER}${path}`, { method: 'POST', signal, ...init }).catch(() => null);
  return response && response.status < 500 && response.status !== 429 ? response : null;
}

async function startCodexLogin(session: CodexLoginSession, browser: boolean) {
  const { loginId, controller } = session;
  if (browser) {
    const verificationUrl = await openCodexBrowserLogin(controller.signal, async (code, verifier, redirect) => {
      try {
        const tokens = code && await exchangeCodexTokens(code, verifier, redirect);
        if (tokens) return saveLogin(session, tokens);
      } catch {
        // Only send a generic error to the callback page and the web app.
      }
      finish(session, 'failed');
      return false;
    });
    if (verificationUrl) return { loginId, verificationUrl };
  }
  controller.signal.throwIfAborted();
  const response = await fetch(`${OPENAI_AUTH_ISSUER}/api/accounts/deviceauth/usercode`, {
    method: 'POST',
    signal: AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]),
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'ujima/0.0.1',
    },
    body: JSON.stringify({ client_id: CODEX_CLIENT_ID }),
  });
  if (!response.ok) throw new Error(`Failed to start ChatGPT device login: ${response.status}`);

  const body = await response.json() as {
    device_auth_id?: string;
    user_code?: string;
    interval?: string | number;
    expires_in?: number;
  };
  if (!body.device_auth_id || !body.user_code) throw new Error('Invalid ChatGPT device login response');

  const expiry = setTimeout(() => finish(session, 'timeout'), (body.expires_in ?? 600) * 1000);
  controller.signal.addEventListener('abort', () => clearTimeout(expiry), { once: true });
  void pollCodexLogin(session, {
    deviceAuthId: body.device_auth_id,
    userCode: body.user_code,
    intervalMs: Math.max(Number(body.interval) || 5, 1) * 1000,
  });
  return { loginId, verificationUrl: DEVICE_VERIFICATION_URL, userCode: body.user_code };
}

async function pollCodexLogin(session: CodexLoginSession, device: DeviceCode): Promise<void> {
  let approval: { authorization_code: string; code_verifier: string } | null = null;
  while (session.status === 'pending') {
    await new Promise((resolve) => setTimeout(resolve, device.intervalMs + OAUTH_POLLING_SAFETY_MARGIN_MS));
    if (session.controller.signal.aborted) return;
    try {
      approval ??= await requestApproval(device);
      if (session.controller.signal.aborted) return;
      const tokens = approval && (await exchangeCodexTokens(approval.authorization_code, approval.code_verifier));
      if (!tokens) continue;
      saveLogin(session, tokens);
    } catch (error) {
      finish(session, 'failed', errorMessage(error));
    }
    return;
  }
}

/** What the service gives after the person approved the code. Null until then. */
async function requestApproval(session: DeviceCode) {
  const response = await askSignInService('/api/accounts/deviceauth/token', {
    headers: { 'Content-Type': 'application/json', 'User-Agent': 'ujima/0.0.1' },
    body: JSON.stringify({ device_auth_id: session.deviceAuthId, user_code: session.userCode }),
  });
  if (!response || response.status === 403 || response.status === 404) return null;
  if (!response.ok) throw new Error(`Device authorization failed: ${response.status}`);
  const { authorization_code, code_verifier } = (await response.json()) as Record<string, string | undefined>;
  if (!authorization_code || !code_verifier) throw new Error('Invalid ChatGPT authorization response');
  return { authorization_code, code_verifier };
}

async function exchangeCodexTokens(code: string, codeVerifier: string, redirect = `${OPENAI_AUTH_ISSUER}/deviceauth/callback`): Promise<CodexTokens | null> {
  const response = await askSignInService('/oauth/token', {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: redirect,
      client_id: CODEX_CLIENT_ID,
      code_verifier: codeVerifier,
    }).toString(),
  });
  if (!response) return null;
  if (!response.ok) throw new Error(`Token exchange failed: ${response.status}`);
  const tokens = (await response.json()) as CodexTokens;
  if (typeof tokens.access_token !== 'string' || !tokens.access_token.trim()) throw new Error('Invalid ChatGPT token response');
  return tokens;
}

export function registerOauthRoutes(
  _app: FastifyInstance,
  { auth, repo }: { auth: AuthService; repo: ApiRepository },
): void {
  const app = _app.withTypeProvider<ZodTypeProvider>();

  // The team shares a single login. An abandoned tab must never replace a newer account.
  let current: CodexLoginSession | undefined;
  app.addHook('onClose', async () => {
    if (current) finish(current, 'failed');
  });

  app.post('/auth/openai/codex/start', {
    schema: {
      description: 'Connect a ChatGPT account',
      querystring: z.object({
        method: z.enum(['browser', 'device', 'existing', 'cancel']).default('device'),
        loginId: z.string().optional(),
      }),
      tags: ['Onboarding'],
      response: {
        200: z.union([
          z.object({ loginId: z.string(), verificationUrl: z.string(), userCode: z.string().optional() }),
          z.object({ connected: z.boolean() }),
        ]),
        403: ApiErrorSchema,
        500: ApiErrorSchema,
      },
    },
  }, async (req, reply) => {
    // The login replaces the one that all Codex agents use. Nobody can sign in
    // before setup, so then the web app checks where the request comes from.
    const isOwner = auth.getAuthState(readSessionToken(req)).member?.roleName === 'owner';
    if (!isOwner && repo.listOrganizations().length > 0) {
      return apiError(reply, 403, 'Only the owner can sign in to Codex.');
    }
    const { method, loginId } = req.query;
    if (method === 'cancel') {
      if (current && current.loginId === loginId) finish(current, 'failed');
      return { connected: false };
    }
    if (method === 'existing') return { connected: await verifyChatGPTLogin() };
    if (current) finish(current, 'failed');
    const session: CodexLoginSession = { loginId: randomUUID(), status: 'pending', controller: new AbortController() };
    current = session;
    const timeout = setTimeout(() => finish(session, 'timeout'), LOGIN_TIMEOUT_MS);
    session.controller.signal.addEventListener('abort', () => clearTimeout(timeout), { once: true });
    try {
      return await startCodexLogin(session, method === 'browser');
    } catch {
      finish(session, 'failed');
      return apiError(reply, 500, 'Could not reach ChatGPT. Try again.');
    }
  });

  app.get('/auth/openai/codex/status', {
    schema: {
      description: 'Check status of Codex login session',
      tags: ['Onboarding'],
      querystring: z.object({
        loginId: z.string(),
      }),
      response: {
        200: z.object({
          status: z.enum(['pending', 'completed', 'failed', 'timeout', 'not_found']),
          error: z.string().optional(),
        }),
      },
    },
  }, async (req) => {
    const { loginId } = req.query;

    // Any other id asks about that sign-in. An earlier login says nothing about it.
    if (loginId === 'check') return { status: hasCodexLogin() ? ('completed' as const) : ('not_found' as const) };
    const session = current?.loginId === loginId ? current : undefined;
    return session ? { status: session.status, error: session.error } : { status: 'not_found' as const };
  });

  app.get('/auth/anthropic/claude-code/status', {
    schema: {
      description: 'Check if Claude Code credentials are available locally',
      tags: ['Onboarding'],
      response: {
        200: z.object({
          status: z.enum(['connected', 'not_connected']),
        }),
      },
    },
  }, async () => {
    if (hasClaudeCodeLogin()) {
      return { status: 'connected' as const };
    }
    return { status: 'not_connected' as const };
  });
}
