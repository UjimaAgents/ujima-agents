import { createHash, randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import { CODEX_CLIENT_ID, OPENAI_AUTH_ISSUER } from '@ujima/orchestrator';

const REDIRECT = new URL('http://localhost:1455/auth/callback');
const secret = () => randomBytes(32).toString('base64url');

/** The authorization code stays on the daemon. The web app only receives the sign-in URL. */
export async function openCodexBrowserLogin(
  signal: AbortSignal,
  complete: (code: string | null, verifier: string, redirect: string) => Promise<boolean>,
): Promise<string | null> {
  const verifier = secret();
  const state = secret();
  const authorization = new URL('/oauth/authorize', OPENAI_AUTH_ISSUER);
  authorization.search = new URLSearchParams({
    client_id: CODEX_CLIENT_ID,
    response_type: 'code',
    scope: 'openid profile email offline_access',
    redirect_uri: REDIRECT.href,
    state,
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256',
    id_token_add_organizations: 'true',
    codex_cli_simplified_flow: 'true',
    originator: 'ujima',
  }).toString();

  let used = false;
  const server = createServer(async (request, reply) => {
    reply.setHeader('Cache-Control', 'no-store');
    reply.setHeader('Referrer-Policy', 'no-referrer');
    reply.setHeader('Content-Type', 'text/plain; charset=utf-8');
    const url = URL.parse(request.url ?? '', REDIRECT);
    if (request.method !== 'GET' || request.headers.host !== REDIRECT.host ||
        url?.origin !== REDIRECT.origin || url.pathname !== REDIRECT.pathname ||
        url.searchParams.get('state') !== state || used || signal.aborted) {
      reply.writeHead(400).end('Invalid or expired sign-in link.');
      return;
    }
    used = true;
    const ok = await complete(url.searchParams.get('code'), verifier, REDIRECT.href);
    reply.end(ok ? 'ChatGPT connected. You can close this tab and return to Ujima.' : 'Sign-in did not finish. Return to Ujima to try again.');
  });
  // Another app may already be signing in on the registered callback port.
  return new Promise((resolve) => {
    server.on('error', () => resolve(null));
    server.listen({ port: Number(REDIRECT.port), host: '127.0.0.1', signal }, () => resolve(authorization.href));
    signal.addEventListener('abort', () => resolve(null), { once: true });
  });
}
