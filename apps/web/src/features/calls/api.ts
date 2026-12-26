import type { CallSettingsResponse, CallStartResponse } from "@ujima/api-schema";
import type { Call } from "@ujima/shared/browser";
import { clientApiUrl, clientFetchJson, clientFetchVoid } from "@/lib/client-api";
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

export const getCallSettings = (organizationId: string) =>
  clientFetchJson<CallSettingsResponse>(`/api/calls/settings?${query(organizationId)}`, undefined, "Unable to start the call.");

export const placeCall = ({ organizationId, agentId, channelId, tryModel }: CallTarget, offer: string) =>
  clientFetchJson<CallStartResponse>(
    "/api/calls",
    jsonRequest("POST", { organizationId, agentId, channelId, tryModel, offer }),
    "The call could not start.",
  );

export const getCall = (organizationId: string, callId: string) =>
  clientFetchJson<Call>(`/api/calls/${callId}?${query(organizationId)}`);

/** Also arrives when the page closes. */
export const endCall = (organizationId: string, callId: string) =>
  clientFetchVoid(`/api/calls/${callId}/end`, { ...jsonRequest("POST", { organizationId }), keepalive: true });

export const askOnCall = (organizationId: string, callId: string, agentId: string) =>
  clientFetchVoid(`/api/calls/${callId}/ask`, jsonRequest("POST", { organizationId, agentId }));

export const speechUrl = (organizationId: string, callId: string, speechId: string) =>
  clientApiUrl(`/api/calls/${callId}/speech/${speechId}?${query(organizationId)}`);

export const sampleUrl = (organizationId: string, agentId: string, voice: string) =>
  clientApiUrl(`/api/calls/sample?${query(organizationId, { agentId, voice })}`);

/** Saves the key of a provider that has a voice. */
export const connectVoiceProvider = (organizationId: string, provider: string, key: string) =>
  clientFetchVoid(
    "/api/settings/providers",
    jsonRequest("POST", { organizationId, providerKeys: { [provider]: key }, providerAuthModes: { [provider]: "apikey" } }),
    "Unable to save this key.",
  );
