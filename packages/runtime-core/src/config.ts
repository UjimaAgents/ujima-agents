import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { loadAgentTeamFromFile, type AgentTeamHandle } from '@ujima/framework';

const DEFAULT_TEAM_CONFIG_FILES = ['ujima.config.ts', 'ujima.config.js'] as const;

const configPathFromEnv = (): string | undefined =>
  process.env.UJIMA_TEAM_CONFIG ?? process.env.UJIMA_CONFIG_FILE;

/** True for a file that Ujima loads as team config, now or once it exists. Loading it runs its code. */
export function isTeamConfigFile(path: string): boolean {
  const named = configPathFromEnv();
  if (named?.trim() && resolve(named) === resolve(path)) return true;
  // Not case-sensitive, like the file systems of macOS and Windows.
  return (DEFAULT_TEAM_CONFIG_FILES as readonly string[]).includes(basename(path).toLowerCase());
}

export function resolveTeamConfigPath(configPath = configPathFromEnv()): string | null {
  if (configPath && configPath.trim() !== '') {
    const absolutePath = resolve(configPath);
    return existsSync(absolutePath) ? absolutePath : null;
  }

  for (const fileName of DEFAULT_TEAM_CONFIG_FILES) {
    const absolutePath = resolve(process.cwd(), fileName);
    if (existsSync(absolutePath)) {
      return absolutePath;
    }
  }

  return null;
}

/** Returns null only when nobody asked for a config: a named file that is missing is an error. */
export async function maybeLoadTeam(
  configPath = configPathFromEnv(),
): Promise<AgentTeamHandle | null> {
  const resolvedPath = resolveTeamConfigPath(configPath);
  if (resolvedPath) return loadAgentTeamFromFile(resolvedPath);
  if (configPath?.trim()) throw new Error(`Team config not found: ${resolve(configPath)}`);
  return null;
}
