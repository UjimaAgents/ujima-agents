import { describe, expect, it } from 'vitest';
import { CURATED_REGISTRY } from './registry';

describe('curated registry', () => {
  it('includes the Day-1 minimum: filesystem + sqlite', () => {
    const ids = CURATED_REGISTRY.map((e) => e.id);
    expect(ids).toContain('filesystem');
    expect(ids).toContain('sqlite');
  });

  it('ships git, github, postgres, notion, slack (v0.2 expansion)', () => {
    const ids = CURATED_REGISTRY.map((e) => e.id);
    for (const expected of ['git', 'github', 'postgres', 'notion', 'slack']) {
      expect(ids).toContain(expected);
    }
  });

  // The sign-in adds the access token later, so these entries hold an address and no headers.
  it('gives every sign-in entry an address and no headers', () => {
    const oauthEntries = CURATED_REGISTRY.filter((e) => e.authMode === 'oauth');
    expect(oauthEntries.length).toBeGreaterThan(0);
    for (const { defaults } of oauthEntries) {
      expect(defaults.url).toBeTruthy();
      expect(defaults.headers ?? {}).toEqual({});
    }
  });
});
