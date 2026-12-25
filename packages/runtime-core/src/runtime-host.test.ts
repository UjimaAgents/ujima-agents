import { describe, it, expect } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createRuntimeHost } from './runtime-host';
import { createBufferLogger } from './logger';

describe('createRuntimeHost', () => {
  it('opens db under the home dir and shuts down cleanly', async () => {
    const home = await mkdtemp(join(tmpdir(), 'ujima-host-'));
    const logger = createBufferLogger();
    const host = await createRuntimeHost({ homeDir: home, logger });
    expect(host.dbPath).toBe(join(home, 'data', 'ujima.db'));
    await host.shutdown();
    expect(logger.entries.some((e) => e.message === 'runtime-host: shutdown complete')).toBe(true);
    // Run with `bunx --bun vitest` to cover the Bun driver, which the daemon uses.
    expect(logger.entries.filter((e) => e.level === 'warn')).toEqual([]);
  });
});
