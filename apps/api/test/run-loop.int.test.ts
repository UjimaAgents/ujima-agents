import { rm } from 'node:fs/promises';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { LanguageModel } from 'ai';
import { McpRegistryService } from '@ujima/orchestrator';
import { CONVERSATION_SUMMARY_MARKER, SocketEventNames, type Message, type RunChunkEvent, type RunState } from '@ujima/shared';
import { createSpiritTestFixture, type SpiritFixture, type SpiritFixtureOptions } from './helpers/spirit-test-fixture.js';
import { makeScriptedModel, textParts, toolCallParts, untilAborted } from './helpers/mock-language-models.js';

const AGENT = 'frontend-alice';
const SUMMARY = `${CONVERSATION_SUMMARY_MARKER}\nWe covered the old topics.`;

describe('direct run loop', () => {
  const tempDirs: string[] = [];

  afterEach(async () => {
    await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
  });

  async function setup(opts: SpiritFixtureOptions) {
    const fixture = await createSpiritTestFixture(opts);
    tempDirs.push(fixture.archiveRoot);
    return fixture;
  }

  function ask(fixture: SpiritFixture, body: string, metadata?: Message['metadata']): Message {
    return fixture.conversations.postToChannel({
      organizationId: fixture.organizationId,
      senderId: fixture.ownerId,
      channelId: fixture.repo.getChannel(fixture.organizationId, 'general')!.id,
      body,
      metadata,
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

  it('reads the database per step, not per streamed chunk', async () => {
    const readsFor = async (chunks: number) => {
      const { model } = makeScriptedModel([textParts(...Array.from({ length: chunks }, () => 'word '))]);
      const fixture = await setup({ staticModel: model });
      const source = ask(fixture, '@frontend-alice hello');
      const reads = [vi.spyOn(fixture.repo, 'getRun'), vi.spyOn(fixture.repo, 'getThread')];
      expect((await startRun(fixture, source)).status).toBe('completed');
      return reads.map((spy) => spy.mock.calls.length);
    };

    expect(await readsFor(200)).toEqual(await readsFor(1));
  });

  it('reports the token use once per step', async () => {
    const reported: number[] = [];
    const { model } = makeScriptedModel([toolCallParts('list', 'channel_list', {}), textParts('Two channels.')]);
    const fixture = await setup({
      staticModel: model,
      realtime: {
        emit: (event, payload) => {
          if (event === SocketEventNames.runTokens) reported.push((payload as { inputTokens: number }).inputTokens);
        },
      },
    });

    await startRun(fixture, ask(fixture, '@frontend-alice which channels exist?'));

    expect(reported).toEqual([10, 11]);
  });

  it.each([
    ['replies with a tool', 'channel_reply', { body: 'Two channels.' }],
    ['only reacts', 'message_react', { emoji: '👍' }],
  ])('keeps the token use of a run that %s', async (_case, toolName, args) => {
    let messageId = '';
    const { model } = makeScriptedModel([
      toolCallParts('list', 'channel_list', {}),
      () => toolCallParts('end', toolName, { ...args, message_id: messageId }),
    ]);
    const fixture = await setup({ staticModel: model, realToolPipeline: true });
    const source = ask(fixture, '@frontend-alice which channels exist?');
    messageId = source.id;

    expect((await startRun(fixture, source)).status).toBe('completed');

    const usage = fixture.repo.listTokenUsage(fixture.organizationId, '2000-01-01');
    expect(usage).toMatchObject([{ memberId: AGENT, inputTokens: 10, outputTokens: 10 }]);
  });

  it('streams nothing more once the run is stopped', async () => {
    const streamed: string[] = [];
    const { model } = makeScriptedModel([textParts('one ', 'two ', 'three ', 'four')]);
    const fixture = await setup({
      staticModel: model,
      realtime: {
        emit: (event, payload) => {
          if (event !== SocketEventNames.runChunk) return;
          const chunk = payload as { runId: string; delta: string };
          streamed.push(chunk.delta);
          if (streamed.length === 2) fixture.spirits.cancelRun(fixture.organizationId, chunk.runId);
        },
      },
    });
    const source = ask(fixture, '@frontend-alice count');

    const run = await startRun(fixture, source);

    expect(run.status).toBe('cancelled');
    expect(streamed).toEqual(['one ', 'two ']);
    expect(agentMessages(fixture, source.threadId).map((message) => message.content)).toEqual(['one two']);
  });

  it.each([
    ['the connection drops', new TypeError('terminated')],
    ['the provider reports an error', { type: 'error' as const, error: { type: 'overloaded_error', message: 'Overloaded' } }],
  ])('asks only the broken step again when %s in the middle of a stream', async (_name, breakage) => {
    const { model, prompts } = makeScriptedModel([
      toolCallParts('list', 'channel_list', {}),
      [...textParts('There are ').slice(0, 2), breakage],
      textParts('There are two channels.'),
    ]);
    let live = '';
    const fixture = await setup({
      staticModel: model,
      realToolPipeline: true,
      realtime: {
        emit: (event, payload) => {
          if (event !== SocketEventNames.runChunk) return;
          const chunk = payload as RunChunkEvent;
          live = chunk.restart ? '' : live + chunk.delta;
        },
      },
    });
    const source = ask(fixture, '@frontend-alice which channels exist?');

    const run = await startRun(fixture, source);

    expect(run.status).toBe('completed');
    expect(prompts).toHaveLength(3);
    expect(prompts[2]).toEqual(prompts[1]);
    expect(fixture.repo.listRunSteps(fixture.organizationId, run.id)).toHaveLength(1);
    expect(live).toBe('There are two channels.');
    expect(agentMessages(fixture, source.threadId).map(({ content }) => content).filter(Boolean)).toEqual([
      'There are two channels.',
    ]);
  });

  describe('when the prompt no longer fits the context window', () => {
    const tooLong = () => {
      throw Object.assign(new Error("This model's maximum context length is 128000 tokens."), {
        name: 'AI_APICallError',
      });
    };

    async function askAfterOldTopics(model: LanguageModel, summarize: () => Promise<string>) {
      const fixture = await setup({ staticModel: model, realToolPipeline: true, summarizeConversation: summarize });
      for (const topic of ['one', 'two', 'three', 'four']) ask(fixture, `Old topic ${topic}.`);
      const run = await startRun(fixture, ask(fixture, '@frontend-alice which channels exist?'));
      return { fixture, run };
    }

    it('summarizes the conversation and goes on without running a finished tool again', async () => {
      const { model, prompts } = makeScriptedModel([
        toolCallParts('list', 'channel_list', {}),
        tooLong,
        textParts('There are two channels.'),
      ]);
      const { fixture, run } = await askAfterOldTopics(model, async () => SUMMARY);

      expect(run).toMatchObject({ status: 'completed', summary: 'There are two channels.' });
      expect(fixture.repo.listRunSteps(fixture.organizationId, run.id)).toHaveLength(1);
      expect(JSON.stringify(prompts[1])).toContain('Old topic one.');
      const retried = JSON.stringify(prompts[2]);
      expect(retried).not.toContain('Old topic one.');
      expect(retried).toContain('We covered the old topics.');
      expect(retried.match(/"type":"tool-result"/g)).toHaveLength(1);
    });

    it('fails with a clear message when the summary is not enough', async () => {
      const { model, prompts } = makeScriptedModel([tooLong, tooLong]);
      const { run } = await askAfterOldTopics(model, async () => SUMMARY);

      expect(run).toMatchObject({ status: 'failed', summary: expect.stringContaining('Context window exceeded') });
      expect(prompts).toHaveLength(2);
    });

    it('fails with the same message when the summary cannot be written', async () => {
      const { model } = makeScriptedModel([tooLong]);
      const { run } = await askAfterOldTopics(model, () => Promise.reject(new Error('summarizer is down')));

      expect(run).toMatchObject({ status: 'failed', summary: expect.stringContaining('Context window exceeded') });
    });
  });

  describe('when the provider of the agent is down', () => {
    const overloaded = () => {
      throw Object.assign(new Error('Overloaded'), { statusCode: 529 });
    };

    async function askWithFallback(own: LanguageModel, fallbackModel?: LanguageModel) {
      const fixture = await setup({ staticModel: own, fallbackModel, realToolPipeline: true });
      const source = ask(fixture, '@frontend-alice which channels exist?');
      const run = await startRun(fixture, source);
      const { data } = fixture.repo.listMessages(fixture.organizationId, source.threadId, undefined, 100);
      return {
        fixture,
        run,
        saved: fixture.repo.getRun(fixture.organizationId, run.id),
        notices: data.filter((message) => message.kind === 'system').map(({ content }) => content),
      };
    }

    it('goes on with the fallback from the last finished step, and says so', async () => {
      const own = makeScriptedModel([toolCallParts('list', 'channel_list', {}), overloaded]);
      const fallback = makeScriptedModel([textParts('There are two channels.')]);
      const { fixture, run, saved, notices } = await askWithFallback(own.model, fallback.model);

      expect(run).toMatchObject({ status: 'completed', summary: 'There are two channels.' });
      expect(saved?.fallbackModel).toBe('backup/mock-backup-v1');
      expect(notices).toEqual([
        'OpenAI is down or limiting requests, so frontend-alice is using Anthropic (mock-backup-v1) for this reply.',
      ]);
      expect(own.prompts).toHaveLength(2);
      expect(fallback.prompts).toEqual([own.prompts[1]]);
      expect(fixture.repo.listRunSteps(fixture.organizationId, run.id)).toHaveLength(1);
      const usage = fixture.repo.listTokenUsage(fixture.organizationId, '2000-01-01');
      expect(usage).toMatchObject([{ memberId: AGENT, inputTokens: 11, outputTokens: 12 }]);
    });

    it('blames the fallback when that fails too', async () => {
      const fallback = makeScriptedModel([
        () => {
          throw Object.assign(new Error('invalid x-api-key'), { statusCode: 401 });
        },
      ]);
      const { run } = await askWithFallback(makeScriptedModel([overloaded]).model, fallback.model);

      expect(run).toMatchObject({ status: 'failed', errorCode: 'auth', summary: expect.stringMatching(/^Anthropic /) });
      expect(fallback.prompts).toHaveLength(1);
    });

    const dropped = new TypeError('terminated');
    const partialText = [...textParts('There are ').slice(0, 2), dropped];
    it.each([
      ['it already streamed text', [partialText, [dropped]]],
      ['it already called a tool', [[...toolCallParts('list', 'channel_list', {}).slice(0, 1), dropped]]],
      [
        'it rejects the key',
        [
          () => {
            throw Object.assign(new Error('invalid x-api-key'), { statusCode: 401 });
          },
        ],
      ],
      [
        'it rejects the request',
        [
          () => {
            throw Object.assign(new Error('invalid schema'), { statusCode: 400 });
          },
        ],
      ],
    ])('does not use the fallback when %s', async (_name, script) => {
      const own = makeScriptedModel(script);
      const fallback = makeScriptedModel([textParts('Never asked.')]);
      const { run, saved, notices } = await askWithFallback(own.model, fallback.model);

      expect(run.status).toBe('failed');
      expect(own.prompts).toHaveLength(script.length);
      expect(fallback.prompts).toHaveLength(0);
      expect(saved?.fallbackModel).toBeUndefined();
      expect(notices).toEqual([]);
    });

    it('fails as before without a fallback', async () => {
      const { run, notices } = await askWithFallback(makeScriptedModel([overloaded]).model);

      expect(run).toMatchObject({ status: 'failed', summary: 'Overloaded' });
      expect(notices).toEqual([]);
    });

    it('stops while the fallback is answering', async () => {
      const fallback = makeScriptedModel([
        (options) => {
          const [active] = fixture.repo.listRuns(fixture.organizationId, undefined, 1).data;
          setTimeout(() => fixture.spirits.cancelRun(fixture.organizationId, active!.id));
          return untilAborted(options);
        },
      ]);
      const fixture = await setup({
        staticModel: makeScriptedModel([overloaded]).model,
        fallbackModel: fallback.model,
      });
      const source = ask(fixture, '@frontend-alice hello');

      expect((await startRun(fixture, source)).status).toBe('cancelled');
      expect(fallback.prompts).toHaveLength(1);
      expect(agentMessages(fixture, source.threadId)).toEqual([]);
    });
  });

  it('says that it stopped when the step limit ends unfinished work', async () => {
    const { model, prompts } = makeScriptedModel(
      Array.from({ length: 8 }, (_, index) => toolCallParts(`list-${index}`, 'channel_list', {})),
    );
    const fixture = await setup({ staticModel: model });
    const source = ask(fixture, '@frontend-alice check every channel');

    const run = await startRun(fixture, source);

    expect(prompts).toHaveLength(8);
    expect(run).toMatchObject({
      status: 'failed',
      summary: 'Stopped at the limit of 8 steps before the work was finished.',
    });
    expect(agentMessages(fixture, source.threadId).map(({ content }) => content).filter(Boolean)).toEqual([
      'I stopped after 8 steps, before I finished. Ask me to continue and I will go on from here.',
    ]);
  });

  it('works past the step limit in the mode Persistent, and hands out work in the mode Ultra', async () => {
    const { model, prompts } = makeScriptedModel([
      ...Array.from({ length: 9 }, (_, index) => toolCallParts(`list-${index}`, 'channel_list', {})),
      textParts('All channels are checked.'),
      textParts('Done.'),
    ]);
    const fixture = await setup({ staticModel: model });

    const run = await startRun(fixture, ask(fixture, '@frontend-alice check every channel', { reasoningEffort: 'persistent' }));
    expect(run.status).toBe('completed');
    expect(prompts).toHaveLength(10);
    expect(JSON.stringify(prompts[0])).toContain('the mode Persistent');

    await startRun(fixture, ask(fixture, '@frontend-alice once more', { reasoningEffort: 'ultra' }));
    expect(JSON.stringify(prompts.at(-1))).toContain('the mode Ultra');
    expect(JSON.stringify(prompts.at(-1))).not.toContain('the mode Persistent');
  });

  it('treats only the text after the last tool as the answer when the provider runs the tools', async () => {
    const providerTool = { toolCallId: 'p1', toolName: 'channel_list', providerExecuted: true };
    const { model } = makeScriptedModel([
      [
        ...textParts('Looking for the channel.').slice(0, 3),
        { type: 'tool-call', ...providerTool, input: '{}' },
        { type: 'tool-result', ...providerTool, result: { channels: [] } },
        { type: 'text-start', id: '2' },
        { type: 'text-delta', id: '2', delta: 'There is no such channel.' },
        { type: 'text-end', id: '2' },
        ...textParts().slice(-1),
      ],
    ]);
    const fixture = await setup({ staticModel: model });
    const source = ask(fixture, '@frontend-alice find the channel');

    await startRun(fixture, source);

    expect(
      agentMessages(fixture, source.threadId).map(({ content, metadata }) => [content, metadata?.runProgress === true]),
    ).toEqual([
      ['Looking for the channel.', true],
      ['There is no such channel.', false],
    ]);
  });

  it('offers the tools of the attached connectors under unique names', async () => {
    let toolNames: string[] = [];
    const { model } = makeScriptedModel([
      ({ tools }) => {
        toolNames = (tools ?? []).map((tool) => tool.name);
        return textParts('done');
      },
    ]);
    const fixture = await setup({
      staticModel: model,
      mcpPool: {
        get: async () => ({
          listTools: async () => [{ name: 'search', description: 'Search' }],
          callTool: async () => ({ content: { ok: true } }),
        }),
      },
    });
    const connectors = new McpRegistryService(fixture.repo);
    // Both names become "git_hub".
    for (const name of ['Git Hub', 'Git@Hub']) {
      const { id } = connectors.create({
        organizationId: fixture.organizationId, createdBy: fixture.ownerId, name, transport: 'stdio', command: 'mcp',
      });
      connectors.attach({ organizationId: fixture.organizationId, memberId: AGENT, mcpServerId: id, scope: 'worker' });
    }

    await startRun(fixture, ask(fixture, '@frontend-alice search'));

    const connectorTools = toolNames.filter((name) => /^mcp__git_hub_.*__search$/.test(name));
    expect(new Set(connectorTools).size).toBe(2);
  });
});
