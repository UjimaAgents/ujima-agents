import { createServer, type Server } from 'node:net';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { Readable } from 'node:stream';
import { afterAll, describe, expect, it, vi } from 'vitest';
import {
  isReusedPid,
  isYes,
  pidsToStop,
  readPreferences,
  shouldAskStartupPrompt,
  writePreferences,
} from './runtime-state.js';
import {
  fetchOnboardingStatus,
  isApiHealthy,
  isPortInUse,
  landingUrl,
  readPipedStdin,
} from './stack-probe.js';
import { announceWhenReady } from './open-browser.js';

const home = mkdtempSync(join(tmpdir(), 'ujima-home-'));
afterAll(() => rmSync(home, { recursive: true, force: true }));

describe('preferences', () => {
  it('round-trips startupPromptAnswered', () => {
    expect(readPreferences(home)).toEqual({});
    writePreferences(home, { startupPromptAnswered: true });
    expect(readPreferences(home)).toEqual({ startupPromptAnswered: true });
  });

  it('asks about boot startup only on an unanswered interactive first run', () => {
    const base = { interactive: true, preferences: {}, alreadyRegistered: false, explicitStartupFlag: false };
    expect(shouldAskStartupPrompt(base)).toBe(true);
    expect(shouldAskStartupPrompt({ ...base, interactive: false })).toBe(false);
    expect(shouldAskStartupPrompt({ ...base, preferences: { startupPromptAnswered: true } })).toBe(false);
    expect(shouldAskStartupPrompt({ ...base, alreadyRegistered: true })).toBe(false);
    expect(shouldAskStartupPrompt({ ...base, explicitStartupFlag: true })).toBe(false);
  });

  it('defaults the startup answer to No', () => {
    expect(isYes('')).toBe(false);
    expect(isYes('n')).toBe(false);
    expect(isYes('Y')).toBe(true);
    expect(isYes(' yes ')).toBe(true);
  });
});

describe('isReusedPid', () => {
  const dayAgo = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();

  // Windows has no start time to read, so only a restart since then can be detected.
  it.skipIf(process.platform === 'win32')('spots a process that started after its PID was recorded', () => {
    const other = spawn('sleep', ['30']);
    const ours = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 30_000)', '/lib/@ujima/agents/api/main.js']);
    try {
      expect(isReusedPid(other.pid!, dayAgo)).toBe(true);
      // The clock moved forward after the start; the process is still ours.
      expect(isReusedPid(ours.pid!, dayAgo)).toBe(false);
    } finally {
      other.kill();
      ours.kill();
    }
  });

  it('accepts the process that was running when the PID was recorded', () => {
    expect(isReusedPid(process.pid, new Date().toISOString())).toBe(false);
  });

  it('does not guess when the PID file has no time', () => {
    expect(isReusedPid(process.pid, undefined)).toBe(false);
  });
});

describe('pidsToStop', () => {
  it('stops only the supervisor when present', () => {
    expect(pidsToStop({ api: 10, web: 11, supervisor: 9 })).toEqual([9]);
  });
  it('stops children for background runs', () => {
    expect(pidsToStop({ api: 10, web: 11 })).toEqual([10, 11]);
  });
  it('ignores junk values', () => {
    expect(pidsToStop({ api: 0, web: undefined })).toEqual([]);
  });
});

describe('stack probes', () => {
  it('detects an occupied port', async () => {
    const server: Server = createServer();
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', () => r()));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    expect(await isPortInUse(port, '127.0.0.1')).toBe(true);
    await new Promise<void>((r) => server.close(() => r()));
    expect(await isPortInUse(port, '127.0.0.1')).toBe(false);
  });

  it('reports unhealthy when nothing answers', async () => {
    expect(await isApiHealthy('http://127.0.0.1:1', 300)).toBe(false);
  });

  it('reads onboarding status from /api/bootstrap', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ onboardingStatus: 'pending' }), { status: 200 }),
    );
    expect(await fetchOnboardingStatus('http://api', 'tok')).toBe('pending');
    expect(fetchMock).toHaveBeenCalledWith(
      'http://api/api/bootstrap',
      expect.objectContaining({ headers: { authorization: 'Bearer tok' } }),
    );
    fetchMock.mockResolvedValue(new Response('nope', { status: 401 }));
    expect(await fetchOnboardingStatus('http://api', 'tok')).toBe('unknown');
    fetchMock.mockRestore();
  });

  it('lands on onboarding only when pending', () => {
    expect(landingUrl('http://localhost:3452', 'pending')).toBe('http://localhost:3452/onboarding');
    expect(landingUrl('http://localhost:3452', 'ready')).toBe('http://localhost:3452');
    expect(landingUrl('http://localhost:3452', 'unknown')).toBe('http://localhost:3452');
  });

  it('reads piped stdin', async () => {
    expect(await readPipedStdin(Readable.from(['secret', 'pass\n']))).toBe('secretpass\n');
  });
});

describe('announceWhenReady', () => {
  it('does not claim ready on timeout', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const open = vi.fn();
    const result = await announceWhenReady({
      argv: ['--no-open'],
      apiHealthUrl: 'http://api/health',
      onboardingStatus: async () => 'ready',
      timeoutMs: 5_000,
      waitForReady: async () => false,
      open,
    });
    expect(result.ready).toBe(false);
    expect(open).not.toHaveBeenCalled();
    const printed = info.mock.calls.flat().join('\n');
    expect(printed).not.toContain('Stack Ready');
    expect(warn.mock.calls.flat().join('\n')).toContain("didn't respond within 5s");
    info.mockRestore();
    warn.mockRestore();
  });

  it('prints ready and points at onboarding when setup is pending', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => undefined);
    const result = await announceWhenReady({
      argv: ['--no-open'],
      apiHealthUrl: 'http://api/health',
      onboardingStatus: async () => 'pending',
      waitForReady: async () => true,
      open: vi.fn(),
    });
    expect(result).toMatchObject({ ready: true, landing: expect.stringMatching(/\/onboarding$/) });
    const printed = info.mock.calls.flat().join('\n');
    expect(printed).toContain('Stack Ready');
    expect(printed).toContain('Finish setup in your browser');
    info.mockRestore();
  });
});
