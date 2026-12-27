import { spawn } from 'node:child_process';
import chalk from 'chalk';
import { DEFAULT_BIND_HOST, DEFAULT_BIND_PORT } from '@ujima/api-schema';
import {
  printInfoRow,
  printReadyLine,
  printSplash,
} from './cli-branding.js';
import { landingUrl, type OnboardingStatus } from './stack-probe.js';

export const DEFAULT_WEB_PORT = '3452';
const READY_TIMEOUT_MS = 60_000;
const POLL_INTERVAL_MS = 500;

export function buildWebUrl(): string {
  const port = process.env.WEB_PORT ?? DEFAULT_WEB_PORT;
  return `http://localhost:${port}`;
}

export function buildApiDisplayUrl(): string {
  const host = process.env.UJIMA_BIND_HOST ?? DEFAULT_BIND_HOST;
  const port = process.env.UJIMA_PORT ?? String(DEFAULT_BIND_PORT);
  const displayHost = host === '127.0.0.1' || host === '0.0.0.0' ? 'localhost' : host;
  return `http://${displayHost}:${port}`;
}

export function shouldSkipOpenBrowser(argv: string[]): boolean {
  if (argv.includes('--no-open')) return true;
  const env = process.env.UJIMA_NO_OPEN;
  if (env === '1' || env === 'true') return true;
  if (!process.stdout.isTTY) return true;
  return false;
}

export async function waitForHttpReady(
  url: string,
  timeoutMs = READY_TIMEOUT_MS,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url, { method: 'GET', signal: AbortSignal.timeout(3_000) });
      if (response.ok) return true;
    } catch {
      // keep polling
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS));
  }
  return false;
}

export function openBrowser(url: string): void {
  const platform = process.platform;
  let command: string;
  let args: string[];
  if (platform === 'darwin') {
    command = 'open';
    args = [url];
  } else if (platform === 'win32') {
    command = 'cmd';
    args = ['/c', 'start', '', url];
  } else {
    command = 'xdg-open';
    args = [url];
  }

  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.unref();
}

export function printStackReady(opts: {
  webUrl: string;
  apiUrl: string;
  openedUrl: string | null;
  setupUrl: string | null;
}): void {
  printSplash();
  printReadyLine('Stack Ready');
  printInfoRow('Web:', opts.webUrl, { underline: true });
  printInfoRow('API:', opts.apiUrl, { underline: true });
  if (opts.openedUrl) {
    printInfoRow('Browser:', `Opened ${opts.openedUrl}`, { dim: true });
  }
  if (opts.setupUrl) {
    console.info(`   Finish setup in your browser: ${chalk.cyan.underline(opts.setupUrl)}`);
  }
}

export interface AnnounceOptions {
  argv: string[];
  /** e.g. http://127.0.0.1:7511/health */
  apiHealthUrl: string;
  onboardingStatus: () => Promise<OnboardingStatus>;
  timeoutMs?: number;
  /** Injectable for tests. */
  waitForReady?: (url: string, timeoutMs: number) => Promise<boolean>;
  open?: (url: string) => void;
}

export type AnnounceResult =
  | { ready: true; openedUrl: string | null; landing: string }
  | { ready: false; openedUrl: string | null };

/**
 * Wait for the web UI and API to answer, then print "Stack Ready" and open the browser
 * (onboarding page when the org isn't set up yet). Never claims ready on timeout.
 */
export async function announceWhenReady(opts: AnnounceOptions): Promise<AnnounceResult> {
  const timeoutMs = opts.timeoutMs ?? READY_TIMEOUT_MS;
  const wait = opts.waitForReady ?? waitForHttpReady;
  const open = opts.open ?? openBrowser;
  const webUrl = buildWebUrl();
  const apiUrl = buildApiDisplayUrl();
  const mayOpen = !shouldSkipOpenBrowser(opts.argv);

  const [webReady, apiReady] = await Promise.all([
    wait(webUrl, timeoutMs),
    wait(opts.apiHealthUrl, timeoutMs),
  ]);

  if (!webReady || !apiReady) {
    const seconds = Math.round(timeoutMs / 1000);
    console.warn(
      `   ${chalk.yellow('⚠')} ${chalk.bold(`The web UI didn't respond within ${seconds}s.`)} Check the output above.`,
    );
    if (mayOpen) {
      open(webUrl);
      console.warn(chalk.dim(`   Opened ${webUrl} anyway; it may show an error until Ujima finishes starting.`));
      return { ready: false, openedUrl: webUrl };
    }
    return { ready: false, openedUrl: null };
  }

  let status: OnboardingStatus = 'unknown';
  try {
    status = await opts.onboardingStatus();
  } catch {
    status = 'unknown';
  }
  const landing = landingUrl(webUrl, status);
  let openedUrl: string | null = null;
  if (mayOpen) {
    open(landing);
    openedUrl = landing;
  }
  printStackReady({
    webUrl,
    apiUrl,
    openedUrl,
    setupUrl: status === 'pending' ? landing : null,
  });
  return { ready: true, openedUrl, landing };
}
