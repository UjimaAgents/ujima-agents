import { memo, useState, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowRight,
  ChevronDown,
  ChevronUp,
  Clock,
  ExternalLink,
  Flag,
  SquareKanban,
  Users,
  Zap,
  type LucideIcon,
} from "lucide-react";
import type { BootstrapResponse } from "@ujima/api-schema";
import {
  formatGoalStatusLabel,
  goalTaskColumnLabel,
  type GoalTaskStatus,
  type MessageCard,
} from "@ujima/shared/browser";
import { MemberFace } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Chip, Tile } from "@/components/ui/parts";

type GoalBoardCreatedCard = Extract<MessageCard, { kind: "goal.board.created" }>;
type GoalTaskUpdatedCard = Extract<MessageCard, { kind: "goal.task.updated" }>;
type TaskJoinCard = Extract<MessageCard, { kind: "task.join" }>;
type TaskOriginLinkCard = Extract<MessageCard, { kind: "task.origin-link" }>;
type TaskSummaryCard = Extract<MessageCard, { kind: "task.summary" }>;
type ScheduleCard = Extract<MessageCard, { kind: "schedule" }>;

type WorkspaceMember = BootstrapResponse["members"][number];

export interface GoalTaskCardActions {
  members: WorkspaceMember[];
  onOpenTasksTab?: () => void;
  onNavigateChannel?: (channelId: string) => void;
}

/** "To Do" becomes "To do". */
function sentence(label: string): string {
  return label.charAt(0) + label.slice(1).toLowerCase();
}

const statusLabel = (status: GoalTaskStatus) => sentence(goalTaskColumnLabel(status));

function memberName(members: WorkspaceMember[], memberId: string): string {
  return members.find((member) => member.id === memberId)?.name ?? memberId;
}

const STATUS_TONES = {
  pending: "neutral",
  in_progress: "you",
  completed: "good",
  blocked: "bad",
  blocked_by_failure: "bad",
  failed: "bad",
  cancelled: "neutral",
} as const;

/** One card about a piece of work: what it is, its status once, and one button. */
function WorkCard({
  icon,
  title,
  note,
  chip,
  action,
  children,
}: {
  icon: LucideIcon;
  title: ReactNode;
  note?: ReactNode;
  chip?: ReactNode;
  action?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="flex animate-in flex-col gap-2 rounded-group border border-line bg-card p-3 text-ink">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Tile icon={icon} />
        <div className="min-w-0 flex-[1_1_160px]">
          <p className="flex flex-wrap items-center gap-x-2 gap-y-1 font-bold break-words">
            <span className="chat-text min-w-0">{title}</span>
            {chip}
          </p>
          {note ? <p className="text-small break-words text-mute">{note}</p> : null}
        </div>
        {action}
      </div>
      {children}
    </div>
  );
}

function CardButton({ icon: Icon, label, onClick }: { icon: LucideIcon; label: string; onClick?: () => void }) {
  if (!onClick) return null;
  return (
    <Button kind="soft" size="sm" onClick={onClick}>
      <Icon aria-hidden="true" />
      {label}
    </Button>
  );
}

function ViewBoardButton({ onOpenTasksTab }: { onOpenTasksTab?: () => void }) {
  return <CardButton icon={SquareKanban} label="View board" onClick={onOpenTasksTab} />;
}

function Face({ members, id }: { members: WorkspaceMember[]; id: string }) {
  const member = members.find((entry) => entry.id === id);
  return member ? <MemberFace member={member} members={members} size={22} /> : null;
}

function formatScheduleTime(value?: string): string | null {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(undefined, {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(date);
}

function scheduleActionLabel(card: ScheduleCard): string {
  if (card.action === "created") return "Schedule created";
  if (card.action === "cancelled") return card.removed === false ? "Schedule not found" : "Schedule cancelled";
  return "Schedules listed";
}

const GoalBoardCreatedCardView = memo(function GoalBoardCreatedCardView({
  card,
  members,
  onOpenTasksTab,
}: { card: GoalBoardCreatedCard } & GoalTaskCardActions) {
  const visibleTasks = card.tasks.slice(0, 5);
  const overflow = card.tasks.length - visibleTasks.length;

  return (
    <WorkCard
      icon={Flag}
      title={card.goalTitle}
      note="Goal board created"
      chip={<Chip>{sentence(formatGoalStatusLabel(card.goalStatus))}</Chip>}
      action={<ViewBoardButton onOpenTasksTab={onOpenTasksTab} />}
    >
      <ul className="space-y-1.5 text-small">
        {visibleTasks.map((task) => (
          <li key={task.id} className="flex items-center gap-2">
            <Face members={members} id={task.assigneeId} />
            <span className="min-w-0 flex-1 truncate">{task.title}</span>
            <span className="shrink-0 text-label text-faint">{statusLabel(task.status)}</span>
          </li>
        ))}
      </ul>
      {overflow > 0 ? <p className="text-label text-faint">{overflow} more</p> : null}
    </WorkCard>
  );
});

const GoalTaskUpdatedCardView = memo(function GoalTaskUpdatedCardView({
  card,
  members,
  onOpenTasksTab,
}: { card: GoalTaskUpdatedCard } & GoalTaskCardActions) {
  const [handoverOpen, setHandoverOpen] = useState(false);
  const actorName =
    card.actorMemberId && card.actorMemberId !== card.assigneeId
      ? memberName(members, card.actorMemberId)
      : null;
  const note = [
    memberName(members, card.assigneeId),
    card.previousStatus !== card.status ? `was ${statusLabel(card.previousStatus)}` : "",
    actorName ? `changed by ${actorName}` : "",
  ];

  return (
    <WorkCard
      icon={ArrowRight}
      title={card.taskTitle}
      note={note.filter(Boolean).join(", ")}
      chip={<Chip tone={STATUS_TONES[card.status]}>{statusLabel(card.status)}</Chip>}
      action={<ViewBoardButton onOpenTasksTab={onOpenTasksTab} />}
    >
      {card.handoverSummary ? (
        <div className="text-small text-mute">
          <button
            type="button"
            aria-expanded={handoverOpen}
            onClick={() => setHandoverOpen((open) => !open)}
            className="inline-flex items-center gap-1 rounded-full font-semibold hover:text-ink [&_svg]:size-4"
          >
            Handover note
            {handoverOpen ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          </button>
          {handoverOpen ? <p className="mt-1 border-l-2 border-line pl-3">{card.handoverSummary}</p> : null}
        </div>
      ) : null}
    </WorkCard>
  );
});

const TaskJoinCardView = memo(function TaskJoinCardView({
  card,
  members,
}: { card: TaskJoinCard } & GoalTaskCardActions) {
  const joined = card.memberIds.map((id) => memberName(members, id));
  return (
    <WorkCard icon={Users} title={`${joined.length > 0 ? joined.join(", ") : "Team"} joined`} note="Task session started" />
  );
});

const TaskOriginLinkCardView = memo(function TaskOriginLinkCardView({
  card,
  onNavigateChannel,
}: { card: TaskOriginLinkCard } & GoalTaskCardActions) {
  return (
    <WorkCard
      icon={ArrowRight}
      title={`Started #${card.taskSlug}`}
      note="Task run"
      action={
        <CardButton
          icon={ExternalLink}
          label="Follow"
          onClick={onNavigateChannel && (() => onNavigateChannel(card.taskChannelId))}
        />
      }
    />
  );
});

const OUTCOMES = {
  completed: { tone: "good", label: "Finished" },
  failed: { tone: "bad", label: "Failed" },
  cancelled: { tone: "neutral", label: "Stopped" },
} as const;

const TaskSummaryCardView = memo(function TaskSummaryCardView({
  card,
  onNavigateChannel,
}: { card: TaskSummaryCard } & GoalTaskCardActions) {
  const channelId = card.taskChannelId;
  return (
    <WorkCard
      icon={SquareKanban}
      title={`Task ${card.taskSlug ? `#${card.taskSlug}` : "session"}`}
      chip={<Chip tone={OUTCOMES[card.outcome].tone}>{OUTCOMES[card.outcome].label}</Chip>}
      action={
        <CardButton
          icon={ExternalLink}
          label="Open chat"
          onClick={channelId && onNavigateChannel ? () => onNavigateChannel(channelId) : undefined}
        />
      }
    >
      {card.summary ? <p className="text-small text-mute">{card.summary}</p> : null}
    </WorkCard>
  );
});

const ScheduleCardView = memo(function ScheduleCardView({
  card,
  onNavigateChannel,
}: { card: ScheduleCard } & GoalTaskCardActions) {
  const nextRun = formatScheduleTime(card.nextRunAt);
  const listedJobs = card.jobs.slice(0, 4);
  const channelId = card.channelId;
  const title =
    card.action === "listed"
      ? `${card.jobs.length} ${card.jobs.length === 1 ? "schedule" : "schedules"}`
      : card.name ?? "Schedule";
  const note = [
    scheduleActionLabel(card),
    card.cronExpression,
    card.cronExpression && nextRun ? `next ${nextRun}` : "",
    card.cronExpression && card.runCount ? `runs ${card.runCount}` : "",
  ];

  return (
    <WorkCard
      icon={Clock}
      title={title}
      note={note.filter(Boolean).join(", ")}
      chip={card.status ? <Chip>{sentence(formatGoalStatusLabel(card.status))}</Chip> : null}
      action={
        <CardButton
          icon={ExternalLink}
          label="Open channel"
          onClick={channelId && onNavigateChannel ? () => onNavigateChannel(channelId) : undefined}
        />
      }
    >
      {card.prompt ? <p className="line-clamp-2 text-small text-mute">{card.prompt}</p> : null}
      {listedJobs.length > 0 ? (
        <ul className="space-y-1 text-small">
          {listedJobs.map((job) => (
            <li key={job.id} className="flex min-w-0 items-center gap-2">
              <span className="min-w-0 flex-1 truncate">{job.name}</span>
              <span className="shrink-0 font-mono text-label text-faint">{job.cronExpression}</span>
            </li>
          ))}
        </ul>
      ) : null}
    </WorkCard>
  );
});

export const MessageCardsView = memo(function MessageCardsView({
  cards,
  ...actions
}: { cards: MessageCard[] } & GoalTaskCardActions) {
  return (
    <>
      {cards.map((card) => {
        switch (card.kind) {
          case "goal.board.created":
            return <GoalBoardCreatedCardView key={card.cardId} card={card} {...actions} />;
          case "goal.task.updated":
            return <GoalTaskUpdatedCardView key={card.cardId} card={card} {...actions} />;
          case "task.join":
            return <TaskJoinCardView key={card.cardId} card={card} {...actions} />;
          case "task.origin-link":
            return <TaskOriginLinkCardView key={card.cardId} card={card} {...actions} />;
          case "task.summary":
            return <TaskSummaryCardView key={card.cardId} card={card} {...actions} />;
          case "schedule":
            return <ScheduleCardView key={card.cardId} card={card} {...actions} />;
          case "artifact.file":
          case "approval":
          case "task.promotion-confirm":
          case "tool.call":
            // Rendered by dedicated components upstream (chat-message), not here.
            return null;
          default: {
            const _exhaustive: never = card;
            return _exhaustive;
          }
        }
      })}
    </>
  );
});

export interface TaskNudgeData {
  taskId: string;
  taskTitle: string;
  reason: "unblocked" | "idle" | "stalled" | "moved";
  assigneeId: string;
  completedDependencyId?: string;
  completedDependencyTitle?: string;
  previousStatus?: GoalTaskStatus;
  status?: GoalTaskStatus;
}

export const TaskNudgeCardView = memo(function TaskNudgeCardView({
  nudge,
  onOpenTasksTab,
}: {
  nudge: TaskNudgeData;
  onOpenTasksTab?: () => void;
}) {
  if (!nudge) return null;

  const config = {
    unblocked: {
      title: "Ready",
      icon: Zap,
      tone: "good" as const,
      description: nudge.completedDependencyTitle
        ? `“${nudge.completedDependencyTitle}” is done, so this can start`
        : "Everything it waited for is done",
    },
    stalled: {
      title: "Stalled",
      icon: AlertTriangle,
      tone: "bad" as const,
      description: "No progress update while in progress",
    },
    idle: {
      title: "Waiting",
      icon: Clock,
      tone: "neutral" as const,
      description: "Nothing blocks it, so it can start",
    },
    moved: {
      title: nudge.status ? statusLabel(nudge.status) : "Moved",
      icon: ArrowRight,
      tone: "neutral" as const,
      description: nudge.previousStatus ? `Moved from ${statusLabel(nudge.previousStatus)}` : "Task moved",
    },
  }[nudge.reason];

  return (
    <WorkCard
      icon={config.icon}
      title={nudge.taskTitle}
      note={config.description}
      chip={<Chip tone={config.tone}>{config.title}</Chip>}
      action={<ViewBoardButton onOpenTasksTab={onOpenTasksTab} />}
    />
  );
});
