import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchLatestVersion } from './version.js';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetchLatestVersion', () => {
  it('gives up when the registry does not answer in time', async () => {
    vi.stubGlobal(
      'fetch',
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    await expect(fetchLatestVersion(20)).rejects.toThrow(/timeout/i);
  });
});
