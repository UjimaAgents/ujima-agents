import type { Message } from '@ujima/shared';
import type { PublishMessageOptions } from './conversation.js';
import { hasTokenUsage, type NormalizedTokenUsage } from './token-usage.js';

export interface RunTurnPublishSnapshot {
  publishedAnyText: boolean;
  publishedArtifactFile: boolean;
  publishedContent: Set<string>;
  lastMessageId?: string;
}

export class RunTurnPublisher {
  private lastMessage: Message | undefined;
  private publishedAnyText = false;
  private publishedArtifactFile = false;
  private publishedContent = new Set<string>();

  constructor(
    private publish: (message: Message, options?: PublishMessageOptions) => Message,
    private persist?: (message: Message) => void,
  ) {}

  publishMessage(message: Message, options?: PublishMessageOptions): Message {
    const saved = this.publish(message, options);
    this.lastMessage = saved;
    if (saved.content.trim().length > 0) {
      this.publishedAnyText = true;
    }
    this.publishedContent.add(saved.content);
    return saved;
  }

  markArtifactFilePublished(): void {
    this.publishedArtifactFile = true;
  }

  /**
   * Silently stamp final token usage onto the last published
   * message. Persists via the optional repo callback; the live
   * counter rides on `run:tokens`, so we never re-broadcast.
   */
  backfillTokens(usage: NormalizedTokenUsage): void {
    if (!this.lastMessage || !hasTokenUsage(usage)) return;
    if ((this.lastMessage.inputTokens ?? 0) > 0 || (this.lastMessage.outputTokens ?? 0) > 0) return;
    const updated: Message = {
      ...this.lastMessage,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      editedAt: new Date().toISOString(),
    };
    this.lastMessage = updated;
    this.persist?.(updated);
  }

  snapshot(): RunTurnPublishSnapshot {
    return {
      publishedAnyText: this.publishedAnyText,
      publishedArtifactFile: this.publishedArtifactFile,
      publishedContent: this.publishedContent,
      lastMessageId: this.lastMessage?.id,
    };
  }
}
