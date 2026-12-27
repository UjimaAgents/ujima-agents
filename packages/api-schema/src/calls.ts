import { CallSchema, IdSchema } from '@ujima/shared';
import { z } from 'zod';

const VoiceModelSchema = z.object({
  provider: z.string(),
  model: z.string(),
  name: z.string(),
  /** The name of the maker, for people. */
  maker: z.string(),
  centsPerMinute: z.number().optional(),
  /** The provider counts tokens, so long calls cost more per minute. */
  priceRises: z.boolean().optional(),
  /** US dollars per million audio tokens, when nobody knows the price per minute. */
  audioTokens: z.object({ heard: z.number(), spoken: z.number() }).optional(),
  /** The sound of the call goes through the daemon. Otherwise the browser connects to the provider, over WebRTC. */
  relayed: z.boolean().optional(),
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
  /** The WebRTC offer of the browser. Absent when the sound goes through the daemon. */
  offer: z.string().min(1).max(100_000).optional(),
  /** The language of the browser, such as `en`. Without it, the model that writes the words can take one language for another. */
  language: z.string().regex(/^[a-z]{2,3}$/).optional(),
  /** Tries a model without saving it. Such a call leaves nothing in the chat. */
  tryModel: z.object({ provider: z.string().min(1), model: z.string().min(1) }).optional(),
});
export const CallStartResponseSchema = z.object({
  call: CallSchema,
  /** The WebRTC answer of the provider. Absent when the sound goes through the daemon. */
  answer: z.string().optional(),
});
export type CallStartResponse = z.infer<typeof CallStartResponseSchema>;

export const CallAskRequestSchema = z.object({ organizationId: IdSchema, agentId: IdSchema });
export const CallEndRequestSchema = z.object({ organizationId: IdSchema });
/** POST /api/calls/:callId/sound: what the microphone heard since the last time. PCM 16 bit, 24 kHz, mono, in base64. */
export const CallSoundRequestSchema = z.object({ organizationId: IdSchema, sound: z.string().min(1).max(400_000) });
/** GET /api/calls/sample reads one sentence of an agent aloud, in `voice` or in its own voice. */
export const CallSampleQuerySchema = z.object({
  organizationId: IdSchema,
  agentId: IdSchema,
  voice: z.string().max(40).optional(),
});
