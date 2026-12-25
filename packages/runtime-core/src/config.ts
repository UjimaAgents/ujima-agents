import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { loadAgentTeamFromFile, type AgentTeamHandle } from '@ujima/framework';

const DEFAULT_TEAM_CONFIG_FILES = ['ujima.config.ts', 'ujima.config.js'] as const;

export function resolveTeamConfigPath(
  configPath = process.env.UJIMA_TEAM_CONFIG ?? process.env.UJIMA_CONFIG_FILE,
): string | null {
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

export async function maybeLoadTeam(configPath?: string): Promise<AgentTeamHandle | null> {
  const resolvedPath = resolveTeamConfigPath(configPath);
  if (!resolvedPath) return null;
  return loadAgentTeamFromFile(resolvedPath);
}
