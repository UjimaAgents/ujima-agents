import { CallSchema, IdSchema } from '@ujima/shared';
import { z } from 'zod';

const VoiceModelSchema = z.object({
  provider: z.string(),
  model: z.string(),
  name: z.string(),
  /** The name of the maker, for people. */
  maker: z.string(),
  centsPerMinute: z.number(),
});
export type VoiceModel = z.infer<typeof VoiceModelSchema>;

export const CallQuerySchema = z.object({ organizationId: IdSchema });
/** GET /api/calls/settings */
export const CallSettingsResponseSchema = z.object({
  /** The model that a call uses. Absent when no connected provider has a voice. */
  current: VoiceModelSchema.optional(),
  /** The models of the connected providers, the best choice first. */
  models: z.array(VoiceModelSchema),
  /** The providers with a voice, for a person who has none of them. */
  offers: z.array(VoiceModelSchema),
  voices: z.array(z.string()),
  /** The voice of each agent. */
  agents: z.array(z.object({ memberId: IdSchema, voice: z.string() })),
});
export type CallSettingsResponse = z.infer<typeof CallSettingsResponseSchema>;

export const CallStartRequestSchema = z.object({
  organizationId: IdSchema,
  /** A channel, or an agent for a direct call. */
  channelId: IdSchema.optional(),
  agentId: IdSchema.optional(),
  /** The WebRTC offer of the browser. */
  offer: z.string().min(1).max(100_000),
  /** Tries a model without saving it. Such a call leaves nothing in the chat. */
  tryModel: z.object({ provider: z.string().min(1), model: z.string().min(1) }).optional(),
});
export const CallStartResponseSchema = z.object({
  call: CallSchema,
  /** The WebRTC answer of the provider. */
  answer: z.string(),
});
export type CallStartResponse = z.infer<typeof CallStartResponseSchema>;

export const CallAskRequestSchema = z.object({ organizationId: IdSchema, agentId: IdSchema });
export const CallEndRequestSchema = z.object({ organizationId: IdSchema });
/** GET /api/calls/sample reads one sentence of an agent aloud, in `voice` or in its own voice. */
export const CallSampleQuerySchema = z.object({
  organizationId: IdSchema,
  agentId: IdSchema,
  voice: z.string().max(40).optional(),
});
