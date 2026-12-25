import { hasAnyMessageMarker, type Message, type RunStep } from '@ujima/shared';
import type { PublishMessageOptions } from './conversation-types.js';
import { buildSystemMessage } from './message-factory.js';
import { filterVisibleMessages } from '../utils/message-visibility.js';
import {
  CONVERSATION_ARCHIVE_MARKER,
  CONVERSATION_COMPACTED_MARKER,
  CONVERSATION_COMPACTED_SOURCE_MARKERS,
  CONVERSATION_ROLLING_SUMMARY_MARKERS,
  CONVERSATION_SUMMARY_MARKER,
  SELF_NOTE_COMPACTED_MARKER,
  SELF_NOTE_SUMMARY_MARKER,
  buildSelfNoteSummary,
  isSelfSummaryNote,
} from './conversation-summary.js';
import { isCompactedSourceMessage } from '../utils/message-visibility.js';
import { collectCursorPages } from '../utils/cursor-pages.js';
import { completedRunSteps, extractToolCallIdsFromMessages, shortenToolOutput } from '../utils/run-transcript.js';

export const SELF_NOTE_COMPACTION_BATCH_SIZE = 100;
export const SELF_NOTE_RECENT_RAW_COUNT = 15;
export const SELF_NOTE_COMPACTION_TRIGGER = 500;
export const CONVERSATION_COMPACTION_BATCH_SIZE = 100;
/** Number of most recent user-triggered turns to preserve intact during compaction. */
export const CONVERSATION_TAIL_TURNS = 2;

export interface CompactionContext {
  repo: {
    getThread(organizationId: string, threadId: string): { channelId?: string } | null;
    getChannel(organizationId: string, channelId: string): { kind?: string } | null;
    listChannelMessages(
      organizationId: string,
      channelId: string,
      opts: { cursor?: string; limit?: number },
    ): { data: Message[]; hasMore: boolean; nextCursor?: string; searchRanks?: Record<string, number> };
    listMessages(
      organizationId: string,
      threadId: string,
      cursor?: string,
      limit?: number,
    ): { data: Message[]; hasMore: boolean; nextCursor?: string };
    saveMessage(message: Message): Message;
    updateMessage(message: Message): Message;
    listRunSteps?(organizationId: string, runId: string): RunStep[];
    countUncompactedMessageChars?(organizationId: string, threadId: string): number;
  };
  publishMessage(
    message: Message,
    mentions: never[],
    attachmentIds?: undefined,
    options?: PublishMessageOptions,
  ): Message;
  summarizeConversation(messages: Message[], mode: 'summary' | 'archive', runSteps: RunStep[], signal?: AbortSignal): Promise<string>;
  contextWindowTokens(organizationId: string, threadId: string): number;
}

export async function compactSelfNotesIfNeeded(
  ctx: CompactionContext,
  organizationId: string,
  memberId: string,
  channelId: string,
): Promise<void> {
  await Promise.resolve();
  const messages = listAllChannelMessages(ctx.repo, organizationId, channelId);
  if (messages.length <= SELF_NOTE_COMPACTION_TRIGGER) {
    return;
  }
  await compactThreadMessages(ctx, {
    organizationId,
    threadId: channelId,
    senderId: memberId,
    messages,
    summaryMarker: SELF_NOTE_SUMMARY_MARKER,
    compactedMarker: SELF_NOTE_COMPACTED_MARKER,
    batchSize: SELF_NOTE_COMPACTION_BATCH_SIZE,
    tailTurns: SELF_NOTE_RECENT_RAW_COUNT,
  });
}

export async function compactConversationIfNeeded(
  ctx: CompactionContext,
  organizationId: string,
  threadId: string,
  senderId: string,
): Promise<void> {
  const thread = ctx.repo.getThread(organizationId, threadId);
  const channel = thread?.channelId ? ctx.repo.getChannel(organizationId, thread.channelId) : null;
  if (channel?.kind === 'self') return;

  const needsCompaction = () =>
    conversationNeedsCompaction(ctx.repo, organizationId, threadId, ctx.contextWindowTokens(organizationId, threadId));
  if (!needsCompaction()) return;
  shortenOldToolOutput(ctx.repo, organizationId, threadId);
  if (!needsCompaction()) return;

  await compactConversationUntilDone(ctx, {
    organizationId,
    threadId,
    senderId,
    plan: CONVERSATION_SUMMARIZE_COMPACTION,
    maxPasses: 8,
  });
}

export function conversationNeedsCompaction(
  repo: CompactionContext['repo'],
  organizationId: string,
  threadId: string,
  contextWindowTokens = DEFAULT_CONTEXT_WINDOW_TOKENS,
): boolean {
  const estimatedChars = repo.countUncompactedMessageChars?.(organizationId, threadId);
  const threshold = Math.floor(contextWindowTokens * 0.7);
  if (estimatedChars !== undefined && Math.ceil(estimatedChars / 4) <= threshold) return false;
  const rawMessages = listAllThreadMessages(repo, organizationId, threadId)
    .filter((message) => !isCompactedSourceMessage(message));
  const usedTokens = estimatePromptReplayTokens(repo, organizationId, rawMessages);
  return usedTokens > threshold;
}

export function estimatePromptReplayTokens(
  repo: Pick<CompactionContext['repo'], 'listRunSteps'>,
  organizationId: string,
  messages: readonly Message[],
): number {
  // An agent replays only its own tool work, so the largest share counts.
  const toolTokens = new Map<string, number>();
  for (const { message, input, output } of replayedToolWork(repo, organizationId, messages)) {
    const tokens = estimateTokensForValue(input) + estimateTokensForValue(output);
    toolTokens.set(message.senderId, (toolTokens.get(message.senderId) ?? 0) + tokens);
  }
  const text = messages.reduce((total, message) => total + estimateTokensForValue(message.content), 0);
  return text + Math.max(0, ...toolTokens.values());
}

/** The tool calls on the messages, then the steps of their runs that no message carries. */
function replayedToolWork(
  repo: Pick<CompactionContext['repo'], 'listRunSteps'>,
  organizationId: string,
  messages: readonly Message[],
): { message: Message; input: unknown; output: unknown }[] {
  const knownToolCallIds = extractToolCallIdsFromMessages(messages);
  const lastMessageOfRun = new Map<string, Message>();
  for (const message of messages) {
    if (message.metadata?.runId && message.senderKind === 'agent') lastMessageOfRun.set(message.metadata.runId, message);
  }
  const work = messages.flatMap((message) =>
    message.toolCalls.map((call) => ({ message, input: call.args as unknown, output: call.result })),
  );
  for (const [runId, message] of lastMessageOfRun) {
    for (const step of completedRunSteps(repo.listRunSteps?.(organizationId, runId) ?? [])) {
      if (!knownToolCallIds.has(step.toolCallId)) work.push({ message, input: step.input, output: step.output });
    }
  }
  return work.map((item) =>
    item.message.metadata?.toolOutputShortened ? { ...item, output: shortenToolOutput(item.output) } : item,
  );
}

/** Newest tool output of each agent that stays whole when older output is shortened. */
const TOOL_OUTPUT_KEEP_TOKENS = 40_000;

/**
 * Marks old tool output, so that the prompt replays it in a short form. The
 * stored output stays whole, and the mark keeps the prompt the same between turns.
 */
function shortenOldToolOutput(repo: CompactionContext['repo'], organizationId: string, threadId: string): void {
  const messages = listAllThreadMessages(repo, organizationId, threadId);
  const outputTokens = new Map<Message, number>();
  for (const { message, output } of replayedToolWork(repo, organizationId, messages)) {
    outputTokens.set(message, (outputTokens.get(message) ?? 0) + estimateTokensForValue(output));
  }
  const kept = new Map<string, number>();
  for (const message of messages.reverse()) {
    const tokens = outputTokens.get(message);
    if (!tokens || message.metadata?.toolOutputShortened) continue;
    const total = (kept.get(message.senderId) ?? 0) + tokens;
    kept.set(message.senderId, total);
    if (total > TOOL_OUTPUT_KEEP_TOKENS) {
      repo.updateMessage({ ...message, metadata: { ...message.metadata, toolOutputShortened: true } });
    }
  }
}

function estimateTokensForValue(value: unknown): number {
  const text = typeof value === 'string' ? value : JSON.stringify(value) ?? '';
  return Math.ceil(text.length / 4);
}

const DEFAULT_CONTEXT_WINDOW_TOKENS = 128_000;
const MAX_CONVERSATION_ARCHIVE_PASSES = 512;

type ConversationCompactionMode = 'summary' | 'archive';

interface ConversationCompactionPlan {
  summaryMarker: string;
  compactedMarker: string;
  batchSize: number;
  mode: ConversationCompactionMode;
}

const CONVERSATION_SUMMARIZE_COMPACTION: ConversationCompactionPlan = {
  summaryMarker: CONVERSATION_SUMMARY_MARKER,
  compactedMarker: CONVERSATION_COMPACTED_MARKER,
  batchSize: CONVERSATION_COMPACTION_BATCH_SIZE,
  mode: 'summary',
};

const CONVERSATION_ARCHIVE_COMPACTION: ConversationCompactionPlan = {
  summaryMarker: CONVERSATION_ARCHIVE_MARKER,
  compactedMarker: CONVERSATION_ARCHIVE_MARKER,
  batchSize: CONVERSATION_COMPACTION_BATCH_SIZE,
  mode: 'archive',
};

function conversationCompactionPlan(mode: 'summarize' | 'clear'): ConversationCompactionPlan {
  return mode === 'summarize' ? CONVERSATION_SUMMARIZE_COMPACTION : CONVERSATION_ARCHIVE_COMPACTION;
}

async function compactConversationPass(
  ctx: CompactionContext,
  input: {
    organizationId: string;
    threadId: string;
    senderId: string;
    plan: ConversationCompactionPlan;
    pass?: number;
  },
): Promise<{ summaryMessage: Message | null; compactedMessageIds: string[] }> {
  const messages = listAllThreadMessages(ctx.repo, input.organizationId, input.threadId);
  return compactThreadMessages(ctx, {
    organizationId: input.organizationId,
    threadId: input.threadId,
    senderId: input.senderId,
    messages,
    pass: input.pass,
    ...input.plan,
  });
}

async function compactConversationUntilDone(
  ctx: CompactionContext,
  input: {
    organizationId: string;
    threadId: string;
    senderId: string;
    plan: ConversationCompactionPlan;
    maxPasses?: number;
  },
): Promise<{ summaryMessage: Message | null; compactedMessageIds: string[] }> {
  let summaryMessage: Message | null = null;
  const compactedMessageIds: string[] = [];
  const maxPasses = input.maxPasses ?? MAX_CONVERSATION_ARCHIVE_PASSES;
  for (let pass = 0; pass < maxPasses; pass += 1) {
    const result = await compactConversationPass(ctx, { ...input, pass });
    if (!result.summaryMessage || result.compactedMessageIds.length === 0) {
      break;
    }
    summaryMessage = result.summaryMessage;
    compactedMessageIds.push(...result.compactedMessageIds);
  }
  return { summaryMessage, compactedMessageIds };
}

export async function archiveConversation(
  ctx: CompactionContext,
  organizationId: string,
  threadId: string,
  memberId: string,
  mode: 'summarize' | 'clear',
): Promise<{ summaryMessage: Message | null; compactedMessageIds: string[] }> {
  const input = {
    organizationId,
    threadId,
    senderId: memberId,
    plan: conversationCompactionPlan(mode),
  };
  return mode === 'summarize'
    ? compactConversationUntilDone(ctx, { ...input, maxPasses: 8 })
    : compactConversationUntilDone(ctx, input);
}

export function shouldHideCompactedMessage(message: Message, channel: { kind?: string } | null): boolean {
  if (isCompactedSourceMessage(message)) return true;
  if (isSelfSummaryNote(message)) return true;
  if (channel?.kind === 'self' && message.content.startsWith(SELF_NOTE_COMPACTED_MARKER)) return true;
  return false;
}

export function uncompactedExclusionMarkers(plan: {
  summaryMarker: string;
  compactedMarker: string;
  mode: ConversationCompactionMode;
}): string[] {
  const markers = new Set<string>([
    plan.summaryMarker,
    plan.compactedMarker,
    ...CONVERSATION_COMPACTED_SOURCE_MARKERS,
  ]);
  if (plan.mode === 'summary') {
    for (const marker of CONVERSATION_ROLLING_SUMMARY_MARKERS) {
      markers.add(marker);
    }
  }
  return [...markers];
}

export function listActiveCompactionSummaries(
  messages: Message[],
  summaryMarker: string,
): Message[] {
  return messages.filter(
    (message) =>
      hasAnyMessageMarker(message.content, [summaryMarker]) &&
      !message.metadata?.compactedInto,
  );
}

export function listUncompactedConversationMessages(
  messages: Message[],
  plan: {
    summaryMarker: string;
    compactedMarker: string;
    mode: ConversationCompactionMode;
  },
): Message[] {
  const excluded = uncompactedExclusionMarkers(plan);
  return messages.filter(
    (message) =>
      !isCompactedSourceMessage(message) &&
      !hasAnyMessageMarker(message.content, excluded),
  );
}

/**
 * Find the message index of the start of the "tail" — the most recent
 * N user-triggered turns that should be preserved intact during compaction.
 * Returns the index (from the full `messages` array) where the tail begins,
 * or -1 when there are fewer turns than that and everything can be compacted.
 */
export function tailStartIndex(
  messages: Message[],
  exclusionMarkers: string[],
  tailTurns: number,
  selfMemberId?: string,
): number {
  if (tailTurns <= 0) return -1;
  let found = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg || hasAnyMessageMarker(msg.content, exclusionMarkers)) continue;
    // Preserve whole incoming turns by counting only messages not sent by the
    // current agent. Once we find the Nth incoming turn, we keep everything
    // from that point onward, including the assistant/tool work that followed.
    if (msg.kind !== 'system' && (!selfMemberId || msg.senderId !== selfMemberId)) {
      found++;
      if (found >= tailTurns) return i;
    }
  }
  return -1;
}

export function selectCompactionBatch(input: {
  messages: Message[];
  summaryMarker: string;
  compactedMarker: string;
  batchSize: number;
  mode: ConversationCompactionMode;
  tailTurns?: number;
  selfMemberId?: string;
}): { activeSummaries: Message[]; compactable: Message[] } {
  const activeSummaries = listActiveCompactionSummaries(input.messages, input.summaryMarker);
  const uncompacted = listUncompactedConversationMessages(input.messages, input);
  // Only preserve tail turns in summary mode (archive mode does a full clear).
  const effectiveTailTurns = input.mode === 'summary' ? (input.tailTurns ?? CONVERSATION_TAIL_TURNS) : 0;
  const excludeMarkers = uncompactedExclusionMarkers(input);
  const tailIdx = tailStartIndex(input.messages, excludeMarkers, effectiveTailTurns, input.selfMemberId);

  const tail = new Set(tailIdx < 0 ? [] : input.messages.slice(tailIdx));
  const compactable = uncompacted.filter((message) => !tail.has(message)).slice(0, input.batchSize);
  return { activeSummaries, compactable };
}

async function compactThreadMessages(
  ctx: CompactionContext,
  input: {
    organizationId: string;
    threadId: string;
    senderId: string;
    messages: Message[];
    summaryMarker: string;
    compactedMarker: string;
    batchSize: number;
    mode?: 'summary' | 'archive';
    pass?: number;
    tailTurns?: number;
  },
): Promise<{ summaryMessage: Message | null; compactedMessageIds: string[] }> {
  const { activeSummaries, compactable } = selectCompactionBatch({
    messages: input.messages,
    summaryMarker: input.summaryMarker,
    compactedMarker: input.compactedMarker,
    batchSize: input.batchSize,
    mode: input.mode ?? 'summary',
    tailTurns: input.tailTurns,
    // A person can trigger the compaction too, but a turn starts with a message the agent received.
    selfMemberId: input.messages.filter((message) => message.senderKind === 'agent').at(-1)?.senderId ?? input.senderId,
  });
  if (compactable.length === 0) {
    return { summaryMessage: null, compactedMessageIds: [] };
  }
  const summarySources = [...activeSummaries, ...compactable];
  console.warn('[conversation-compact] compacting batch', {
    mode: input.mode ?? 'summary',
    pass: input.pass ?? 0,
    threadId: input.threadId,
    activeSummaryCount: activeSummaries.length,
    compactableCount: compactable.length,
    sourceCount: summarySources.length,
  });

  const now = new Date().toISOString();
  const runSteps = summaryRunSteps(ctx.repo, input.organizationId, summarySources);
  const summaryMessage = buildSystemMessage({
    organizationId: input.organizationId,
    threadId: input.threadId,
    channelId: ctx.repo.getThread(input.organizationId, input.threadId)?.channelId ?? undefined,
    content: input.mode
      ? await ctx.summarizeConversation(summarySources, input.mode, runSteps)
      : buildSelfNoteSummary(summarySources),
    createdAt: now,
  });
  ctx.publishMessage(summaryMessage, [], undefined, {
    suppressDmAlerts: true,
    skipMentionResolution: true,
  });

  for (const source of summarySources) {
    ctx.repo.updateMessage({
      ...source,
      metadata: {
        ...source.metadata,
        compactedInto: summaryMessage.id,
      },
      editedAt: now,
    });
  }

  return {
    summaryMessage,
    compactedMessageIds: summarySources.map((message) => message.id),
  };
}

function summaryRunSteps(
  repo: Pick<CompactionContext['repo'], 'listRunSteps'>,
  organizationId: string,
  messages: readonly Message[],
): RunStep[] {
  const runIds = new Set(messages.flatMap((message) => message.metadata?.runId ? [message.metadata.runId] : []));
  return completedRunSteps([...runIds].flatMap((runId) => repo.listRunSteps?.(organizationId, runId) ?? []));
}

function listAllChannelMessages(
  repo: CompactionContext['repo'],
  organizationId: string,
  channelId: string,
): Message[] {
  return filterVisibleMessages(
    collectCursorPages((cursor) =>
      repo.listChannelMessages(organizationId, channelId, { cursor, limit: 200 }),
    ),
  ).sort((left, right) => {
    const byTime = left.createdAt.localeCompare(right.createdAt);
    return byTime !== 0 ? byTime : left.id.localeCompare(right.id);
  });
}

function listAllThreadMessages(
  repo: CompactionContext['repo'],
  organizationId: string,
  threadId: string,
): Message[] {
  return filterVisibleMessages(
    collectCursorPages((cursor) =>
      repo.listMessages(organizationId, threadId, cursor, 200),
    ),
  ).sort((left, right) => {
    const byTime = left.createdAt.localeCompare(right.createdAt);
    return byTime !== 0 ? byTime : left.id.localeCompare(right.id);
  });
}
