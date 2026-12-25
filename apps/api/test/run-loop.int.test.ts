import { rm } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import type { Message, RunState } from '@ujima/shared';
import { createSpiritTestFixture, type SpiritFixture, type SpiritFixtureOptions } from './helpers/spirit-test-fixture.js';
import { makeScriptedModel, textParts, toolCallParts } from './helpers/mock-language-models.js';

const AGENT = 'frontend-alice';

describe('direct run loop', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function setup(opts: SpiritFixtureOptions = {}) {
    const fixture = await createSpiritTestFixture(opts);
    tempDirs.push(fixture.archiveRoot);
    return fixture;
  }

  function ask(fixture: SpiritFixture, body: string): Message {
    return fixture.conversations.postToChannel({
      organizationId: fixture.organizationId,
      senderId: fixture.ownerId,
      channelId: fixture.repo.getChannel(fixture.organizationId, 'general')!.id,
      body,
    });
  }

  function startRun(fixture: SpiritFixture, source: Message): Promise<RunState> {
    return fixture.spirits.createRun({
      organizationId: fixture.organizationId,
      agentId: AGENT,
      threadId: source.threadId,
      sourceMessageId: source.id,
      byMemberId: fixture.ownerId,
      wakeReason: 'mention',
    });
  }

  function agentMessages(fixture: SpiritFixture, threadId: string): Message[] {
    return fixture.repo
      .listMessages(fixture.organizationId, threadId, undefined, 100)
      .data.filter((message) => message.senderId === AGENT);
  }

  it('lets the agent correct a reply that was not sent', async () => {
    let sourceId = '';
    const { model, prompts } = makeScriptedModel([
      () =>
        toolCallParts('reply-1', 'channel_reply', {
          message_id: sourceId,
          body: 'See the report.',
          attachments: [{ path: 'missing.pdf' }],
        }),
      () => toolCallParts('reply-2', 'channel_reply', { message_id: sourceId, body: 'The report is not ready.' }),
    ]);
    const fixture = await setup({ staticModel: model, realToolPipeline: true });
    const source = ask(fixture, '@frontend-alice send the report');
    sourceId = source.id;

    const run = await startRun(fixture, source);

    expect(prompts).toHaveLength(2);
    expect(run).toMatchObject({ status: 'completed', terminatingTool: 'channel.reply' });
    expect(agentMessages(fixture, source.threadId).map((message) => message.content)).toEqual([
      'The report is not ready.',
    ]);
  });
});
