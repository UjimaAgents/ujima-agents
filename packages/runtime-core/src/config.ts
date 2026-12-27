import { existsSync } from 'node:fs';
import { basename, resolve } from 'node:path';
import { loadAgentTeamFromFile, type AgentTeamHandle } from '@ujima/framework';
import { realPathOf } from '@ujima/shared/workspace';
import { foldFileName } from '@ujima/shared/workspace-file-filters';

const DEFAULT_TEAM_CONFIG_FILES = ['ujima.config.ts', 'ujima.config.js'] as const;

const configPathFromEnv = (): string | undefined =>
  process.env.UJIMA_TEAM_CONFIG ?? process.env.UJIMA_CONFIG_FILE;

/** True for a file that Ujima loads as team config, now or once it exists. Loading it runs its code. */
export function isTeamConfigFile(path: string): boolean {
  const named = configPathFromEnv();
  const sameFile = (a: string, b: string) => foldFileName(realPathOf(resolve(a))) === foldFileName(realPathOf(resolve(b)));
  if (named?.trim() && sameFile(named, path)) return true;
  return (DEFAULT_TEAM_CONFIG_FILES as readonly string[]).includes(foldFileName(basename(path)));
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
