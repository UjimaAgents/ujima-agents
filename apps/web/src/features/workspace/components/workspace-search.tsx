"use client";

import { useCallback, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { FileText, Hash, SquareKanban } from "lucide-react";
import { MessageSearchResponseSchema, type BootstrapResponse } from "@ujima/api-schema";
import type { GoalTask } from "@ujima/shared/browser";
import { AgentFace, MemberFace, agentIndex } from "@/components/ui/agent-face";
import { CommandPalette, type SearchResult } from "@/components/ui/command-palette";
import { Tile } from "@/components/ui/parts";
import { settingsHref, VIEWS } from "@/features/settings/shared/settings-pages";
import { clientFetchJson } from "@/lib/client-api";
import { threadConversation } from "../notification-events";
import type { SelectedConversation } from "../types";
import { fetchGoalBoard } from "./tasks/goal-task-board";

/** Finds a chat, a message, a file, a task or a setting, and opens it. */
export function WorkspaceSearch({
  channels,
  members,
  roles,
  organizationId,
  selfId,
  onOpenChat,
  onOpenTask,
  onClose,
}: {
  channels: BootstrapResponse["channels"];
  members: BootstrapResponse["members"];
  roles?: { name: string; title: string }[];
  organizationId?: string;
  selfId?: string;
  onOpenChat: (conversation: SelectedConversation, messageId?: string) => void;
  onOpenTask: (task: GoalTask) => void;
  onClose: () => void;
}) {
  const router = useRouter();
  const results = useMemo<SearchResult[]>(
    () => [
      ...channels.map((channel): SearchResult => ({
        id: `channel:${channel.id}`,
        type: "channel",
        label: `#${channel.name}`,
        subtitle: [channel.topic, `${channel.memberIds?.length ?? 0} members`].filter(Boolean).join(", "),
        leading: <Tile icon={Hash} />,
        onSelect: () => onOpenChat({ type: "channel", id: channel.id, name: channel.name }),
      })),
      ...members
        .filter((member) => member.kind === "agent")
        .map((member): SearchResult => ({
          id: `agent:${member.id}`,
          type: "agent",
          label: member.name,
          subtitle: roles?.find((role) => role.name === member.roleName)?.title ?? member.roleName,
          leading: <AgentFace name={member.name} index={agentIndex(members, member.id)} />,
          onSelect: () => onOpenChat({ type: "agent", id: member.id, name: member.name }),
        })),
      ...VIEWS.map((view): SearchResult => ({
        id: `setting:${view.id}`,
        type: "setting",
        label: view.label,
        subtitle: `${view.page.label} settings${view.description ? `: ${view.description}` : ""}`,
        leading: <Tile icon={view.page.icon} />,
        onSelect: () => router.push(settingsHref(view.id)),
      })),
    ],
    [channels, members, onOpenChat, roles, router],
  );

  // Loaded once for each time the search opens. Without it, search still finds the rest.
  const [loadTasks] = useState(() => {
    let tasks: Promise<GoalTask[]> | undefined;
    return () => (tasks ??= fetchGoalBoard().then((board) => board.tasks, () => []));
  });

  const search = useCallback(
    async (query: string, signal: AbortSignal) => {
      if (!organizationId || !selfId) return [];
      const params = new URLSearchParams({ organizationId, query });
      const [found, tasks] = await Promise.all([
        clientFetchJson<unknown>(`/api/messages/search?${params}`, { signal }, "Unable to search messages."),
        loadTasks(),
      ]);
      const { messages, files } = MessageSearchResponseSchema.parse(found);
      /** Who sent it, where and when, and the way there. */
      const place = (hit: { threadId: string; senderId: string; createdAt: string }, messageId: string) => {
        const conversation = threadConversation(hit.threadId, selfId, { channels, members });
        if (!conversation) return undefined;
        const sender = members.find((member) => member.id === hit.senderId);
        return {
          sender,
          subtitle: `${sender?.name ?? hit.senderId} in ${conversation.type === "channel" ? "#" : ""}${conversation.name}, ${new Date(hit.createdAt).toLocaleDateString()}`,
          onSelect: () => onOpenChat(conversation, messageId),
        };
      };
      const words = query.toLowerCase().split(/\s+/);
      return [
        ...tasks
          .filter((task) => words.every((word) => task.title.toLowerCase().includes(word)))
          .slice(0, 8)
          .map((task): SearchResult => ({
            id: `task:${task.id}`,
            type: "task",
            label: task.title,
            subtitle: members.find((member) => member.id === task.assigneeId)?.name,
            leading: <Tile icon={SquareKanban} />,
            onSelect: () => onOpenTask(task),
          })),
        ...files.flatMap((file): SearchResult[] => {
          const at = place(file, file.messageId);
          return at
            ? [{ id: `file:${file.id}`, type: "file", label: file.filename, subtitle: at.subtitle, leading: <Tile icon={FileText} />, onSelect: at.onSelect }]
            : [];
        }),
        ...messages.flatMap((message): SearchResult[] => {
          const at = place(message, message.id);
          return at
            ? [{
                id: `message:${message.id}`,
                type: "message",
                label: message.snippet,
                subtitle: at.subtitle,
                leading: at.sender ? <MemberFace member={at.sender} members={members} size={40} /> : undefined,
                onSelect: at.onSelect,
              }]
            : [];
        }),
      ];
    },
    [channels, loadTasks, members, onOpenChat, onOpenTask, organizationId, selfId],
  );

  return <CommandPalette results={results} search={search} onClose={onClose} />;
}
