import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { hasClaudeCodeLogin } from './claude-code-auth.js';

describe('Claude Code sign-in check on macOS', () => {
  const realPlatform = process.platform;
  let dir: string;

  /** Puts a stand-in for the macOS `security` program first on the PATH. */
  function stubSecurity(exitCode: number) {
    const script = `#!/bin/sh\nprintf '%s\\n' "$@" > "${dir}/args"\nexit ${exitCode}\n`;
    writeFileSync(join(dir, 'security'), script, { mode: 0o755 });
    // macOS scans a new script on its first start, which can take longer than the check waits.
    spawnSync(join(dir, 'security'));
    vi.stubEnv('PATH', `${dir}:${process.env.PATH}`);
  }

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'ujima-claude-keychain-'));
    vi.stubEnv('CLAUDE_CODE_HOME', '/tmp/claude-home');
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', '');
    vi.stubEnv('USER', 'ada');
    Object.defineProperty(process, 'platform', { value: 'darwin' });
  });

  afterEach(() => {
    Object.defineProperty(process, 'platform', { value: realPlatform });
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('accepts a login kept in the Keychain, without asking for the secret', () => {
    stubSecurity(0);
    expect(hasClaudeCodeLogin()).toBe(true);
    // The suffix is the start of sha256('/tmp/claude-home'), as Claude Code names it.
    expect(readFileSync(join(dir, 'args'), 'utf8').trim().split('\n')).toEqual([
      'find-generic-password',
      '-a',
      'ada',
      '-s',
      'Claude Code-credentials-ee668b60',
    ]);
  });

  it('reports no login when the Keychain has no entry, unless there is a token', () => {
    stubSecurity(44);
    expect(hasClaudeCodeLogin()).toBe(false);
    vi.stubEnv('CLAUDE_CODE_OAUTH_TOKEN', 'token');
    expect(hasClaudeCodeLogin()).toBe(true);
  });
});
