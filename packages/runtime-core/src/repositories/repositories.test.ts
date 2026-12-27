import { randomUUID } from 'node:crypto';
import { expect, test, vi } from 'vitest';
import { MessageSchema, OrganizationSchema, type Member, type RunState } from '@ujima/shared';
import { openDatabase } from '@ujima/context-store';
import type { SecretStore } from '../secret-store.js';
import { Repository } from './index.js';

function createCountingSecretStore(): SecretStore & { count(): number } {
  const map = new Map<string, string>();
  return {
    write(value) {
      const keyRef = randomUUID();
      map.set(keyRef, value);
      return keyRef;
    },
    read(keyRef) {
      return map.get(keyRef) ?? null;
    },
    delete(keyRef) {
      map.delete(keyRef);
    },
    count() {
      return map.size;
    },
  };
}

test('provider credentials stay scoped to their organization', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));

  const firstOrganization = OrganizationSchema.parse({
    id: randomUUID(),
    name: 'First Org',
    workspace: {
      root: '/tmp/first-org',
      roleScopes: {},
    },
  });

  const secondOrganization = OrganizationSchema.parse({
    id: randomUUID(),
    name: 'Second Org',
    workspace: {
      root: '/tmp/second-org',
      roleScopes: {},
    },
  });

  repo.saveOrganization(firstOrganization);
  repo.saveProviderCredential(firstOrganization.id, 'openai', 'sk-first');
  repo.saveOrganization(secondOrganization);

  expect(repo.getProviderCredential(firstOrganization.id, 'openai')).toBe('sk-first');
  expect(repo.getProviderCredential(secondOrganization.id, 'openai')).toBeNull();
  expect(repo.getOrganization(secondOrganization.id)?.id).toBe(secondOrganization.id);
});

test('saveOrganization upserts the matching workspace catalog row', () => {
  const db = openDatabase({ dbPath: ':memory:' });
  const repo = new Repository(db);
  const org = OrganizationSchema.parse({
    id: randomUUID(),
    name: 'Workspace Org',
    workspace: {
      root: './tmp/workspace-org',
      roleScopes: {},
    },
  });

  repo.saveOrganization(org);
  const firstRow = db
    .prepare('SELECT id, root_path, label FROM workspaces WHERE id = ?')
    .get(`ws_${org.id}`) as { id: string; root_path: string; label: string } | undefined;

  expect(firstRow?.id).toBe(`ws_${org.id}`);
  expect(firstRow?.root_path).toBeDefined();
  expect(firstRow?.label).toBe('Workspace Org');

  repo.saveOrganization({
    ...org,
    name: 'Renamed Workspace Org',
    workspace: { ...org.workspace, root: '/tmp/workspace-org-renamed' },
  });
  const updatedRow = db
    .prepare('SELECT id, root_path, label FROM workspaces WHERE id = ?')
    .get(`ws_${org.id}`) as { id: string; root_path: string; label: string } | undefined;

  expect(updatedRow?.label).toBe('Renamed Workspace Org');
  expect(updatedRow?.root_path).toContain('workspace-org-renamed');
});

test('members are isolated per organization and preserve role name', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  const orgId = randomUUID();
  const now = new Date().toISOString();

  repo.saveOrganization(
    OrganizationSchema.parse({
      id: orgId,
      name: 'Org',
      workspace: { root: '/tmp/org', roleScopes: {} },
    }),
  );

  repo.saveMember({
    id: randomUUID(),
    organizationId: orgId,
    name: 'Alice',
    kind: 'human',
    roleName: 'Project Manager',
    presence: 'online',
    createdAt: now,
  });

  const otherOrgId = randomUUID();
  repo.saveOrganization(
    OrganizationSchema.parse({
      id: otherOrgId,
      name: 'Other',
      workspace: { root: '/tmp/other', roleScopes: {} },
    }),
  );
  repo.saveMember({
    id: randomUUID(),
    organizationId: otherOrgId,
    name: 'Bob',
    kind: 'agent',
    roleName: 'Reviewer',
    presence: 'offline',
    createdAt: now,
  });

  const members = repo.listMembers(orgId);
  expect(members).toHaveLength(1);
  expect(members[0]?.roleName).toBe('Project Manager');
});

test('provider credentials round-trip through the secret store, not plaintext DB', () => {
  const secrets = createCountingSecretStore();
  const db = openDatabase({ dbPath: ':memory:' });
  const repo = new Repository(db, secrets);

  const org = OrganizationSchema.parse({
    id: randomUUID(),
    name: 'Secret Org',
    workspace: { root: '/tmp/secret-org', roleScopes: {} },
  });
  repo.saveOrganization(org);
  repo.saveProviderCredential(org.id, 'openai', 'sk-plaintext');

  const row = db
    .prepare('SELECT key_ref FROM provider_credentials WHERE organization_id = ? AND provider_name = ?')
    .get(org.id, 'openai') as { key_ref: string } | undefined;

  expect(row?.key_ref).toBeDefined();
  expect(row?.key_ref).not.toBe('sk-plaintext');
  expect(repo.getProviderCredential(org.id, 'openai')).toBe('sk-plaintext');
});

test('getLatestHumanMessageInThread returns newest human by timestamp', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  const orgId = randomUUID();
  const now = '2026-05-04T19:07:00.000Z';

  repo.saveOrganization(
    OrganizationSchema.parse({
      id: orgId,
      name: 'Latest Human Org',
      workspace: { root: '/tmp/latest-human', roleScopes: {} },
    }),
  );
  repo.saveChannel({
    id: 'general',
    organizationId: orgId,
    name: 'general',
    kind: 'general',
    topic: '',
    memberIds: [],
  });
  repo.ensureThread({
    id: 'general',
    organizationId: orgId,
    channelId: 'general',
    title: 'general',
    memberIds: [],
    createdAt: now,
  });

  repo.saveMessage(
    MessageSchema.parse({
      id: 'h-old',
      organizationId: orgId,
      threadId: 'general',
      channelId: 'general',
      senderId: 'u1',
      senderKind: 'human',
      kind: 'human',
      content: 'first',
      mentions: [],
      metadata: { goalMode: false },
      createdAt: '2026-05-04T19:07:01.000Z',
    }),
  );
  for (let i = 0; i < 3; i++) {
    repo.saveMessage(
      MessageSchema.parse({
        id: `a-${i}`,
        organizationId: orgId,
        threadId: 'general',
        channelId: 'general',
        senderId: 'agent',
        senderKind: 'agent',
        kind: 'agent',
        content: `agent ${i}`,
        mentions: [],
        createdAt: `2026-05-04T19:07:0${2 + i}.000Z`,
      }),
    );
  }
  repo.saveMessage(
    MessageSchema.parse({
      id: 'h-new',
      organizationId: orgId,
      threadId: 'general',
      channelId: 'general',
      senderId: 'u1',
      senderKind: 'human',
      kind: 'human',
      content: 'second',
      mentions: [],
      metadata: { goalMode: true },
      createdAt: '2026-05-04T19:07:09.000Z',
    }),
  );

  const latest = repo.getLatestHumanMessageInThread(orgId, 'general');
  expect(latest?.id).toBe('h-new');
  expect(latest?.metadata).toEqual({ goalMode: true });
});

test('agentTurnsSinceHumanMessage counts turns agents started since a person last wrote', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  const orgId = randomUUID();
  const start = Date.now() - 60_000;
  const at = (second: number) => new Date(start + second * 1000).toISOString();
  const yesterday = -24 * 60 * 60;
  repo.saveOrganization(
    OrganizationSchema.parse({ id: orgId, name: 'Turns', workspace: { root: '/tmp/turns', roleScopes: {} } }),
  );
  for (const [id, kind] of [['ava', 'agent'], ['ben', 'agent'], ['pat', 'human']] as const) {
    repo.saveMember({ id, organizationId: orgId, name: id, kind, roleName: 'member', presence: 'online' } as Member);
  }
  for (const id of ['general', 'dm:ava:ben', 'planning']) {
    repo.ensureThread({ id, organizationId: orgId, title: id, memberIds: [], createdAt: at(0) });
  }
  const run = (threadId: string, second: number, byMemberId: string, wakeReason: string | null = 'mention') =>
    repo.saveRun({
      id: randomUUID(), organizationId: orgId, agentId: 'ava', threadId, status: 'completed', step: 'completed',
      summary: '', startedAt: at(second), byMemberId, wakeReason,
    } as RunState);
  const write = (threadId: string, second: number, kind: 'human' | 'system') =>
    repo.saveMessage(
      MessageSchema.parse({
        id: randomUUID(), organizationId: orgId, threadId, senderId: 'pat', senderKind: 'human', kind, content: 'x', createdAt: at(second),
      }),
    );

  // Agent ids repeat across workspaces; another workspace must not count.
  const otherOrgId = randomUUID();
  repo.saveOrganization(
    OrganizationSchema.parse({ id: otherOrgId, name: 'Other', workspace: { root: '/tmp/other', roleScopes: {} } }),
  );
  repo.saveMember({ id: 'ben', organizationId: otherOrgId, name: 'ben', kind: 'agent', roleName: 'member', presence: 'online' } as Member);

  run('general', 1, 'ben');
  write('general', 2, 'human');
  run('general', 3, 'ben');
  run('general', 4, 'ben');
  run('general', 5, 'pat');
  run('general', 6, 'system');
  run('general', 7, 'ben', null); // a workflow step, not a wake
  write('general', 8, 'system');
  expect(repo.agentTurnsSinceHumanMessage(orgId, 'general')).toEqual({ turns: 2, since: at(2) });

  // Nobody writes in a DM between agents, so a human message anywhere resets it.
  run('dm:ava:ben', 1, 'ben');
  run('dm:ava:ben', 9, 'ben');
  expect(repo.agentTurnsSinceHumanMessage(orgId, 'dm:ava:ben')).toEqual({ turns: 1, since: at(2) });

  // Turns of an earlier day do not add up.
  write('planning', yesterday - 9, 'human');
  run('planning', yesterday - 5, 'ben');
  run('planning', 3, 'ben');
  expect(repo.agentTurnsSinceHumanMessage(orgId, 'planning')).toEqual({ turns: 1, since: at(yesterday - 9) });
});

// L10 race-safety: migration 021 enforces uniqueness in the DB.
// Two inserts with the same (org, sender, thread, clientMessageId)
// triple must dedupe — saveMessage catches the UNIQUE constraint
// and returns the existing row instead of bubbling the error.
test('saveMessage is race-safe on duplicate clientMessageId (returns winner instead of throwing)', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  const orgId = randomUUID();
  repo.saveOrganization(
    OrganizationSchema.parse({
      id: orgId,
      name: 'Race Org',
      workspace: { root: '/tmp/race-org', roleScopes: {} },
    }),
  );
  const senderId = 'owner';
  const sharedClientMessageId = 'concurrent-retry-token';

  const first = repo.saveMessage(
    MessageSchema.parse({
      id: 'msg-winner',
      organizationId: orgId,
      threadId: 'thread-1',
      channelId: 'thread-1',
      senderId,
      senderKind: 'human',
      kind: 'human',
      content: 'first to commit',
      mentions: [],
      clientMessageId: sharedClientMessageId,
      createdAt: '2026-05-04T19:07:01.000Z',
    }),
  );
  expect(first.id).toBe('msg-winner');

  // Second concurrent attempt with the SAME triple — different
  // message id (because it was generated server-side for a
  // retried POST), same dedupe key.
  const second = repo.saveMessage(
    MessageSchema.parse({
      id: 'msg-loser',
      organizationId: orgId,
      threadId: 'thread-1',
      channelId: 'thread-1',
      senderId,
      senderKind: 'human',
      kind: 'human',
      content: 'second arrival',
      mentions: [],
      clientMessageId: sharedClientMessageId,
      createdAt: '2026-05-04T19:07:01.050Z',
    }),
  );
  // Recovery: caller gets the WINNER, not the loser's payload.
  expect(second.id).toBe('msg-winner');
  expect(second.content).toBe('first to commit');

  // Only one row persisted.
  expect(
    repo.listMessages(orgId, 'thread-1').data.filter(
      (m) => (m as { clientMessageId?: string }).clientMessageId === sharedClientMessageId,
    ),
  ).toHaveLength(1);
});

test('hasApprovalGrant matches org-wide canonical scope regardless of requesting agent', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  const orgId = randomUUID();
  repo.saveOrganization(
    OrganizationSchema.parse({
      id: orgId,
      name: 'Org-Wide Grant Org',
      workspace: { root: '/tmp/org-wide-grant', roleScopes: {} },
    }),
  );

  const grantScope = 'shell:{"cwd":"/workspace","command":"npm","args":["test"]}';
  repo.saveApproval({
    id: randomUUID(),
    organizationId: orgId,
    runId: randomUUID(),
    toolCallId: randomUUID(),
    requestedBy: 'agent-owner',
    resourceType: 'shell',
    resourcePath: '/workspace',
    action: 'execute',
    status: 'approved',
    reason: `grant:always_allow:scope=${encodeURIComponent(grantScope)};note=owner-grant`,
    createdAt: new Date().toISOString(),
    resolvedAt: new Date().toISOString(),
  });

  expect(
    repo.hasApprovalGrant({
      organizationId: orgId,
      runId: randomUUID(),
      resourceType: 'shell',
      action: 'execute',
      approvalScope: grantScope,
    }),
  ).toBe(true);
});

test('a connector grant for the rest of a run ends with that run', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  const orgId = randomUUID();
  repo.saveOrganization(
    OrganizationSchema.parse({
      id: orgId,
      name: 'Run Grant Org',
      workspace: { root: '/tmp/run-grant', roleScopes: {} },
    }),
  );
  const approvalScope = 'connector:{"serverId":"s","serverDisplayName":"","toolName":"send","argsPreview":""}';
  const save = (runId: string, prefix: string, scope: string) =>
    repo.saveApproval({
      id: randomUUID(),
      organizationId: orgId,
      runId,
      requestedBy: 'agent',
      resourceType: 'mcp',
      resourcePath: 's',
      action: 'execute',
      status: 'approved',
      reason: `grant:${prefix}:scope=${encodeURIComponent(scope)};note=`,
      createdAt: new Date().toISOString(),
      resolvedAt: new Date().toISOString(),
    });
  const isGranted = (runId: string) =>
    repo.hasApprovalGrant({ organizationId: orgId, runId, resourceType: 'mcp', action: 'execute', approvalScope });

  save('run-1', 'always_allow_family', approvalScope);
  expect(isGranted('run-1')).toBe(true);
  expect(isGranted('run-2')).toBe(false);
  expect(repo.listApprovalGrants(orgId)).toEqual([]);

  save('run-1', 'always_allow', approvalScope);
  expect(isGranted('run-2')).toBe(true);
  expect(repo.listApprovalGrants(orgId)).toHaveLength(1);
});

// Regression for two listChannels() bugs:
//   (A) Pagination drift — filtering self/dm in JS *after* paging meant
//       hasMore/nextCursor were computed against the unfiltered set, so once
//       hidden channels existed the cursor could point at a hidden row and
//       skip visible ones.
//   (B) DM leak — only `self` was being filtered, so `dm` channels surfaced
//       in BootstrapService and SettingsService payloads (callers without a
//       member identity could see private 2-member conversations).
test('channel membership is mirrored to its thread and read from the channel', () => {
  const db = openDatabase({ dbPath: ':memory:' });
  const repo = new Repository(db);
  const orgId = randomUUID();

  repo.saveOrganization(
    OrganizationSchema.parse({
      id: orgId,
      name: 'Membership Org',
      workspace: { root: '/tmp/membership-org', roleScopes: {} },
    }),
  );
  repo.saveChannel({
    id: 'general',
    organizationId: orgId,
    name: 'general',
    kind: 'general',
    topic: '',
    memberIds: [],
  });
  repo.ensureThread({
    id: 'general',
    organizationId: orgId,
    channelId: 'general',
    title: 'general',
    memberIds: [],
    createdAt: '2026-04-27T08:00:00.000Z',
  });

  repo.setChannelMembers(orgId, 'general', ['ava']);
  const mirroredThreadMembers = db
    .prepare('SELECT member_id FROM thread_members WHERE thread_id = ? ORDER BY member_id ASC')
    .all('general') as { member_id: string }[];
  expect(mirroredThreadMembers.map((row) => row.member_id)).toEqual(['ava']);

  db.prepare(
    'DELETE FROM channel_members WHERE organization_id = ? AND channel_id = ?',
  ).run(orgId, 'general');
  db.prepare(
    'INSERT INTO channel_members (organization_id, channel_id, member_id) VALUES (?, ?, ?)',
  ).run(orgId, 'general', 'phoebe');

  expect(repo.getChannel(orgId, 'general')?.memberIds).toEqual(['phoebe']);
});

test('a delegate thread and its channel keep separate member lists', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  const orgId = randomUUID();
  const createdAt = '2026-04-27T08:00:00.000Z';
  const thread = (id: string, memberIds: string[]) =>
    repo.ensureThread({ id, organizationId: orgId, channelId: 'general', title: id, memberIds, createdAt });

  repo.saveChannel({ id: 'general', organizationId: orgId, name: 'general', kind: 'general', topic: '', memberIds: [] });
  repo.setChannelMembers(orgId, 'general', ['ava', 'bo', 'owner']);
  thread('general', ['ava', 'bo', 'owner']);
  repo.saveChannelMcpAttachment({
    id: 'attachment-1',
    organizationId: orgId,
    channelId: 'general',
    mcpServerId: 'server-1',
    scope: 'worker',
    tier: 'dispatch',
    createdAt,
    updatedAt: createdAt,
  });

  thread('delegate:1', ['bo', 'temp-agent']);
  thread('wf-run-1', ['ava', 'bo']);

  expect(repo.getChannel(orgId, 'general')?.memberIds).toEqual(['ava', 'bo', 'owner']);
  expect(repo.listChannelMcpAttachmentsForMember(orgId, 'owner')).toHaveLength(1);

  // Leaving the channel also ends access to its threads.
  repo.setChannelMembers(orgId, 'general', ['bo', 'owner']);
  expect(repo.getThread(orgId, 'general')?.memberIds).toEqual(['bo', 'owner']);
  expect(repo.getThread(orgId, 'wf-run-1')?.memberIds).toEqual(['bo']);
  expect(repo.getThread(orgId, 'delegate:1')?.memberIds).toEqual(['bo', 'temp-agent']);
});

test('a channel saved without members takes the members of its own thread', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  const orgId = randomUUID();
  repo.saveChannel({ id: 'ideas', organizationId: orgId, name: 'ideas', kind: 'group', topic: '', memberIds: [] });
  repo.ensureThread({
    id: 'ideas',
    organizationId: orgId,
    channelId: 'ideas',
    title: 'ideas',
    memberIds: ['owner', 'ava'],
    createdAt: '2026-04-27T08:00:00.000Z',
  });

  expect(repo.getChannel(orgId, 'ideas')?.memberIds).toEqual(['ava', 'owner']);
});

test('workspaces that share channel and member ids keep their own connectors and members', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  const createdAt = '2026-04-27T08:00:00.000Z';
  const open = (organizationId: string, memberIds: string[]) => {
    repo.saveOrganization(
      OrganizationSchema.parse({ id: organizationId, name: organizationId, workspace: { root: '/tmp/org', roleScopes: {} } }),
    );
    repo.saveChannel({ id: 'general', organizationId, name: 'general', kind: 'general', topic: '', memberIds: [] });
    repo.setChannelMembers(organizationId, 'general', memberIds);
    repo.ensureThread({ id: 'general', organizationId, channelId: 'general', title: 'general', memberIds, createdAt });
  };
  open('org-1', ['owner', 'ava']);
  open('org-2', ['owner']);
  repo.saveChannelMcpAttachment({
    id: 'attachment-1',
    organizationId: 'org-2',
    channelId: 'general',
    mcpServerId: 'server-1',
    scope: 'worker',
    tier: 'dispatch',
    createdAt,
    updatedAt: createdAt,
  });

  expect(repo.listChannelMcpAttachmentsForMember('org-2', 'owner')).toHaveLength(1);
  expect(repo.listChannelMcpAttachmentsForMember('org-2', 'ava')).toEqual([]);

  repo.deleteOrganizationData('org-2');
  expect(repo.getThread('org-1', 'general')?.memberIds).toEqual(['ava', 'owner']);
});

test('message history is read in index order, without sorting the workspace', () => {
  const db = openDatabase({ dbPath: ':memory:' });
  const repo = new Repository(db);
  const prepare = vi.spyOn(db, 'prepare');
  repo.listMessages('org-1', 'general');
  repo.listChannelMessages('org-1', 'general');
  repo.countUncompactedMessageChars('org-1', 'general');
  const queries = prepare.mock.calls.map(([sql]) => sql);
  prepare.mockRestore();

  const plans = queries.map((sql) =>
    (db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as { detail: string }[]).map((step) => step.detail),
  );
  // The one sort left puts the finished page in reading order.
  const page = (search: string) => [
    expect.any(String),
    expect.stringContaining(search),
    expect.stringMatching(/^SCAN/),
    'USE TEMP B-TREE FOR ORDER BY',
  ];
  expect(plans).toEqual([
    page('(organization_id=? AND thread_id=?)'),
    page('(organization_id=? AND channel_id=?)'),
    expect.arrayContaining([expect.stringContaining('(organization_id=? AND thread_id=?)')]),
  ]);
  expect(plans.flat()).not.toContain('SCAN messages');
});

test('updating a message rewrites its search entry only when the text changes', () => {
  const db = openDatabase({ dbPath: ':memory:' });
  const repo = new Repository(db);
  const message = MessageSchema.parse({
    id: 'message-1',
    organizationId: 'org-1',
    threadId: 'general',
    channelId: 'general',
    senderId: 'owner',
    senderKind: 'human',
    kind: 'human',
    content: 'apple',
    createdAt: '2026-04-27T08:00:00.000Z',
  });
  const rowsWritten = (update: () => void) => {
    const total = () => (db.prepare('SELECT total_changes() AS n').get() as { n: number }).n;
    const before = total();
    update();
    return total() - before;
  };
  const search = (text: string) =>
    repo.searchChannelMessages('org-1', 'general', text).data.map((found) => found.id);
  repo.saveMessage(message);

  expect(rowsWritten(() => repo.updateMessage({ ...message, metadata: { goalMode: true } }))).toBe(1);
  expect(search('apple')).toEqual(['message-1']);

  repo.updateMessage({ ...message, content: 'banana' });
  expect(search('apple')).toEqual([]);
  expect(search('banana')).toEqual(['message-1']);
  expect(repo.lastMessageByThread('org-1', ['general', 'empty'])).toEqual(
    new Map([['general', { senderId: 'owner', content: 'banana' }]]),
  );
  const file = (id: string, filename: string) =>
    repo.saveAttachment({
      id, organizationId: 'org-1', filename, mimeType: 'text/plain', category: 'document',
      sizeBytes: 1, storagePath: id, uploadedBy: 'owner', createdAt: message.createdAt,
    });
  file('file-1', 'Budget 2026.txt');
  file('file-2', 'Budget unsent.txt');
  repo.linkAttachmentsToMessage('message-1', ['file-1']);
  const files = (threadIds: string[]) => repo.searchThreadFiles('org-1', threadIds, ['budget'], 5);
  expect(files(['general'])).toMatchObject([{ id: 'file-1', messageId: 'message-1', threadId: 'general' }]);
  expect(files(['other'])).toEqual([]);
  // A message sent again carries the same file, and the first one keeps it.
  repo.saveMessage({ ...message, id: 'message-2', content: 'banana again', createdAt: '2026-04-27T09:00:00.000Z' });
  repo.linkAttachmentsToMessage('message-2', ['file-1']);
  expect(files(['general'])).toMatchObject([{ id: 'file-1', messageId: 'message-2' }]);
  expect(repo.listMessageAttachments('message-1')).toHaveLength(1);
  repo.updateMessage({ ...message, id: 'message-2', content: 'cherry', createdAt: '2026-04-27T09:00:00.000Z' });
  // Terms without a letter or digit are not in the index.
  for (const text of ['banana &', '- banana', '🚀 banana']) expect(search(text)).toEqual(['message-1']);
});

// Regression: paginators used to cursor only on `created_at`, so two rows
// sharing the same millisecond timestamp could be split across the page
// boundary and the second one would be skipped forever (the cursor pointed
// past it). Composite cursor `${created_at}|${id}` fixes the boundary.
test('listChannelMessages preserves rows that share the same created_at across page boundaries', () => {
  const db = openDatabase({ dbPath: ':memory:' });
  const repo = new Repository(db);
  const orgId = randomUUID();

  repo.saveOrganization(
    OrganizationSchema.parse({
      id: orgId,
      name: 'Cursor Org',
      workspace: { root: '/tmp/cursor-org', roleScopes: {} },
    }),
  );
  repo.saveChannel({
    id: 'general',
    organizationId: orgId,
    name: 'general',
    kind: 'general',
    topic: '',
    memberIds: [],
  });
  repo.ensureThread({
    id: 'general',
    organizationId: orgId,
    channelId: 'general',
    title: 'general',
    memberIds: [],
    createdAt: '2026-04-27T08:00:00.000Z',
  });

  // Three messages, three distinct ids, one shared millisecond. Pre-fix,
  // paging with limit=2 returned msg-c+msg-b on page 1, then a cursor that
  // dropped msg-a entirely (cursor `2026-04-27T08:00:00.000Z` excluded ALL
  // rows with `created_at = '2026-04-27T08:00:00.000Z'`).
  for (const id of ['msg-a', 'msg-b', 'msg-c']) {
    repo.saveMessage(
      MessageSchema.parse({
        id,
        organizationId: orgId,
        threadId: 'general',
        channelId: 'general',
        senderId: 'user',
        senderKind: 'human',
        kind: 'human',
        content: id,
        mentions: [],
        createdAt: '2026-04-27T08:00:00.000Z',
      }),
    );
  }

  const page1 = repo.listChannelMessages(orgId, 'general', { limit: 2 });
  expect(page1.data).toHaveLength(2);
  expect(page1.hasMore).toBe(true);
  expect(page1.nextCursor).toBeDefined();

  const page2 = repo.listChannelMessages(orgId, 'general', {
    limit: 2,
    cursor: page1.nextCursor,
  });
  expect(page2.data).toHaveLength(1);
  expect(page2.hasMore).toBe(false);

  const allIds = [...page1.data.map((m) => m.id), ...page2.data.map((m) => m.id)].sort();
  expect(allIds).toEqual(['msg-a', 'msg-b', 'msg-c']);
});

// ---------------------------------------------------------------------
// Goal System Repository tests
// ---------------------------------------------------------------------


test('a failed run keeps its errorCode across a re-read and later saves', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  const organizationId = randomUUID();
  const runId = randomUUID();

  repo.saveRun({
    id: runId,
    organizationId,
    agentId: 'agent-1',
    status: 'running',
    step: 'thinking',
    summary: '',
    startedAt: new Date().toISOString(),
  });
  expect(repo.getRun(organizationId, runId)?.errorCode).toBeUndefined();

  const running = repo.getRun(organizationId, runId)!;
  repo.saveRun({
    ...running,
    status: 'failed',
    step: 'failed',
    summary: 'Anthropic rejected the API key.',
    errorCode: 'auth',
    endedAt: new Date().toISOString(),
  });

  const failed = repo.getRun(organizationId, runId);
  expect(failed).toMatchObject({ status: 'failed', errorCode: 'auth' });
  expect(repo.listRuns(organizationId).data[0]?.errorCode).toBe('auth');

  // Re-saving the fetched row (e.g. a terminatingTool backfill) keeps it.
  repo.saveRun({ ...failed!, terminatingTool: 'channel.close' });
  expect(repo.getRun(organizationId, runId)?.errorCode).toBe('auth');
});

test('revokeAuthSessionsForMember revokes only that member\'s active sessions', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  const organizationId = randomUUID();
  const otherOrganizationId = randomUUID();
  const createdAt = '2026-01-01T00:00:00.000Z';
  const expiresAt = '2099-01-01T00:00:00.000Z';
  const session = (id: string, orgId: string, memberId: string, revokedAt?: string) =>
    repo.saveAuthSession({
      session: { id, userId: `user-${memberId}`, organizationId: orgId, memberId, createdAt, expiresAt, revokedAt },
      sessionTokenHash: `hash-${id}`,
    });

  session('s1', organizationId, 'owner');
  session('s2', organizationId, 'owner');
  session('s3', organizationId, 'owner', '2026-02-01T00:00:00.000Z');
  session('s4', organizationId, 'someone-else');
  session('s5', otherOrganizationId, 'owner');

  const revokedAt = '2026-03-01T00:00:00.000Z';
  expect(repo.revokeAuthSessionsForMember(organizationId, 'owner', revokedAt)).toBe(2);

  const revokedAtOf = (id: string) => repo.getAuthSessionByTokenHash(`hash-${id}`)?.session.revokedAt;
  expect(revokedAtOf('s1')).toBe(revokedAt);
  expect(revokedAtOf('s2')).toBe(revokedAt);
  expect(revokedAtOf('s3')).toBe('2026-02-01T00:00:00.000Z');
  expect(revokedAtOf('s4')).toBeUndefined();
  expect(revokedAtOf('s5')).toBeUndefined();
});

test('listUncompactedMessages leaves out the messages a summary replaced', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  const orgId = randomUUID();
  const now = '2026-05-04T19:07:00.000Z';
  repo.saveOrganization(
    OrganizationSchema.parse({ id: orgId, name: 'Org', workspace: { root: '/tmp/uncompacted', roleScopes: {} } }),
  );
  repo.saveChannel({
    id: 'general',
    organizationId: orgId,
    name: 'general',
    kind: 'general',
    topic: '',
    memberIds: [],
    createdAt: now,
  });
  repo.ensureThread({
    id: 'general',
    organizationId: orgId,
    channelId: 'general',
    title: 'general',
    memberIds: [],
    createdAt: now,
  });
  const save = (id: string, second: number, compactedInto?: string) =>
    repo.saveMessage(
      MessageSchema.parse({
        id,
        organizationId: orgId,
        threadId: 'general',
        channelId: 'general',
        senderId: 'human-1',
        senderKind: 'human',
        kind: 'human',
        content: id,
        ...(compactedInto ? { metadata: { compactedInto } } : {}),
        createdAt: `2026-05-04T19:07:0${second}.000Z`,
      }),
    );
  save('old', 1, 'summary');
  save('recent', 2);
  save('summary', 3);

  const ids = (scope: { threadId: string } | { channelId: string }) =>
    repo.listUncompactedMessages(orgId, scope).map((message) => message.id);
  expect(ids({ threadId: 'general' })).toEqual(['recent', 'summary']);
  expect(ids({ channelId: 'general' })).toEqual(['recent', 'summary']);
  expect(ids({ threadId: 'other' })).toEqual([]);
});

test('countUncompactedMessageChars counts tool work as well as text', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  const orgId = randomUUID();
  const now = '2026-05-04T19:07:00.000Z';
  repo.saveOrganization(
    OrganizationSchema.parse({ id: orgId, name: 'Org', workspace: { root: '/tmp/tool-chars', roleScopes: {} } }),
  );
  repo.ensureThread({ id: 'dm', organizationId: orgId, title: 'dm', memberIds: [], createdAt: now });
  const save = (runId: string, compactedInto?: string) => {
    repo.saveMessage(
      MessageSchema.parse({
        id: `message-${runId}`,
        organizationId: orgId,
        threadId: 'dm',
        senderId: 'agent-1',
        senderKind: 'agent',
        kind: 'agent',
        content: 'done',
        toolCalls: [{ toolCallId: 'a', toolName: 'shell', args: {}, result: 'x'.repeat(1_000), isError: false }],
        metadata: { runId, ...(compactedInto ? { compactedInto } : {}) },
        createdAt: now,
      }),
    );
    repo.saveRunStep({
      id: `step-${runId}`,
      organizationId: orgId,
      runId,
      threadId: 'dm',
      agentId: 'agent-1',
      toolCallId: 'b',
      toolId: 'filesystem.read',
      action: 'read',
      resourceType: 'file',
      resourcePath: 'a.txt',
      input: {},
      output: 'y'.repeat(5_000),
      status: 'ok',
      createdAt: now,
    });
  };
  save('run-old', 'summary');
  expect(repo.countUncompactedMessageChars(orgId, 'dm')).toBe(0);

  save('run-new');
  const chars = repo.countUncompactedMessageChars(orgId, 'dm');
  expect(chars).toBeGreaterThan(6_000);
  expect(chars).toBeLessThan(7_000);
});

test('a dispatched wake that found the agent busy is queued again, but not once a run took it', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  const wake = {
    organizationId: 'org-1',
    threadId: 'thread-1',
    memberId: 'bob',
    messageId: 'message-1',
    messageCreatedAt: '2026-01-01T00:00:00.000Z',
    byMemberId: 'owner',
    reason: 'dm',
    wakeReason: 'dm' as const,
  };
  const { id } = repo.enqueueWakeIntent(wake);
  repo.markWakeIntentDispatched('org-1', id);
  expect(repo.listPendingWakeIntents('org-1')).toEqual([]);

  expect(repo.enqueueWakeIntent(wake)).toMatchObject({ id, status: 'pending' });

  repo.markWakeIntentDispatched('org-1', id);
  repo.saveRun({
    id: 'run-1',
    organizationId: 'org-1',
    agentId: 'bob',
    threadId: 'thread-1',
    status: 'completed',
    step: 'completed',
    summary: 'Done',
    startedAt: '2026-01-01T00:00:01.000Z',
    sourceMessageId: 'message-1',
  });
  expect(repo.enqueueWakeIntent(wake)).toMatchObject({ id, status: 'dispatched' });
});

test('countMessagesSince counts only messages a reader can see', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  repo.saveOrganization(
    OrganizationSchema.parse({ id: 'org', name: 'Org', workspace: { root: '/tmp/org', roleScopes: {} } }),
  );
  const save = (id: string, metadata?: Record<string, unknown>) =>
    repo.saveMessage(
      MessageSchema.parse({
        id,
        organizationId: 'org',
        threadId: 'channel-general',
        channelId: 'channel-general',
        senderId: 'agent',
        senderKind: 'agent',
        kind: 'agent',
        content: id,
        createdAt: '2026-05-03T10:00:00.000Z',
        ...(metadata ? { metadata } : {}),
      }),
    );
  save('plain');
  save('from-run', { runId: 'run-1' });
  save('trace', { runId: 'run-1', traceOnly: true });
  save('compacted', { compactedInto: 'summary-1' });

  expect(repo.countMessagesSince('org', 'channel-general', { excludeSenderId: 'owner' })).toBe(2);
});

test('listTokenUsage adds up tokens per member and UTC day', () => {
  const repo = new Repository(openDatabase({ dbPath: ':memory:' }));
  for (const id of ['org-a', 'org-b']) {
    repo.saveOrganization(
      OrganizationSchema.parse({ id, name: id, workspace: { root: `/tmp/${id}`, roleScopes: {} } }),
    );
  }
  const say = (organizationId: string, senderId: string, createdAt: string, tokens?: [number, number]) => {
    const threadId = `${organizationId}:general`;
    repo.ensureThread({ id: threadId, organizationId, title: 'general', memberIds: [], createdAt });
    repo.saveMessage(
      MessageSchema.parse({
        id: randomUUID(),
        organizationId,
        threadId,
        senderId,
        senderKind: 'agent',
        kind: 'agent',
        content: 'done',
        createdAt,
        ...(tokens ? { inputTokens: tokens[0], outputTokens: tokens[1] } : {}),
      }),
    );
  };
  say('org-a', 'ana', '2026-02-28T23:59:59.000Z', [900, 90]);
  say('org-a', 'ana', '2026-03-01T00:00:00.000Z', [100, 10]);
  say('org-a', 'ana', '2026-03-01T23:59:59.000Z', [200, 20]);
  say('org-a', 'ana', '2026-03-02T08:00:00.000Z', [5, 1]);
  say('org-a', 'ben', '2026-03-02T09:00:00.000Z', [7, 2]);
  say('org-a', 'ben', '2026-03-02T10:00:00.000Z');
  say('org-b', 'ana', '2026-03-02T10:00:00.000Z', [50, 5]);

  expect(repo.listTokenUsage('org-a', '2026-03-01T00:00:00.000Z')).toEqual([
    { memberId: 'ana', day: '2026-03-02', inputTokens: 5, outputTokens: 1 },
    { memberId: 'ben', day: '2026-03-02', inputTokens: 7, outputTokens: 2 },
    { memberId: 'ana', day: '2026-03-01', inputTokens: 300, outputTokens: 30 },
  ]);
});
