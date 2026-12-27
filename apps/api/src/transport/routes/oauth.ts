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
  saveCodexTokens,
  type ApiRepository,
  type AuthService,
  type CodexTokens,
} from '@ujima/orchestrator';
import { readSessionToken } from '../session-token.js';
import { apiError, errorMessage } from './route-errors.js';

interface CodexLoginSession {
  loginId: string;
  deviceAuthId: string;
  verificationUrl: string;
  userCode: string;
  status: 'pending' | 'completed' | 'failed' | 'timeout';
  error?: string;
  expiresAt: number;
  intervalMs: number;
}

const DEVICE_VERIFICATION_URL = `${OPENAI_AUTH_ISSUER}/codex/device`;
const OAUTH_POLLING_SAFETY_MARGIN_MS = 3000;
/** How long the web app can still ask how a sign-in ended. */
const KEEP_RESULT_MS = 10 * 60 * 1000;
const activeLoginSessions = new Map<string, CodexLoginSession>();

setInterval(() => {
  for (const [loginId, session] of activeLoginSessions.entries()) {
    if (Date.now() > session.expiresAt + KEEP_RESULT_MS) activeLoginSessions.delete(loginId);
  }
}, 60 * 1000);

/** Asks the sign-in service. The answer is null when it cannot be reached or is busy, and then the caller asks again. */
async function askSignInService(path: string, init: RequestInit): Promise<Response | null> {
  const signal = AbortSignal.timeout(30_000);
  const response = await fetch(`${OPENAI_AUTH_ISSUER}${path}`, { method: 'POST', signal, ...init }).catch(() => null);
  return response && response.status < 500 && response.status !== 429 ? response : null;
}

async function startCodexLogin(): Promise<{ loginId: string; verificationUrl: string; userCode: string }> {
  const response = await fetch(`${OPENAI_AUTH_ISSUER}/api/accounts/deviceauth/usercode`, {
    method: 'POST',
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

  const loginId = randomUUID();
  const session: CodexLoginSession = {
    loginId,
    deviceAuthId: body.device_auth_id,
    verificationUrl: DEVICE_VERIFICATION_URL,
    userCode: body.user_code,
    status: 'pending',
    expiresAt: Date.now() + (body.expires_in ?? 600) * 1000,
    intervalMs: Math.max(Number(body.interval) || 5, 1) * 1000,
  };
  activeLoginSessions.set(loginId, session);
  void pollCodexLogin(session);
  return { loginId, verificationUrl: session.verificationUrl, userCode: session.userCode };
}

async function pollCodexLogin(session: CodexLoginSession): Promise<void> {
  let approval: { authorization_code: string; code_verifier: string } | null = null;
  while (Date.now() < session.expiresAt) {
    await new Promise((resolve) => setTimeout(resolve, session.intervalMs + OAUTH_POLLING_SAFETY_MARGIN_MS));
    try {
      approval ??= await requestApproval(session);
      const tokens = approval && (await exchangeCodexTokens(approval.authorization_code, approval.code_verifier));
      if (!tokens) continue;
      saveCodexTokens(tokens);
      session.status = 'completed';
    } catch (error) {
      session.status = 'failed';
      session.error = errorMessage(error);
    }
    return;
  }
  session.status = 'timeout';
}

/** What the service gives after the person approved the code. Null until then. */
async function requestApproval(session: CodexLoginSession) {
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

async function exchangeCodexTokens(code: string, codeVerifier: string): Promise<CodexTokens | null> {
  const response = await askSignInService('/oauth/token', {
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: `${OPENAI_AUTH_ISSUER}/deviceauth/callback`,
      client_id: CODEX_CLIENT_ID,
      code_verifier: codeVerifier,
    }).toString(),
  });
  if (!response) return null;
  if (!response.ok) throw new Error(`Token exchange failed: ${response.status}`);
  const tokens = (await response.json()) as CodexTokens;
  if (!tokens.access_token) throw new Error('Invalid ChatGPT token response');
  return tokens;
}

export function registerOauthRoutes(
  _app: FastifyInstance,
  { auth, repo }: { auth: AuthService; repo: ApiRepository },
): void {
  const app = _app.withTypeProvider<ZodTypeProvider>();

  app.post('/auth/openai/codex/start', {
    schema: {
      description: 'Start Codex device login flow',
      tags: ['Onboarding'],
      response: {
        200: z.object({
          loginId: z.string(),
          verificationUrl: z.string(),
          userCode: z.string(),
        }),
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
    try {
      return await startCodexLogin();
    } catch (err) {
      return apiError(reply, 500, errorMessage(err));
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
    const session = activeLoginSessions.get(loginId);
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
