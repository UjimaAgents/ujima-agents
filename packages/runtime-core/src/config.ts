import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadAgentTeamFromFile, type AgentTeamHandle } from '@ujima/framework';

const DEFAULT_TEAM_CONFIG_FILES = ['ujima.config.ts', 'ujima.config.js'] as const;
const LOCAL_ORIGIN = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;

const configPathFromEnv = (): string | undefined =>
  process.env.UJIMA_TEAM_CONFIG ?? process.env.UJIMA_CONFIG_FILE;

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

export function isAllowedLocalOrigin(origin: string | null | undefined): boolean {
  if (!origin) return true;
  return LOCAL_ORIGIN.test(origin);
}
