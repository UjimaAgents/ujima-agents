import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { maybeLoadTeam } from './config.js';

const dir = join(tmpdir(), 'ujima-folder-that-does-not-exist');

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('maybeLoadTeam', () => {
  it('names a requested config file that does not exist instead of ignoring it', async () => {
    const missing = join(dir, 'missing.config.ts');
    await expect(maybeLoadTeam(missing)).rejects.toThrow(`Team config not found: ${missing}`);

    vi.stubEnv('UJIMA_TEAM_CONFIG', missing);
    await expect(maybeLoadTeam()).rejects.toThrow(`Team config not found: ${missing}`);
  });

  it('returns null when no config was requested and the folder has none', async () => {
    vi.stubEnv('UJIMA_TEAM_CONFIG', undefined);
    vi.stubEnv('UJIMA_CONFIG_FILE', undefined);
    vi.spyOn(process, 'cwd').mockReturnValue(dir);
    await expect(maybeLoadTeam()).resolves.toBeNull();
  });
});
