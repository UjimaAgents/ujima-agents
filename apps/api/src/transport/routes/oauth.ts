import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { ApiErrorSchema } from '@ujima/api-schema';
import { hasClaudeCodeLogin, type ApiRepository, type AuthService } from '@ujima/orchestrator';
import { readSessionToken } from '../session-token.js';
import { apiError, errorMessage } from './route-errors.js';

interface CodexLoginSession {
  loginId: string;
  deviceAuthId: string;
  verificationUrl: string;
  userCode: string;
  status: 'pending' | 'completed' | 'failed' | 'timeout';
  error?: string;
  lastUpdated: number;
  expiresAt: number;
  intervalMs: number;
}

const CODEX_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const OPENAI_AUTH_ISSUER = 'https://auth.openai.com';
const DEVICE_VERIFICATION_URL = `${OPENAI_AUTH_ISSUER}/codex/device`;
const OAUTH_POLLING_SAFETY_MARGIN_MS = 3000;
const activeLoginSessions = new Map<string, CodexLoginSession>();

function resolveCodexHome(): string {
  return process.env.CODEX_HOME?.trim() || join(homedir(), '.codex');
}

// Cleanup interval to avoid leaking processes
setInterval(() => {
  const now = Date.now();
  for (const [loginId, session] of activeLoginSessions.entries()) {
    if (now > session.expiresAt || now - session.lastUpdated > 10 * 60 * 1000) {
      session.status = 'timeout';
      activeLoginSessions.delete(loginId);
    }
  }
}, 60 * 1000);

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
    lastUpdated: Date.now(),
    expiresAt: Date.now() + (body.expires_in ?? 600) * 1000,
    intervalMs: Math.max(Number(body.interval) || 5, 1) * 1000,
  };
  activeLoginSessions.set(loginId, session);
  void pollCodexLogin(session);
  return { loginId, verificationUrl: session.verificationUrl, userCode: session.userCode };
}

async function pollCodexLogin(session: CodexLoginSession): Promise<void> {
  while (session.status === 'pending' && Date.now() < session.expiresAt) {
    await new Promise((resolve) => setTimeout(resolve, session.intervalMs + OAUTH_POLLING_SAFETY_MARGIN_MS));
    if (session.status !== 'pending') return;
    try {
      const response = await fetch(`${OPENAI_AUTH_ISSUER}/api/accounts/deviceauth/token`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'User-Agent': 'ujima/0.0.1',
        },
        body: JSON.stringify({
          device_auth_id: session.deviceAuthId,
          user_code: session.userCode,
        }),
      });

      if (response.status === 403 || response.status === 404) continue;
      if (!response.ok) throw new Error(`Device authorization failed: ${response.status}`);

      const device = await response.json() as { authorization_code?: string; code_verifier?: string };
      if (!device.authorization_code || !device.code_verifier) throw new Error('Invalid ChatGPT authorization response');

      const tokens = await exchangeCodexTokens(device.authorization_code, device.code_verifier);
      writeCodexAuth(tokens);
      session.status = 'completed';
      session.lastUpdated = Date.now();
      return;
    } catch (error) {
      session.status = 'failed';
      session.error = error instanceof Error ? error.message : String(error);
      session.lastUpdated = Date.now();
      return;
    }
  }
  if (session.status === 'pending') session.status = 'timeout';
}

async function exchangeCodexTokens(code: string, codeVerifier: string): Promise<CodexTokenResponse> {
  const response = await fetch(`${OPENAI_AUTH_ISSUER}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: `${OPENAI_AUTH_ISSUER}/deviceauth/callback`,
      client_id: CODEX_CLIENT_ID,
      code_verifier: codeVerifier,
    }).toString(),
  });
  if (!response.ok) throw new Error(`Token exchange failed: ${response.status}`);
  return response.json() as Promise<CodexTokenResponse>;
}

interface CodexTokenResponse {
  id_token?: string;
  access_token: string;
  refresh_token?: string;
  expires_in?: number;
}

function writeCodexAuth(tokens: CodexTokenResponse): void {
  const path = join(resolveCodexHome(), 'auth.json');
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, JSON.stringify({
    auth_mode: 'chatgpt',
    tokens: {
      id_token: tokens.id_token,
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token,
      expires_at: Date.now() + (tokens.expires_in ?? 3600) * 1000,
      account_id: extractAccountId(tokens),
    },
  }, null, 2), { mode: 0o600 });
}

function extractAccountId(tokens: CodexTokenResponse): string | undefined {
  return extractAccountIdFromJwt(tokens.id_token) ?? extractAccountIdFromJwt(tokens.access_token);
}

function extractAccountIdFromJwt(token: string | undefined): string | undefined {
  if (!token) return undefined;
  const parts = token.split('.');
  if (parts.length !== 3) return undefined;
  const payload = parts[1];
  if (!payload) return undefined;
  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString()) as {
      chatgpt_account_id?: string;
      organizations?: { id?: string }[];
      'https://api.openai.com/auth'?: { chatgpt_account_id?: string };
    };
    return claims.chatgpt_account_id ?? claims['https://api.openai.com/auth']?.chatgpt_account_id ?? claims.organizations?.[0]?.id;
  } catch {
    return undefined;
  }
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

    if (hasCodexAccessToken()) {
      activeLoginSessions.delete(loginId);
      return { status: 'completed' as const };
    }

    const session = activeLoginSessions.get(loginId);
    if (!session) {
      return { status: 'not_found' as const };
    }

    if (session.status === 'completed' || session.status === 'failed') {
      activeLoginSessions.delete(loginId);
    }

    return {
      status: session.status,
      error: session.error,
    };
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

function hasCodexAccessToken(): boolean {
  try {
    const auth = JSON.parse(readFileSync(join(resolveCodexHome(), 'auth.json'), 'utf8')) as {
      tokens?: { access_token?: unknown };
      OPENAI_API_KEY?: unknown;
    };
    return Boolean(
      (typeof auth.tokens?.access_token === 'string' && auth.tokens.access_token.trim()) ||
        (typeof auth.OPENAI_API_KEY === 'string' && auth.OPENAI_API_KEY.trim()),
    );
  } catch {
    return false;
  }
}
