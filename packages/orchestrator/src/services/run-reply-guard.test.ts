import { describe, expect, it } from 'vitest';
import {
  findTerminatingTool,
  findTerminatingToolFromRunSteps,
  runUsedChannelPass,
  runUsedThreadPublishingTool,
} from './run-reply-guard.js';

describe('runUsedThreadPublishingTool', () => {
  it('returns false when toolResults include channel.dm', () => {
    expect(
      runUsedThreadPublishingTool({
        text: 'Done.',
        toolResults: [{ toolName: 'channel.dm', output: {} }],
        steps: [],
      }),
    ).toBe(false);
  });

  it('returns true when a step has channel.reply toolCalls', () => {
    expect(
      runUsedThreadPublishingTool({
        text: 'Ack',
        toolResults: [],
        steps: [{ toolCalls: [{ toolName: 'channel.reply' }] }],
      }),
    ).toBe(true);
  });

});

describe('findTerminatingTool', () => {
  it('returns null when no terminating tool fired', () => {
    expect(
      findTerminatingTool({
        text: '',
        toolResults: [],
        steps: [{ toolCalls: [{ toolName: 'filesystem' }] }],
      }),
    ).toBeNull();
  });

});

describe('findTerminatingToolFromRunSteps', () => {
  it('reads output status from persisted steps', () => {
    expect(
      findTerminatingToolFromRunSteps([
        { toolId: 'channel_ack', status: 'ok', output: { status: 'acked' } },
      ]),
    ).toBe('channel.ack');
  });

});

describe('failed terminating tools', () => {
  const failed = { status: 'completed', result: { ok: false, message_sent: false, error: 'Attachment not found' } };

  it('does not count a failed reply as the published answer', () => {
    expect(
      runUsedThreadPublishingTool({
        steps: [
          {
            toolCalls: [{ toolCallId: 'c1', toolName: 'channel_reply' }],
            toolResults: [{ toolCallId: 'c1', toolName: 'channel_reply', output: failed }],
          },
        ],
      }),
    ).toBe(false);
  });

  it('skips a saved run step whose reply was not sent', () => {
    expect(
      findTerminatingToolFromRunSteps([{ toolId: 'channel.reply', status: 'ok', output: failed.result }]),
    ).toBeNull();
  });
});

describe('runUsedChannelPass', () => {
  it('detects a pass call', () => {
    expect(
      runUsedChannelPass({
        text: '',
        toolResults: [],
        steps: [{ toolCalls: [{ toolName: 'channel.pass' }] }],
      }),
    ).toBe(true);
  });
});
