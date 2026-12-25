import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export interface CliPreferences {
  startupPromptAnswered?: boolean;
}

export function preferencesPath(homeDir: string): string {
  return join(homeDir, 'preferences.json');
}

export function readPreferences(homeDir: string): CliPreferences {
  try {
    const parsed = JSON.parse(readFileSync(preferencesPath(homeDir), 'utf8')) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as CliPreferences) : {};
  } catch {
    return {};
  }
}

export function writePreferences(homeDir: string, patch: CliPreferences): void {
  const next = { ...readPreferences(homeDir), ...patch };
  mkdirSync(homeDir, { recursive: true });
  writeFileSync(preferencesPath(homeDir), `${JSON.stringify(next, null, 2)}\n`, 'utf8');
}

/** Ask about boot startup only on an interactive first run that hasn't answered yet. */
export function shouldAskStartupPrompt(opts: {
  interactive: boolean;
  preferences: CliPreferences;
  alreadyRegistered: boolean;
  explicitStartupFlag: boolean;
}): boolean {
  if (!opts.interactive) return false;
  if (opts.explicitStartupFlag) return false;
  if (opts.alreadyRegistered) return false;
  return opts.preferences.startupPromptAnswered !== true;
}

/** Default No: only an explicit yes registers. */
export function isYes(answer: string): boolean {
  const normalized = answer.trim().toLowerCase();
  return normalized === 'y' || normalized === 'yes';
}

export interface PidFileData {
  api?: number;
  web?: number;
  /** PID of the foreground `ujima start` supervisor, when present. */
  supervisor?: number;
  timestamp?: string;
}

/**
 * Which processes `ujima stop` should signal. The supervisor shuts its children
 * down itself, so signal only it when present; otherwise signal the children.
 */
export function pidsToStop(data: PidFileData): number[] {
  const valid = (pid: unknown): pid is number => typeof pid === 'number' && Number.isInteger(pid) && pid > 0;
  if (valid(data.supervisor)) return [data.supervisor];
  return [data.api, data.web].filter(valid);
}
