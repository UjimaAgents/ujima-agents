import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it } from 'vitest';
import { MemoryEntrySchema } from '@ujima/shared';
import { openDatabase } from '@ujima/context-store';
import { Repository } from './index.js';

describe('memory entries repository', () => {
  let repo: Repository;
  const organizationId = randomUUID();
  const memberId = randomUUID();
  const nowIso = new Date().toISOString();

  beforeEach(() => {
    repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  });

  function baseMemory(overrides: Record<string, unknown> = {}) {
    return MemoryEntrySchema.parse({
      id: randomUUID(),
      organizationId,
      memberId,
      kind: 'fact',
      key: 'test.key',
      content: 'Mason deleted the scheduler successfully.',
      metadata: {},
      createdAt: nowIso,
      ...overrides,
    });
  }

  it('creates and retrieves a memory entry', async () => {
    const memory = baseMemory({ id: 'mem-1', key: 'quinn.lang', content: 'Quinn knows python.' });
    await repo.upsertMemoryEntry(memory);

    const stored = (await repo.recallMemoryEntries({ organizationId, memberId })).find((entry) => entry.id === 'mem-1');
    expect(stored).toBeDefined();
    expect(stored?.content).toBe('Quinn knows python.');
    expect(stored?.key).toBe('quinn.lang');
  });

  it('recalls memory entries by query', async () => {
    await repo.upsertMemoryEntry(baseMemory({ id: 'm1', key: 'lang.python', content: 'Carter knows python and bun.' }));
    await repo.upsertMemoryEntry(baseMemory({ id: 'm2', key: 'lang.ruby', content: 'Carter knows ruby too.' }));

    const recalled = await repo.recallMemoryEntries({
      organizationId,
      memberId,
      query: 'python',
      limit: 5,
    });

    expect(recalled.map((entry) => entry.id)).toEqual(['m1']);
  });

  it('recalls with fuzzy matching for typos', async () => {
    await repo.upsertMemoryEntry(baseMemory({ id: 'm1', key: 'deployment.config', content: 'Deploy config is in us-west-2.' }));
    await repo.upsertMemoryEntry(baseMemory({ id: 'm2', key: 'user.preferences', content: 'User prefers concise replies.' }));

    // "deploy config" should fuzzy-match "deployment.config"
    const fuzzy = await repo.recallMemoryEntries({
      organizationId,
      memberId,
      query: 'deploy config',
      limit: 5,
    });

    expect(fuzzy.length).toBeGreaterThanOrEqual(1);
    expect(fuzzy[0]?.id).toBe('m1');
  });

  describe('query matching', () => {
    const entries = {
      'deploy.config':
        'Production deploys run through GitHub Actions; the staging branch is release/staging and needs approval from the CTO before promotion.',
      'user.preferences':
        'Owner wants short answers. Owner dislikes emojis. Reports go out on Friday afternoon and invoices are sent by Stripe on the first day.',
      canary: 'The canary token is amber-otter-812',
      'db.engine': 'Team uses Postgres on RDS, region us-west-2, with nightly snapshots kept for 30 days',
    };
    const recallKeys = async (query: string) =>
      (await repo.recallMemoryEntries({ organizationId, memberId, query, limit: 10 })).map((entry) => entry.key);

    beforeEach(async () => {
      for (const [key, content] of Object.entries(entries)) {
        await repo.upsertMemoryEntry(baseMemory({ id: key, key, content }));
      }
    });

    it.each([
      ['Stripe', 'user.preferences'], // word deep inside the entry
      ['promotion', 'deploy.config'],
      ['how do we deploy to production?', 'deploy.config'], // full sentence
      ['what does the owner like?', 'user.preferences'],
      ['who approves a promotion?', 'deploy.config'],
      ['amber otter', 'canary'], // dash in the entry, space in the query
      ['amber-otter-812', 'canary'],
      ['databse snapshots', 'db.engine'], // typo
      ['deployment', 'deploy.config'], // other form of the word
    ])('finds the entry for "%s"', async (query, key) => {
      expect((await recallKeys(query))[0]).toBe(key);
    });

    it.each([
      'what is the weather like tomorrow in Lagos?',
      'can you write me a poem about cats and dogs?',
      'is there any plan for the kubernetes ingress?',
      'who are you?',
    ])('returns nothing for the unrelated question "%s"', async (query) => {
      expect(await recallKeys(query)).toEqual([]);
    });

    it('finds an old entry behind many newer ones', async () => {
      await repo.upsertMemoryEntry(
        baseMemory({ id: 'old', key: 'vpn.host', content: 'The office VPN host is falcon.', createdAt: '2020-01-01T00:00:00.000Z' }),
      );
      for (let i = 0; i < 250; i += 1) {
        await repo.upsertMemoryEntry(baseMemory({ id: `n${i}`, key: `note.${i}`, content: `Meeting summary number ${i}` }));
      }
      expect((await recallKeys('vpn host'))[0]).toBe('vpn.host');
    });
  });

  it('deletes a memory entry', async () => {
    await repo.upsertMemoryEntry(baseMemory({ id: 'd1', key: 'temp.note' }));
    expect(await repo.deleteMemoryEntry(organizationId, memberId, 'temp.note')).toBe(true);
    expect(
      await repo.recallMemoryEntries({ organizationId, memberId, keyPrefix: 'temp.', limit: 5 }),
    ).toHaveLength(0);
  });
});
