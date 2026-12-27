import { Readable } from 'node:stream';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import {
  CallAskRequestSchema,
  CallEndRequestSchema,
  CallQuerySchema,
  CallSampleQuerySchema,
  CallSettingsResponseSchema,
  CallSoundRequestSchema,
  CallStartRequestSchema,
  CallStartResponseSchema,
} from '@ujima/api-schema';
import type { AuthService, CallService } from '@ujima/orchestrator';
import type { Repository } from '@ujima/runtime-core';
import { CallSchema, IdSchema } from '@ujima/shared';
import { z } from 'zod';
import { httpError } from './route-errors.js';
import { registerRoute, type RouteContext, type RouteSpec } from './route-registry.js';

const CallParamsSchema = z.object({ callId: IdSchema });
const SpeechParamsSchema = CallParamsSchema.extend({ speechId: IdSchema });

interface CallRouteDeps {
  repo: Repository;
  auth: AuthService;
  calls: CallService;
}

/** Calls belong to the person who started them, so every route looks the call up by its member. */
export function registerCallRoutes(api: FastifyInstance, { repo, auth, calls }: CallRouteDeps): void {
  const app = api.withTypeProvider<ZodTypeProvider>();
  const register = (spec: Omit<RouteSpec, 'auth' | 'error'>) =>
    registerRoute(
      app,
      {
        ...spec,
        auth: {
          kind: 'org-session',
          organizationId: (req: FastifyRequest) =>
            ((spec.method === 'get' ? req.query : req.body) as { organizationId: string }).organizationId,
        },
        error: { fallback: 400 },
      },
      { repo, auth },
    );
  const play = ({ reply }: RouteContext, sound: Response | undefined) => {
    if (!sound?.body) throw httpError(404, 'There is nothing to say.');
    return reply.type(sound.headers.get('content-type') ?? 'audio/mpeg').send(Readable.fromWeb(sound.body as never));
  };

  register({
    method: 'get',
    path: '/calls/settings',
    schema: {
      description: 'The voice model, the voices of the agents and the providers that have a voice',
      tags: ['Calls'],
      querystring: CallQuerySchema.extend({ forCall: z.literal('1').optional() }),
      response: { 200: CallSettingsResponseSchema },
    },
    handler: (req, { organizationId }) => calls.settings(organizationId, req.query.forCall === '1'),
  });

  register({
    method: 'get',
    path: '/calls/sample',
    schema: { description: 'Hear the voice of an agent', tags: ['Calls'], querystring: CallSampleQuerySchema },
    handler: async (req, ctx) => play(ctx, await calls.sample(ctx.organizationId, req.query.agentId, req.query.voice)),
  });

  register({
    method: 'post',
    path: '/calls',
    schema: {
      description: 'Call an agent or a channel. With OpenAI, takes a WebRTC offer and returns its answer',
      tags: ['Calls'],
      body: CallStartRequestSchema,
      response: { 200: CallStartResponseSchema },
    },
    handler: (req, { organizationId, memberId }) => calls.start({ ...req.body, organizationId, memberId }),
  });

  register({
    method: 'get',
    path: '/calls/:callId',
    schema: {
      description: 'Get a call that goes on',
      tags: ['Calls'],
      params: CallParamsSchema,
      querystring: CallQuerySchema,
      response: { 200: CallSchema },
    },
    handler: (req, { organizationId, memberId }) => {
      const call = calls.get(organizationId, memberId, req.params.callId);
      if (!call) throw httpError(404, 'This call is over.');
      return call;
    },
  });

  register({
    method: 'post',
    path: '/calls/:callId/end',
    schema: { description: 'End a call', tags: ['Calls'], params: CallParamsSchema, body: CallEndRequestSchema },
    successStatus: 204,
    handler: (req, { organizationId, memberId }) => calls.end(organizationId, memberId, req.params.callId),
  });

  register({
    method: 'post',
    path: '/calls/:callId/ask',
    schema: {
      description: 'Choose the agent that answers in a call with a channel',
      tags: ['Calls'],
      params: CallParamsSchema,
      body: CallAskRequestSchema,
    },
    successStatus: 204,
    handler: (req, { organizationId, memberId }) =>
      calls.ask(organizationId, memberId, req.params.callId, req.body.agentId),
  });

  register({
    method: 'post',
    path: '/calls/:callId/sound',
    schema: {
      description: 'Send what the microphone hears, when the sound of a call goes through the daemon',
      tags: ['Calls'],
      params: CallParamsSchema,
      body: CallSoundRequestSchema,
    },
    successStatus: 204,
    handler: (req, { organizationId, memberId }) =>
      calls.hearPerson(organizationId, memberId, req.params.callId, Buffer.from(req.body.sound, 'base64')),
  });

  register({
    method: 'get',
    path: '/calls/:callId/sound',
    schema: {
      description:
        'Hear the voice, when the sound of a call goes through the daemon. Parts of PCM (16 bit, 24 kHz, mono), each after its length in 4 bytes. An empty part means: stop what still plays',
      tags: ['Calls'],
      params: CallParamsSchema,
      querystring: CallQuerySchema,
    },
    handler: (req, { reply, organizationId, memberId }) => {
      const sound = calls.sound(organizationId, memberId, req.params.callId);
      if (!sound) throw httpError(404, 'This call is over.');
      return reply.type('audio/x-ujima-call').send(sound);
    },
  });

  register({
    method: 'get',
    path: '/calls/:callId/speech/:speechId',
    schema: {
      description: 'Hear what an agent says in a call with a channel',
      tags: ['Calls'],
      params: SpeechParamsSchema,
      querystring: CallQuerySchema,
    },
    handler: async (req, ctx) =>
      play(ctx, await calls.speech(ctx.organizationId, ctx.memberId, req.params.callId, req.params.speechId)),
  });
}
