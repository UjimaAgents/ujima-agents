import { createServer } from 'node:net';

export const HEALTH_TIMEOUT_MS = 1_500;

/** True when GET <apiBaseUrl>/health answers 200 with status "ok" within the timeout. */
export async function isApiHealthy(apiBaseUrl: string, timeoutMs = HEALTH_TIMEOUT_MS): Promise<boolean> {
  try {
    const res = await fetch(`${apiBaseUrl}/health`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) return false;
    const body = (await res.json().catch(() => null)) as { status?: unknown } | null;
    return body?.status === 'ok';
  } catch {
    return false;
  }
}

/** True when something else is already listening on host:port. */
export function isPortInUse(port: number, host: string): Promise<boolean> {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', (err: NodeJS.ErrnoException) => {
      resolve(err.code === 'EADDRINUSE' || err.code === 'EACCES');
    });
    server.once('listening', () => {
      server.close(() => resolve(false));
    });
    server.listen(port, host);
  });
}

export type OnboardingStatus = 'pending' | 'ready' | 'unknown';

/** Best-effort read of /api/bootstrap onboardingStatus. Any failure → "unknown". */
export async function fetchOnboardingStatus(
  apiBaseUrl: string,
  token: string,
  timeoutMs = 3_000,
): Promise<OnboardingStatus> {
  try {
    const res = await fetch(`${apiBaseUrl}/api/bootstrap`, {
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) return 'unknown';
    const body = (await res.json()) as { onboardingStatus?: unknown };
    return body.onboardingStatus === 'pending' || body.onboardingStatus === 'ready'
      ? body.onboardingStatus
      : 'unknown';
  } catch {
    return 'unknown';
  }
}

/** Where the browser should land after start: onboarding when the org isn't set up yet. */
export function landingUrl(webUrl: string, status: OnboardingStatus): string {
  return status === 'pending' ? `${webUrl}/onboarding` : webUrl;
}

export async function readPipedStdin(stream: NodeJS.ReadableStream = process.stdin): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return Buffer.concat(chunks).toString('utf8');
}
