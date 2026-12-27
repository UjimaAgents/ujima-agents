import { describe, expect, it } from 'vitest';
import {
  isAgentOnlyDmThread,
  resolveWakeReplyPolicy,
} from './wake-reply-policy.js';
import { filterDeprecatedToolIds } from '../tools/index.js';

const CHANNEL_THREAD = 'channel-general';
const DM_THREAD = 'dm:agent-1:agent-2';

describe('isAgentOnlyDmThread', () => {
  it('is true when both DM participants are agents', () => {
    expect(isAgentOnlyDmThread(DM_THREAD, () => true)).toBe(true);
  });

  it('is false when the peer is a human', () => {
    const agents = new Set(['agent-1']);
    expect(isAgentOnlyDmThread('dm:agent-1:human-9', (id) => agents.has(id))).toBe(false);
  });

  it('is false for a non-DM thread id', () => {
    expect(isAgentOnlyDmThread(CHANNEL_THREAD, () => true)).toBe(false);
  });
});

describe('resolveWakeReplyPolicy', () => {
  it('channel scaffold allows brief replies to greetings even under backpressure', () => {
    const policy = resolveWakeReplyPolicy({ threadId: CHANNEL_THREAD });
    expect(policy.scaffoldBlock).toContain('general greeting');
    expect(policy.scaffoldBlock).toContain('brief response');
  });

  it('human DM scaffold tells agents to do required work before the final reply or reaction', () => {
    const policy = resolveWakeReplyPolicy({ threadId: DM_THREAD, dmPeerIsAgent: false });
    expect(policy.scaffoldBlock).toContain('If you still need tools or verification');
    expect(policy.scaffoldBlock).toContain('Do not call channel.reply or message.react as your first tool');
  });

  it('agent↔agent DM uses message.react so the loop can end', () => {
    const policy = resolveWakeReplyPolicy({ threadId: DM_THREAD, dmPeerIsAgent: true });
    expect(policy.scaffoldBlock).toContain('message.react');
    expect(policy.scaffoldBlock).toContain('ANOTHER AGENT');
  });

  it('private task command thread uses DM semantics', () => {
    expect(resolveWakeReplyPolicy({ threadId: 'task:run-1:p' }).conversationKind).toBe('dm');
  });
});

describe('filterDeprecatedToolIds — message tool removed', () => {
  it('drops the legacy message tool even when a role lists it', () => {
    expect(filterDeprecatedToolIds(['channel.reply', 'message', 'view'])).toEqual([
      'channel.reply',
      'view',
    ]);
  });
});
