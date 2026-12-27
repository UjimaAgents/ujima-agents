import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { join } from 'node:path';

export function isClaudeCodeAuthMode(value: unknown): value is 'claude-code' {
  return value === 'claude-code';
}

export const CLAUDE_CODE_SESSION_MARKER = 'claude-code-session';

/** The folder Claude Code is told to use, or undefined for its default `~/.claude`. */
function configuredClaudeHome(): string | undefined {
  return process.env.CLAUDE_CODE_HOME?.trim() || process.env.CLAUDE_CONFIG_DIR?.trim() || undefined;
}

/**
 * Claude Code on macOS keeps its login in the Keychain, not in a file. This
 * asks only whether the entry exists: without `-w` or `-g`, `security` never
 * returns the secret. The names must match the ones Claude Code uses.
 */
function hasKeychainLogin(claudeHome: string | undefined): boolean {
  if (process.platform !== 'darwin') return false;
  const suffix = claudeHome ? `-${createHash('sha256').update(claudeHome).digest('hex').slice(0, 8)}` : '';
  const user = process.env.USER || userInfo().username;
  const account = /^[a-zA-Z0-9._-]+$/.test(user) ? user : 'claude-code-user';
  const args = ['find-generic-password', '-a', account, '-s', `Claude Code-credentials${suffix}`];
  return spawnSync('security', args, { stdio: 'ignore', timeout: 2_000 }).status === 0;
}

export function hasClaudeCodeLogin(): boolean {
  // Made with `claude setup-token`, for computers without a browser.
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN?.trim()) return true;
  try {
    const configuredHome = configuredClaudeHome();
    const claudeHome = configuredHome ?? join(homedir(), '.claude');
    for (const file of [join(claudeHome, '.credentials.json'), join(claudeHome, 'credentials.json')]) {
      if (!existsSync(file)) continue;
      const parsed = JSON.parse(readFileSync(file, 'utf8')) as unknown;
      if (containsCredentialToken(parsed)) return true;
    }
    return hasKeychainLogin(configuredHome);
  } catch {
    return false;
  }
}

function containsCredentialToken(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  for (const [key, child] of Object.entries(value)) {
    if (/^(access[_-]?token|refresh[_-]?token|token)$/i.test(key) && typeof child === 'string' && child.trim()) {
      return true;
    }
    if (containsCredentialToken(child)) return true;
  }
  return false;
}

export function resolveAnthropicAccessToken(params: {
  providerName: string;
  authMode?: unknown;
  storedCredential?: string | null;
}): string | null {
  if (isClaudeCodeAuthMode(params.authMode) || params.storedCredential === CLAUDE_CODE_SESSION_MARKER) {
    return hasClaudeCodeLogin() ? 'claude-code-session' : null;
  }

  const stored = params.storedCredential?.trim();
  if (stored) return stored;

  if (params.providerName === 'anthropic-claude-code') {
    return hasClaudeCodeLogin() ? 'claude-code-session' : null;
  }

  return null;
}
