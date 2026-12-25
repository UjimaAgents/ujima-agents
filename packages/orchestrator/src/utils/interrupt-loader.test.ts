import { encodeCursor } from '@ujima/shared';
import { describe, expect, it, vi } from 'vitest';
import { loadChannelInterruptModelMessages } from './interrupt-loader.js';

describe('interrupt-loader', () => {
  it('uses the encoded cursor for channel loads', () => {
    const listChannelMessages = vi.fn(() => ({ data: [] }));
    loadChannelInterruptModelMessages({
      repo: { listChannelMessages } as never,
      organizationId: 'org-1',
      channelId: 'channel-1',
      agentId: 'agent-1',
      cursor: { createdAt: '2026-01-01T00:00:00.000Z', id: 'msg-1' },
      runId: 'run-1',
      limit: 20,
    });

    expect(listChannelMessages).toHaveBeenCalledWith('org-1', 'channel-1', {
      cursor: encodeCursor('2026-01-01T00:00:00.000Z', 'msg-1'),
      limit: 20,
    });
  });

  it('names the person who wrote during the run', () => {
    const messages = loadChannelInterruptModelMessages({
      repo: {
        listMembers: () => [{ id: 'owner', name: 'Oluwaseyi' }],
        listChannelMessages: () => ({
          data: [
            {
              id: 'msg-2',
              senderId: 'owner',
              senderKind: 'human',
              kind: 'human',
              content: 'Stop, use the other branch.',
              toolCalls: [],
              attachments: [],
              createdAt: '2026-01-01T00:00:01.000Z',
            },
          ],
        }),
      } as never,
      organizationId: 'org-1',
      channelId: 'channel-1',
      agentId: 'agent-1',
      cursor: { createdAt: '2026-01-01T00:00:00.000Z', id: 'msg-1' },
    });

    expect(messages).toEqual([{ role: 'user', content: 'From Oluwaseyi (human):\nStop, use the other branch.' }]);
  });
});
