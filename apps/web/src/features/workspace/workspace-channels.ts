import type { BootstrapResponse } from "@ujima/api-schema";
import type { SelectedConversation } from "./types";

export type WorkspaceChannel = BootstrapResponse["channels"][number];

export function isVisibleWorkspaceChannel(channel: Pick<WorkspaceChannel, "kind" | "archivedAt">): boolean {
  return channel.kind !== "self" && channel.kind !== "dm" && !channel.archivedAt;
}

export function visibleWorkspaceChannels(channels: WorkspaceChannel[]): WorkspaceChannel[] {
  return channels.filter(isVisibleWorkspaceChannel);
}

export function resolveDefaultConversation(
  channels: WorkspaceChannel[],
): SelectedConversation | undefined {
  const visible = visibleWorkspaceChannels(channels);
  const channel = visible.find((entry) => entry.name === "general") ?? visible[0];
  if (!channel) return undefined;
  return { type: "channel", id: channel.id, name: channel.name };
}

/**
 * True when the sidebar has nothing to pick: no visible channels and no
 * agents. The "no conversation" state then has to offer creation instead
 * of pointing at an empty sidebar.
 */
export function isWorkspaceEmpty(
  channels: Pick<WorkspaceChannel, "kind" | "archivedAt">[],
  members: Pick<BootstrapResponse["members"][number], "kind">[],
): boolean {
  return !channels.some(isVisibleWorkspaceChannel) && !members.some((member) => member.kind === "agent");
}
