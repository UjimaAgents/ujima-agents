import type { LanguageModel } from 'ai';
import {
  ConversationService,
  type ConversationServiceOptions,
  GoalSystemService,
  SpiritService,
  type SpiritServiceOptions,
  ToolServiceImpl,
  type ApiRepository,
  type ApprovalRequester,
  type RealtimeService,
  type ToolService,
} from '@ujima/orchestrator';
import { createOnboardedFixture } from './create-onboarded-fixture.js';
import { noopRealtime } from './noop-realtime.js';
import { spiritsOnboardTeam } from './onboarded-team-presets.js';

export interface SpiritFixtureOptions {
  staticModel: LanguageModel;
  /** Adds a provider `backup` that the workspace falls back to, answered by this model. */
  fallbackModel?: LanguageModel;
  realToolPipeline?: boolean;
  mcpPool?: SpiritServiceOptions['mcpPool'];
  realtime?: RealtimeService;
  summarizeConversation?: ConversationServiceOptions['summarizeConversation'];
}

export interface SpiritFixture {
  archiveRoot: string;
  repo: ApiRepository;
  conversations: ConversationService;
  spirits: SpiritService;
  organizationId: string;
  ownerId: string;
}

export async function createSpiritTestFixture(opts: SpiritFixtureOptions): Promise<SpiritFixture> {
  const team = spiritsOnboardTeam(['frontend-alice']);
  const base = await createOnboardedFixture({
    organizationName: 'Phase 2 Org',
    providerKeys: { local: 'sk-test' },
    team: {
      ...team,
      ...(opts.fallbackModel
        ? {
            providers: { ...team.providers, backup: { kind: 'anthropic' } },
            fallbackProvider: { provider: 'backup', model: 'mock-backup-v1' },
          }
        : {}),
    },
  });

  const conversations = new ConversationService(base.repo, noopRealtime(), {
    summarizeConversation: opts.summarizeConversation,
  });

  let tools: ToolService;
  if (opts.realToolPipeline) {
    const approvalRequester: ApprovalRequester = {
      requestApproval: () => ({ id: 'fake-approval-id' }),
    };
    tools = new ToolServiceImpl(
      base.teamStore,
      base.repo,
      approvalRequester,
      conversations,
      new GoalSystemService(base.repo),
      noopRealtime(),
      {
        delegateAgentTurn: async () => ({ status: 'timed_out', agent: '', agent_id: '', thread_id: '', message_id: '' }),
        getDelegateStatus: async () => ({ status: 'timed_out', agent: '', agent_id: '', thread_id: '', message_id: '' }),
        waitForDelegates: async () => [],
        stopDelegate: async () => ({ stopped: false }),
        readDelegateThread: async () => [],
        sendToDelegate: async () => ({ sent: false, messageId: '' }),
        cancelRun: () => {
          throw new Error('not wired in this fixture');
        },
      },
    );
  } else {
    tools = {
      invoke: async () => ({ ok: true, output: { status: 'completed', result: 'noop' } }),
      allowRun: () => undefined,
    };
  }

  const spirits = new SpiritService(base.teamStore, base.repo, opts.realtime ?? noopRealtime(), tools, {
    modelResolver: ({ fallback }) => (fallback ? opts.fallbackModel! : opts.staticModel),
    maxIterationsPerRun: 8,
    ...(opts.mcpPool ? { mcpPool: opts.mcpPool } : {}),
    conversations,
  });

  return {
    archiveRoot: base.archiveRoot,
    repo: base.repo,
    conversations,
    spirits,
    organizationId: base.organizationId,
    ownerId: base.ownerId,
  };
}
