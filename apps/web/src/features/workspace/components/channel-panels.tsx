"use client";

import { useMemo, useState } from "react";
import { ChevronRight, File, FileArchive, FileAudio, FileImage, FileText, FileVideo } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import type { BootstrapResponse } from "@ujima/api-schema";
import type { ActivityEvent, RunState } from "@ujima/shared/browser";
import { MemberFace } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Count, Segmented, Tile } from "@/components/ui/parts";
import { collectConversationAttachments, isSidebarActivityEvent } from "../feed-selectors";
import { useFaceState } from "../hooks/use-face-state";
import { liveActivityTextForRuns } from "../live-activity-text";
import { selectActiveAgentChats, useWorkspaceStore } from "../workspace-store";
import { ActivityRow } from "./activity-row";
import type { ChatMessageData } from "./chat";
import { ListSkeleton } from "./list-skeleton";

type Members = BootstrapResponse["members"];

const ROW = "flex w-full items-center gap-3 rounded-field bg-fill px-4 py-3 text-left hover:bg-fill-strong";

function PanelHeading({ children }: { children: string }) {
  return <h3 className="text-small font-medium text-faint">{children}</h3>;
}

function PanelEmpty({ children }: { children: string }) {
  return <p className="py-6 text-center text-sub text-mute">{children}</p>;
}

/** The runs of this conversation and the chats other agents have right now. */
export function RunningNow({
  channels,
  members,
  threadId,
  runs,
  onOpenRun,
  onOpenChat,
}: {
  channels: BootstrapResponse["channels"];
  members: Members;
  threadId?: string;
  runs: RunState[];
  onOpenRun: () => void;
  onOpenChat: (threadId: string, name: string) => void;
}) {
  const { globalActiveRuns, pendingApprovals, activity } = useWorkspaceStore(
    useShallow((state) => ({
      globalActiveRuns: state.globalActiveRuns,
      pendingApprovals: state.pendingApprovals,
      activity: state.activity,
    })),
  );
  const faceState = useFaceState();
  const chats = useMemo(
    () => selectActiveAgentChats({ channels, members, globalActiveRuns, pendingApprovals, activity }, threadId),
    [activity, channels, threadId, globalActiveRuns, members, pendingApprovals],
  );
  if (runs.length === 0 && chats.length === 0) return null;

  return (
    <section className="flex flex-col gap-2">
      <PanelHeading>Running now</PanelHeading>
      {runs.map((run) => {
        const member = members.find((item) => item.id === run.agentId);
        return (
          <button key={run.id} type="button" onClick={onOpenRun} className={ROW}>
            {member ? <MemberFace member={member} members={members} state={faceState(member.id)} size={32} /> : null}
            <span className="min-w-0 flex-1">
              <span className="block font-bold">{member?.name ?? "Agent"}</span>
              <span className="block truncate text-small text-mute">{liveActivityTextForRuns([run], activity)}</span>
            </span>
            <ChevronRight className="size-4.5 shrink-0 text-mute" aria-hidden="true" />
          </button>
        );
      })}
      {chats.map((chat) => (
        <button key={chat.threadId} type="button" onClick={() => onOpenChat(chat.threadId, chat.name)} className={ROW}>
          <span className="min-w-0 flex-1">
            <span className="block truncate font-bold">
              {chat.name} {chat.agents.length > 1 ? "are" : "is"} chatting
            </span>
            {chat.activityText ? <span className="block truncate text-small text-mute">{chat.activityText}</span> : null}
          </span>
          {chat.pendingApprovals > 0 ? (
            <>
              <Count>{chat.pendingApprovals}</Count>
              <span className="sr-only">waiting for your approval</span>
            </>
          ) : null}
          <ChevronRight className="size-4.5 shrink-0 text-mute" aria-hidden="true" />
        </button>
      ))}
    </section>
  );
}

const ATTACHMENT_ICONS = { image: FileImage, document: FileText, audio: FileAudio, video: FileVideo, archive: FileArchive };

function formatSize(sizeBytes: number): string {
  if (sizeBytes < 1024) return `${sizeBytes} B`;
  if (sizeBytes < 1024 * 1024) return `${(sizeBytes / 1024).toFixed(1)} KB`;
  return `${(sizeBytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function FilesList({
  messages,
  loading,
  organizationId,
}: {
  messages: ChatMessageData[];
  loading: boolean;
  organizationId?: string;
}) {
  const files = useMemo(() => collectConversationAttachments(messages), [messages]);
  if (loading) return <ListSkeleton />;
  if (files.length === 0) return <PanelEmpty>No files yet.</PanelEmpty>;
  return (
    <ul className="flex flex-col gap-1">
      {files.map((file) => (
        <li key={file.id}>
          <a
            href={`/api/attachments/${encodeURIComponent(file.id)}?organizationId=${encodeURIComponent(organizationId ?? "")}`}
            target="_blank"
            rel="noreferrer"
            className="-mx-2 flex items-center gap-3 rounded-field px-2 py-2 hover:bg-fill"
          >
            <Tile icon={ATTACHMENT_ICONS[file.category as keyof typeof ATTACHMENT_ICONS] ?? File} />
            <span className="min-w-0 flex-1">
              <span className="block truncate font-bold">{file.filename}</span>
              <span className="block truncate text-small text-mute">
                {file.messageName}, {file.messageTime}, {formatSize(file.sizeBytes)}
              </span>
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

const PAGE_SIZE = 50;
const MAX_ROWS = 100;
const FILTERS = [
  { value: "all", label: "All" },
  { value: "runs", label: "Work" },
  { value: "tools", label: "Tools" },
  { value: "approvals", label: "Approvals" },
] as const;
type ActivityFilter = (typeof FILTERS)[number]["value"];
const MATCHERS: Record<ActivityFilter, (type: string) => boolean> = {
  all: () => true,
  runs: (type) => type.startsWith("run_") || type.startsWith("member_alert"),
  tools: (type) => type.startsWith("tool_") || type === "run_chunk",
  approvals: (type) => type.startsWith("approval_"),
};

function dayLabel(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "Unknown date";
  const now = new Date();
  const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const dayDiff = Math.round((startOfDay(now) - startOfDay(parsed)) / (24 * 60 * 60 * 1000));
  if (dayDiff <= 0) return "Today";
  if (dayDiff === 1) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: parsed.getFullYear() === now.getFullYear() ? undefined : "numeric",
  }).format(parsed);
}

export function ActivityList({
  activity,
  loading,
  members,
  approvals,
  onOpenTask,
}: {
  activity: ActivityEvent[];
  loading: boolean;
  members: Members;
  /** Waiting approvals that the conversation does not show. */
  approvals: React.ReactNode;
  onOpenTask: () => void;
}) {
  const [filter, setFilter] = useState<ActivityFilter>("all");
  const [limit, setLimit] = useState(PAGE_SIZE);
  const events = useMemo(
    () =>
      activity
        .filter((event) => isSidebarActivityEvent(event) && MATCHERS[filter](event.type))
        .slice(-MAX_ROWS)
        .reverse(),
    [activity, filter],
  );
  const days: { label: string; events: ActivityEvent[] }[] = [];
  for (const event of events.slice(0, limit)) {
    const label = dayLabel(event.timestamp);
    if (days.at(-1)?.label === label) days.at(-1)?.events.push(event);
    else days.push({ label, events: [event] });
  }

  return (
    <>
      <Segmented
        label="Filter activity"
        className="w-full shrink-0"
        options={FILTERS}
        value={filter}
        onChange={(value) => {
          setFilter(value);
          setLimit(PAGE_SIZE);
        }}
      />
      {filter === "all" || filter === "approvals" ? approvals : null}
      {loading ? (
        <ListSkeleton />
      ) : events.length === 0 ? (
        <PanelEmpty>No activity yet.</PanelEmpty>
      ) : (
        days.map((day) => (
          <section key={day.label} className="flex flex-col">
            <PanelHeading>{day.label}</PanelHeading>
            {day.events.map((event) => (
              <ActivityRow key={event.event_id} event={event} members={members} onOpenTask={onOpenTask} />
            ))}
          </section>
        ))
      )}
      {!loading && events.length > limit ? (
        <Button kind="soft" size="sm" className="self-center" onClick={() => setLimit((value) => value + PAGE_SIZE)}>
          Show more ({events.length - limit} earlier)
        </Button>
      ) : null}
    </>
  );
}
