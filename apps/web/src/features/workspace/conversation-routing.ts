import type { BootstrapResponse } from "@ujima/api-schema";
import { parseDmThreadId } from "@ujima/shared/browser";
import type { SelectedConversation } from "./types";
import { isVisibleWorkspaceChannel } from "./workspace-channels";

/** The parts of the workspace a URL is resolved against. */
type WorkspaceDirectory = Pick<BootstrapResponse, "channels" | "members">;

type SearchParamsLike =
  | Record<string, string | string[] | undefined>
  | URLSearchParams
  | undefined;

function getParamValue(
  searchParams: SearchParamsLike,
  key: string,
): string | undefined {
  if (!searchParams) return undefined;
  if (typeof (searchParams as URLSearchParams).get === "function") {
    return (searchParams as URLSearchParams).get(key) ?? undefined;
  }
  const value = (searchParams as Record<string, string | string[] | undefined>)[key];
  return Array.isArray(value) ? value[0] : value;
}

function findAgent(
  bootstrap: WorkspaceDirectory,
  value: string,
): BootstrapResponse["members"][number] | undefined {
  return bootstrap.members.find(
    (member) => member.kind === "agent" && (member.id === value || member.name === value),
  );
}

function findChannel(
  bootstrap: WorkspaceDirectory,
  value: string,
): BootstrapResponse["channels"][number] | undefined {
  return bootstrap.channels.find(
    (channel) =>
      isVisibleWorkspaceChannel(channel) &&
      (channel.id === value || channel.name === value),
  );
}

// Channel-scoped delegation threads are created server-side as
// `delegate:<uuid>` (see createDelegateRun). They are not listed in
// bootstrap.channels, so the only way a deep-link / reload can reopen one
// is to recognize the prefix and pass the synthetic id straight through —
// the server authorizes the owner to read agent-only delegation threads.
const DELEGATION_THREAD_PREFIX = "delegate:";

function resolveDelegationThread(value: string): SelectedConversation | undefined {
  if (!value.startsWith(DELEGATION_THREAD_PREFIX)) return;
  return { type: "channel", id: value, name: "Delegation" };
}

function resolveAgentOnlyDm(
  bootstrap: WorkspaceDirectory,
  value: string,
): SelectedConversation | undefined {
  const dm = parseDmThreadId(value);
  if (!dm) return;
  const members = [dm.participantA, dm.participantB]
    .map((id) => bootstrap.members.find((member) => member.id === id))
    .filter((member): member is BootstrapResponse["members"][number] => member?.kind === "agent");
  if (members.length !== 2) return;
  return { type: "channel", id: value, name: members.map((member) => member.name).join(" & ") };
}

export function resolveSelectedConversationFromSearchParams(
  searchParams: SearchParamsLike,
  bootstrap?: WorkspaceDirectory,
): SelectedConversation | undefined {
  if (!bootstrap) return;

  const agentValue =
    getParamValue(searchParams, "agentId") ?? getParamValue(searchParams, "agent");
  if (agentValue) {
    const agent = findAgent(bootstrap, agentValue);
    if (agent) {
      return { type: "agent", id: agent.id, name: agent.name };
    }
  }

  const channelValue =
    getParamValue(searchParams, "channelId") ?? getParamValue(searchParams, "channel");
  if (channelValue) {
    const channel = findChannel(bootstrap, channelValue);
    if (channel) {
      return { type: "channel", id: channel.id, name: channel.name };
    }
    return (
      resolveDelegationThread(channelValue) ??
      resolveAgentOnlyDm(bootstrap, channelValue)
    );
  }
}

const LOCATION_PARAMS = ["view", "agent", "agentId", "channel", "channelId"];

/** Carry only workspace navigation through sign-in, never an arbitrary return URL. */
export function workspaceLocationSearch(search: SearchParamsLike): string {
  const params = new URLSearchParams();
  for (const key of LOCATION_PARAMS) {
    const value = getParamValue(search, key);
    if (value) params.set(key, value);
  }
  return params.size ? `?${params}` : "";
}

export function chatStorageKey(bootstrap: BootstrapResponse) {
  return `ujima.chat.${bootstrap.organization?.id}.${bootstrap.auth.member?.id}`;
}

/** Query string that opens `target`, keeping parameters that do not pick a view. */
export function workspaceSearch(
  currentSearch: string,
  target: SelectedConversation | "tasks" | "questions",
): string {
  const params = new URLSearchParams(currentSearch);
  for (const key of LOCATION_PARAMS) params.delete(key);
  if (typeof target === "string") params.set("view", target);
  else params.set(target.type === "channel" ? "channelId" : "agentId", target.id);
  return `?${params.toString()}`;
}
