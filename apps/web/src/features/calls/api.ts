import type { CallSettingsResponse, CallStartResponse } from "@ujima/api-schema";
import type { Call } from "@ujima/shared/browser";
import { ClientApiError, clientApiUrl, clientFetchJson, clientFetchVoid, messageFromBody } from "@/lib/client-api";
import { jsonRequest } from "@/lib/json-request";

/** Whom to call: an agent, or everybody in a channel. */
export interface CallTarget {
  organizationId: string;
  threadId: string;
  name: string;
  agentId?: string;
  channelId?: string;
  /** Only to hear how this model talks. Nothing stays in the chat. */
  tryModel?: { provider: string; model: string };
}

const query = (organizationId: string, more?: Record<string, string>) => new URLSearchParams({ organizationId, ...more });

export const getCallSettings = (organizationId: string, forCall = false) =>
  clientFetchJson<CallSettingsResponse>(`/api/calls/settings?${query(organizationId, forCall ? { forCall: "1" } : undefined)}`, { signal: AbortSignal.timeout(12_000) }, "Unable to start the call.");

export const placeCall = ({ organizationId, agentId, channelId, tryModel }: CallTarget, offer?: string) =>
  clientFetchJson<CallStartResponse>(
    "/api/calls",
    jsonRequest("POST", { organizationId, agentId, channelId, tryModel, offer, language: /^[a-z]{2,3}/.exec(navigator.language)?.[0] }),
    "The call could not start.",
  );

export const getCall = (organizationId: string, callId: string) =>
  clientFetchJson<Call>(`/api/calls/${callId}?${query(organizationId)}`, { signal: AbortSignal.timeout(5_000) });

/** Also arrives when the page closes. */
export const endCall = (organizationId: string, callId: string) =>
  clientFetchVoid(`/api/calls/${callId}/end`, { ...jsonRequest("POST", { organizationId }), keepalive: true });

export const askOnCall = (organizationId: string, callId: string, agentId: string) =>
  clientFetchVoid(`/api/calls/${callId}/ask`, jsonRequest("POST", { organizationId, agentId }));

/** What the microphone heard since the last time. */
export const sendSound = (organizationId: string, callId: string, sound: string, signal: AbortSignal) =>
  clientFetchVoid(`/api/calls/${callId}/sound`, { ...jsonRequest("POST", { organizationId, sound }), signal });

/** The voice, as long as the call goes on. */
export async function listenOnCall(organizationId: string, callId: string, signal: AbortSignal): Promise<ReadableStream<Uint8Array>> {
  const response = await fetch(clientApiUrl(`/api/calls/${callId}/sound?${query(organizationId)}`), { signal });
  if (!response.ok || !response.body) throw new ClientApiError("The sound of the call stopped.", response.status, null);
  return response.body;
}

export const speechUrl = (organizationId: string, callId: string, speechId: string) =>
  clientApiUrl(`/api/calls/${callId}/speech/${speechId}?${query(organizationId)}`);

/** One sentence of an agent in this voice. */
export async function getSample(organizationId: string, agentId: string, voice: string): Promise<Blob> {
  const response = await fetch(clientApiUrl(`/api/calls/sample?${query(organizationId, { agentId, voice })}`));
  if (response.ok) return response.blob();
  const body: unknown = await response.json().catch(() => null);
  throw new ClientApiError(messageFromBody(body, "This voice could not be played. Try again."), response.status, body);
}

/** Every call uses this model from now on. */
export const saveVoice = (organizationId: string, policies: { voices?: Record<string, string>; voiceModel?: { provider: string; model: string } }) =>
  clientFetchVoid(
    `/api/orgs/${encodeURIComponent(organizationId)}/policies`,
    jsonRequest("PATCH", { organizationId, ...policies }),
    "Unable to change this.",
  );

/** Saves the key of a provider that has a voice. */
export const connectVoiceProvider = (organizationId: string, provider: string, key: string) =>
  clientFetchVoid(
    "/api/settings/providers",
    jsonRequest("POST", { organizationId, providerKeys: { [provider]: key }, providerAuthModes: { [provider]: "apikey" } }),
    "Unable to save this key.",
  );
