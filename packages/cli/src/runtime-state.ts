import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { uptime } from 'node:os';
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

/** Allows for clock adjustments between the two readings. */
const PID_CLOCK_SLACK_MS = 60_000;

/** How our own processes appear in `ps`. Next.js renames the web server. */
const OWN_COMMAND = /ujima|next-server/i;

/**
 * True when the process that has this PID now started after the PID file was
 * written: the system gave the number to another program, so don't signal it.
 * On Linux the reported start time moves with the clock, so a later time alone
 * is no proof: the command must be somebody else's too.
 */
export function isReusedPid(pid: number, recordedAt: string | undefined): boolean {
  const recorded = Date.parse(recordedAt ?? '');
  if (process.platform === 'win32') {
    // No start time to read: at least catch a restart.
    return Date.now() - uptime() * 1000 > recorded + PID_CLOCK_SLACK_MS;
  }
  const read = (column: string) =>
    spawnSync('ps', ['-ww', '-o', `${column}=`, '-p', String(pid)], {
      encoding: 'utf8',
      env: { ...process.env, LC_ALL: 'C' },
    }).stdout ?? '';
  // An unreadable time is NaN, which compares false: treat the PID as ours.
  return Date.parse(read('lstart')) > recorded + PID_CLOCK_SLACK_MS && !OWN_COMMAND.test(read('args'));
}
