import type { Message } from '@ujima/shared';
import { filterVisibleMessages } from './message-visibility.js';
import { isCompactionSummarySystemMessage } from '../services/conversation-summary.js';
import { sortByCreatedAt } from './message-sort.js';

/**
 * The latest summary, then every message that no summary has replaced.
 * Compaction keeps the last turns, and those are older than the summary row.
 */
export function selectPromptContextMessages(
  messages: Message[],
  recentCount?: number,
): Message[] {
  const visible = sortByCreatedAt(filterVisibleMessages(messages));
  const summary = visible.filter(isCompactionSummarySystemMessage).at(-1);
  const raw = visible.filter((message) => !isCompactionSummarySystemMessage(message));
  const recent = recentCount ? raw.slice(-recentCount) : raw;
  return summary ? [summary, ...recent] : recent;
}
