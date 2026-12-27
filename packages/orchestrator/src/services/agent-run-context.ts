import type { LanguageModel, ModelMessage, ToolSet } from 'ai';
import type { Message, RunStep, WakeReason } from '@ujima/shared';
import type { AgentTeamHandle } from '@ujima/framework';
import { AgentLoopLogger } from '../debug/agent-loop-logger.js';
import type { McpServerSummary } from './spirit-mcp-helpers.js';
import type { AgentTurnStore } from './repository-reader.js';
import type { WakeReplyPolicy } from '../utils/wake-reply-policy.js';
import { isAgentOnlyDmThread, resolveWakeReplyPolicy } from '../utils/wake-reply-policy.js';
import { AGENT_KIND } from '@ujima/shared';
import { isDelegateMessage } from './run-reply-guard.js';
import {
  buildDelegateTurnContextMessages,
  getDelegateKind,
} from '../utils/delegate-turn.js';
import {
  buildCacheableSystem,
  buildWakeContextMessages,
  loadCultureForSystemPrompt,
} from '../utils/system-prompt-builder.js';
import { buildThreadStateBlock } from '../utils/thread-state.js';
import { selectPromptContextMessages } from '../utils/prompt-context.js';
import { shortenToolOutput } from '../utils/run-transcript.js';
import { pictureMessages } from '../utils/pictures.js';
import { buildPromptMessages } from '../utils/prompt-assembly.js';
import { isMirrorFragileModel } from './mirror-guard.js';

export interface RunContextInput {
  organizationId: string;
  agentId: string;
  threadId: string;
  channelId?: string;
  runId: string;
  model: LanguageModel;
  team: AgentTeamHandle;
  repo: AgentTurnStore;
  baseSystemPrompt: string;
  sourceMessage: Message | null;
  wakeReason?: WakeReason | null;
  systemPromptSuffix?: string;
  toolDefs: ToolSet;
  mcpServers: McpServerSummary[];
  threadMessages: Message[];
}

export interface RunContext {
  hasPriorSteps: boolean;
  system: string;
  messages: ModelMessage[];
  debugLogger: AgentLoopLogger;
  contextMessages: ModelMessage[];
  wakeReplyPolicy: WakeReplyPolicy;
  isDelegateTurn: boolean;
}

export function visibleHistoryRunSteps(input: {
  repo: AgentTurnStore;
  organizationId: string;
  threadId: string;
  agentId: string;
  historyMessages: readonly Message[];
  currentRunId: string;
}): RunStep[] {
  const seen = new Set<string>();
  const runIds = new Set<string>();
  const shortened = new Set<string>();
  const steps: RunStep[] = [];
  for (const message of input.historyMessages) {
    const runId = message.metadata?.runId;
    // Another agent's steps would replay as this agent's own tool calls.
    if (!runId || runId === input.currentRunId || message.senderId !== input.agentId) continue;
    runIds.add(runId);
    if (message.metadata?.toolOutputShortened) shortened.add(runId);
    else shortened.delete(runId);
  }
  // Crashed runs can persist tool steps before publishing progress messages.
  // Recover recent interrupted same-thread runs so next wake keeps context.
  const recoverableRuns = input.repo
    .listThreadRuns(input.organizationId, input.threadId, undefined, 50)
    .data
    .filter((run) => run.agentId === input.agentId && run.id !== input.currentRunId && run.status !== 'completed')
    .slice(0, 3);
  for (const run of recoverableRuns) runIds.add(run.id);

  for (const step of input.repo.listHistoryRunSteps(input.organizationId, [...runIds])) {
    if (seen.has(step.toolCallId)) continue;
    seen.add(step.toolCallId);
    steps.push(shortened.has(step.runId) ? { ...step, output: shortenToolOutput(step.output) } : step);
  }
  return steps;
}

export async function buildRunContext(input: RunContextInput): Promise<RunContext> {
  const {
    organizationId, agentId, threadId, channelId, runId,
    model, team, repo, baseSystemPrompt,
    sourceMessage, wakeReason,
    systemPromptSuffix,
    toolDefs, threadMessages,
  } = input;

  const availableToolIds = Object.keys(toolDefs);
  const isDelegateTurn = isDelegateMessage(sourceMessage);

  const members = repo.listMembers(organizationId);
  const byId = new Map(members.map((member) => [member.id, member]));
  const wakeReplyPolicy = resolveWakeReplyPolicy({
    threadId,
    dmPeerIsAgent: !isDelegateTurn && isAgentOnlyDmThread(
      threadId,
      (memberId) => byId.get(memberId)?.kind === AGENT_KIND,
    ),
  });

  const culture = await loadCultureForSystemPrompt({
    workspaceRoot: team.workspace.root,
    organizationId,
    memberId: agentId,
    channelId,
  });
  if (culture.applied.length > 0) {
    repo.recordProceduresApplied?.({ organizationId, runId, applied: culture.applied });
  }

  const system = buildCacheableSystem({
    baseSystem: baseSystemPrompt,
    lawText: culture.lawText,
    proceduresText: culture.cultureText,
    baseScaffold: wakeReplyPolicy.scaffoldBlock,
    availableToolIds,
  });

  const history = sourceMessage ? threadMessages.filter((m) => m.id !== sourceMessage.id) : threadMessages;
  const promptHistoryMessages = selectPromptContextMessages(history);

  const contextMessages: ModelMessage[] = [
    ...(systemPromptSuffix ? [{ role: 'user' as const, content: systemPromptSuffix }] : []),
  ];

  const chan = channelId ? repo.getChannel(organizationId, channelId) : undefined;

  const threadStateBlock = buildThreadStateBlock({
    // A summary can already have replaced the source message of a run that waited.
    messages: sourceMessage ? [sourceMessage, ...history] : threadMessages,
    currentMember: { id: agentId, name: byId.get(agentId)?.name },
    sourceMessageId: sourceMessage?.id,
    threadId,
    members,
    wakeReason: wakeReason ?? null,
    channelName: chan?.name,
  });
  if (threadStateBlock) {
    contextMessages.push({ role: 'user', content: threadStateBlock });
  }

  const resolvedModelId = (model as { modelId?: unknown }).modelId;
  const modelIdString = typeof resolvedModelId === 'string' ? resolvedModelId : '';
  const isFragile = isMirrorFragileModel(modelIdString);
  const wakeCtxInput = { wakeReason: wakeReason ?? null, modelIdString, isMirrorFragile: isFragile };
  const wakeContextMessages = buildWakeContextMessages(wakeCtxInput);
  contextMessages.push(...wakeContextMessages);

  if (isDelegateTurn && sourceMessage) {
    contextMessages.push(...buildDelegateTurnContextMessages(getDelegateKind(sourceMessage)));
  }

  const currentSteps = repo.listRunSteps(organizationId, runId);
  const runSteps = [
    ...visibleHistoryRunSteps({
      repo,
      organizationId,
      threadId,
      agentId,
      historyMessages: promptHistoryMessages,
      currentRunId: runId,
    }),
    ...currentSteps,
  ];
  const messages = buildPromptMessages({
    historyMessages: promptHistoryMessages,
    currentMemberId: agentId,
    currentRunId: runId,
    speakerNames: new Map(members.map((member) => [member.id, member.name])),
    runSteps,
    picturesOf: (output) => pictureMessages(repo, organizationId, output),
    contextMessages,
    currentRequestMessage: sourceMessage,
    currentRequest: sourceMessage
      ? undefined
      : { role: 'user', content: 'Continue the task.' },
  });

  const debugLogger = new AgentLoopLogger();
  debugLogger.setContext({
    agentId,
    threadId,
    channelId,
    organizationId,
    model,
    systemPrompt: system,
    messages,
    tools: toolDefs,
  });

  return {
    hasPriorSteps: currentSteps.length > 0,
    system,
    messages,
    debugLogger,
    contextMessages,
    wakeReplyPolicy,
    isDelegateTurn,
  };
}
