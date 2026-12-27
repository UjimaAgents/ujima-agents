import { IdSchema, ReasoningEffortSchema } from '@ujima/shared';
import { z } from 'zod';

export const OrganizationQuerySchema = z.object({
  organizationId: IdSchema,
});
export type OrganizationQuery = z.infer<typeof OrganizationQuerySchema>;

const MessageCreateMetadataSchema = z.object({
  goalMode: z.boolean().optional(),
  scheduleMode: z.boolean().optional(),
  reasoningEffort: ReasoningEffortSchema.optional(),
}).optional();

const ThreadMessageCreateSchema = z.object({
  organizationId: IdSchema,
  threadId: IdSchema,
  channelId: IdSchema.optional(),
  senderId: IdSchema,
  content: z.string(),
  attachmentIds: z.array(IdSchema).default([]),
  parentMessageId: IdSchema.optional(),
  metadata: MessageCreateMetadataSchema,
  /**
   * Client-supplied dedupe key. The daemon stores it on the persisted
   * message and rejects retries that arrive with the same triple of
   * (org, thread, sender, clientMessageId). Optional for backwards
   * compatibility; new clients should always send it.
   */
  clientMessageId: IdSchema.optional(),
}).strict();

const DirectMessageCreateSchema = z.object({
  organizationId: IdSchema,
  recipientId: IdSchema,
  senderId: IdSchema,
  content: z.string(),
  attachmentIds: z.array(IdSchema).default([]),
  ignore: z.boolean().optional(),
  parentMessageId: IdSchema.optional(),
  metadata: MessageCreateMetadataSchema,
  clientMessageId: IdSchema.optional(),
}).strict();

export const MessageCreateSchema = z.union([ThreadMessageCreateSchema, DirectMessageCreateSchema]);
export type MessageCreate = z.infer<typeof MessageCreateSchema>;

export const MessageSearchQuerySchema = z.object({
  organizationId: IdSchema,
  query: z.string().trim().min(1).max(200),
});

export const MessageSearchResponseSchema = z.object({
  messages: z.array(
    z.object({
      id: IdSchema,
      threadId: IdSchema,
      senderId: IdSchema,
      createdAt: z.string(),
      /** Plain text around the first match. */
      snippet: z.string(),
    }),
  ),
  files: z.array(
    z.object({
      id: IdSchema,
      filename: z.string(),
      /** The last message that carries the file. */
      messageId: IdSchema,
      threadId: IdSchema,
      senderId: IdSchema,
      createdAt: z.string(),
    }),
  ),
});
export type MessageSearchHit = z.infer<typeof MessageSearchResponseSchema>['messages'][number];

export const SocketSubscribeSchema = z.object({
  organizationId: IdSchema,
  /** The member who watches. Private conversations go only to their members. */
  memberId: IdSchema,
  /** The open conversation, which also gets streamed text and tool events. */
  threadId: IdSchema.optional(),
});
export type SocketSubscribe = z.infer<typeof SocketSubscribeSchema>;
