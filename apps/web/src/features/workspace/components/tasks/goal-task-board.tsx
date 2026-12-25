"use client";

import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, MoreHorizontal } from "lucide-react";
import type { Goal, GoalTask, GoalTaskStatus, InteractiveQuestion } from "@ujima/shared/browser";
import { MAX_TASK_NUDGES } from "@ujima/shared/browser";
import type { BootstrapResponse } from "@ujima/api-schema";
import { MemberFace, agentIndex, AgentFace } from "@/components/ui/agent-face";
import { Button, IconButton } from "@/components/ui/button";
import { FieldShell, TextArea, TextInput } from "@/components/ui/form-fields";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Chip, Group, Row } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { roleTitle } from "@/features/team/role-title";
import { ClientApiError, clientFetchJson } from "@/lib/client-api";
import { useFaceState } from "../../hooks/use-face-state";
import { COLUMNS, taskStatus, type ColumnId } from "../../lib/status-tones";
import { liveActivityTextForRuns } from "../../live-activity-text";
import { useWorkspaceStore } from "../../workspace-store";

type Members = BootstrapResponse["members"];

interface GoalBoardData {
  goals: Goal[];
  tasks: GoalTask[];
  questions: InteractiveQuestion[];
}

const EMPTY_BOARD: GoalBoardData = { goals: [], tasks: [], questions: [] };
const NUDGE_DEDUP_WINDOW_MS = 10 * 60 * 1000;

async function fetchGoalBoard(channelId?: string): Promise<GoalBoardData> {
  let data: { goals?: Goal[] };
  try {
    data = await clientFetchJson(
      channelId ? `/api/goals?channelId=${encodeURIComponent(channelId)}` : "/api/goals",
      {},
      "Failed to fetch goals.",
    );
  } catch (error) {
    if (error instanceof ClientApiError && error.status === 404) return EMPTY_BOARD;
    throw error;
  }
  const details = await Promise.all(
    (data.goals ?? []).map((goal) =>
      clientFetchJson<{ goal: Goal; tasks?: GoalTask[]; questions?: InteractiveQuestion[] }>(
        `/api/goals/${encodeURIComponent(goal.id)}`,
        {},
        "Failed to fetch goal details.",
      ),
    ),
  );
  return {
    goals: details.map((detail) => detail.goal),
    tasks: details.flatMap((detail) => detail.tasks ?? []),
    questions: details.flatMap((detail) => detail.questions ?? []),
  };
}

const jsonRequest = (method: string, body?: object): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: body && JSON.stringify(body),
});

/** The unfinished task that has to be done before this one. */
export function waitsOn(task: GoalTask, tasks: GoalTask[]): GoalTask | undefined {
  if (task.status === "completed" || task.status === "in_progress") return undefined;
  const before = tasks.find((candidate) => candidate.id === task.dependsOnTaskId);
  return before?.status === "completed" ? undefined : before;
}

export function goalProgress(tasks: GoalTask[]): { done: number; total: number } {
  const counted = tasks.filter((task) => task.status !== "cancelled");
  return { done: counted.filter((task) => task.status === "completed").length, total: counted.length };
}

/** Goals, tasks and every action on them, for the Tasks page and for the Work panel. */
export function useGoalBoard(channelId: string | undefined, members: Members) {
  const [loading, setLoading] = useState(true);
  const [board, setBoard] = useState<GoalBoardData>(EMPTY_BOARD);
  const [error, setError] = useState<string | null>(null);
  const [actionLoading, setActionLoading] = useState<string | null>(null);
  const [selectedGoalId, setSelectedGoalId] = useState<string | null>(null);
  const [hasUserSelected, setHasUserSelected] = useState(false);
  const [editing, setEditing] = useState<GoalTask | null>(null);
  const [handover, setHandover] = useState<GoalTask | null>(null);

  const storageKey = `goalSwitcher:${channelId ?? "__workspace__"}`;
  const { tasks, questions } = board;
  const goals = useMemo(
    () => [...board.goals].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt)),
    [board.goals],
  );

  const activeGoalId = useMemo<string | null>(() => {
    if (goals.length === 0) return null;
    if (hasUserSelected) return selectedGoalId;
    const stored = typeof localStorage !== "undefined" ? localStorage.getItem(storageKey) : null;
    const storedGoal = goals.find((goal) => goal.id === stored);
    // The stored choice wins only while no other goal changed after it.
    if (storedGoal && Date.parse(storedGoal.updatedAt) >= Date.parse(goals[0].updatedAt)) return storedGoal.id;
    return goals[0].id;
  }, [selectedGoalId, goals, storageKey, hasUserSelected]);

  useEffect(() => {
    if (activeGoalId === null) return;
    try {
      localStorage.setItem(storageKey, activeGoalId);
    } catch {
      /* noop */
    }
  }, [activeGoalId, storageKey]);

  const refresh = useCallback(async () => {
    try {
      setBoard(await fetchGoalBoard(channelId));
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "An error occurred.");
    } finally {
      setLoading(false);
    }
  }, [channelId]);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const next = await fetchGoalBoard(channelId);
        if (cancelled) return;
        setBoard(next);
        setError(null);
      } catch (err) {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "An error occurred.");
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [channelId]);

  const runAction = useCallback(
    async (key: string, path: string, init: RequestInit, fallbackMessage: string) => {
      setActionLoading(key);
      try {
        await clientFetchJson(path, init, fallbackMessage);
        await refresh();
      } catch (err) {
        await refresh();
        setError(err instanceof Error ? err.message : fallbackMessage);
      } finally {
        setActionLoading(null);
      }
    },
    [refresh],
  );

  const sendStatus = (task: GoalTask, status: GoalTaskStatus, handoverSummary?: string) =>
    runAction(
      task.id,
      `/api/goal-tasks/${encodeURIComponent(task.id)}/status`,
      jsonRequest("PATCH", { status, ...(handoverSummary ? { handoverSummary } : {}) }),
      "Failed to update status.",
    );

  /** Asks for a handover note first when another task waits for this one. */
  const moveTo = (task: GoalTask, column: ColumnId) => {
    if (taskStatus(task).column === column) return;
    if (column === "completed" && tasks.some((candidate) => candidate.dependsOnTaskId === task.id)) {
      setHandover(task);
      return;
    }
    void sendStatus(task, column);
  };

  const implement = (goal: Goal) =>
    runAction(
      `implement:${goal.id}`,
      `/api/goals/${encodeURIComponent(goal.id)}/implement`,
      jsonRequest("POST"),
      "Failed to start the goal.",
    );

  const answer = (questionId: string, option: string) => {
    setBoard((prev) => ({
      ...prev,
      questions: prev.questions.map((question) =>
        question.id === questionId ? { ...question, status: "answered", selectedOption: option } : question,
      ),
    }));
    return runAction(
      questionId,
      `/api/questions/${encodeURIComponent(questionId)}/answer`,
      jsonRequest("POST", { selectedOption: option }),
      "Failed to submit answer.",
    );
  };

  const goal = goals.find((candidate) => candidate.id === activeGoalId) ?? null;

  const dialogs = (
    <>
      {editing ? (
        <TaskEditor
          key={editing.id}
          task={editing}
          members={members}
          onClose={() => setEditing(null)}
          onSaved={async (column) => {
            setEditing(null);
            await refresh();
            moveTo(editing, column);
          }}
        />
      ) : null}
      {handover ? (
        <HandoverDialog
          next={tasks.filter((task) => task.dependsOnTaskId === handover.id)}
          members={members}
          onClose={() => setHandover(null)}
          onComplete={(note) => {
            setHandover(null);
            void sendStatus(handover, "completed", note);
          }}
        />
      ) : null}
    </>
  );

  return {
    loading,
    error,
    refresh,
    goals,
    tasks,
    goal,
    activeGoalId,
    selectGoal: (id: string) => {
      setHasUserSelected(true);
      setSelectedGoalId(id || null);
    },
    questions: questions.filter((q) => q.status === "pending" && (!q.goalId || q.goalId === activeGoalId)),
    starting: goal !== null && actionLoading === `implement:${goal.id}`,
    busyTaskId: actionLoading,
    implement,
    answer,
    moveTo,
    openTask: setEditing,
    dialogs,
  };
}

export type GoalBoard = ReturnType<typeof useGoalBoard>;

function TaskEditor({
  task,
  members,
  onClose,
  onSaved,
}: {
  task: GoalTask;
  members: Members;
  onClose: () => void;
  onSaved: (column: ColumnId) => Promise<void>;
}) {
  const [title, setTitle] = useState(task.title);
  const [assigneeId, setAssigneeId] = useState(task.assigneeId);
  const [column, setColumn] = useState(taskStatus(task).column);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);

  const save = async () => {
    if (title.trim().length === 0 || saving) return;
    setSaving(true);
    setSaveError(null);
    try {
      if (title !== task.title || assigneeId !== task.assigneeId) {
        await clientFetchJson(
          `/api/goal-tasks/${encodeURIComponent(task.id)}`,
          jsonRequest("PATCH", {
            title: title !== task.title ? title : undefined,
            assigneeId: assigneeId !== task.assigneeId ? assigneeId : undefined,
          }),
          "Failed to update task.",
        );
      }
      await onSaved(column);
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : "Failed to update task.");
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Edit task"
      footer={
        <>
          <Button kind="soft" onClick={onClose}>
            Cancel
          </Button>
          <Button busy={saving} disabled={title.trim().length === 0} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4.5"
        onSubmit={(event) => {
          event.preventDefault();
          void save();
        }}
      >
        <FieldShell label="Task" htmlFor="task-title">
          <TextInput id="task-title" value={title} autoFocus onChange={(e) => setTitle(e.target.value)} />
        </FieldShell>
        <div className="flex flex-wrap gap-3.5">
          <div className="flex-[1_1_200px]">
            <FieldShell label="Assignee" htmlFor="task-assignee">
              <Select
                id="task-assignee"
                ariaLabel="Assignee"
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                options={members.map((member) => ({
                  value: member.id,
                  label: member.name,
                  leading: <MemberFace member={member} members={members} size={26} />,
                }))}
              />
            </FieldShell>
          </div>
          <div className="flex-[1_1_200px]">
            <FieldShell label="Status" htmlFor="task-status">
              <Select
                id="task-status"
                ariaLabel="Status"
                value={column}
                onChange={(e) => setColumn(e.target.value as ColumnId)}
                options={COLUMNS.map((item) => ({ value: item.id, label: item.label }))}
              />
            </FieldShell>
          </div>
        </div>
        {task.handoverSummary ? (
          <div>
            <p className="mb-1.5 ml-1 font-bold">Handover note</p>
            <p className="rounded-field bg-fill px-4 py-3 text-sub whitespace-pre-wrap">{task.handoverSummary}</p>
          </div>
        ) : null}
        {saveError ? <Notice kind="bad" title={saveError} /> : null}
      </form>
    </Modal>
  );
}

function HandoverDialog({
  next,
  members,
  onClose,
  onComplete,
}: {
  next: GoalTask[];
  members: Members;
  onClose: () => void;
  onComplete: (note: string) => void;
}) {
  const [note, setNote] = useState("");
  const member = members.find((candidate) => candidate.id === next[0]?.assigneeId);

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Handover"
      footer={
        <>
          <Button kind="soft" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={() => onComplete(note)}>Complete task</Button>
        </>
      }
    >
      <div className="flex flex-col gap-4.5">
        {next[0] ? (
          <Notice
            leading={member ? <MemberFace member={member} members={members} state="waiting" size={44} /> : undefined}
            title={
              <span className="font-normal">
                <strong className="font-extrabold">{member?.name ?? "Another agent"} starts next</strong> with “{next[0].title}”
                {next.length > 1 ? ` and ${next.length - 1} more` : ""}.
              </span>
            }
          />
        ) : null}
        <FieldShell label="Handover note" htmlFor="handover-note">
          <TextArea id="handover-note" rows={4} value={note} onChange={(e) => setNote(e.target.value)} />
        </FieldShell>
      </div>
    </Modal>
  );
}

function when(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const days = (Date.now() - date.getTime()) / 86_400_000;
  if (date.toDateString() === new Date().toDateString()) return time;
  if (days < 7) return `${date.toLocaleDateString("en-GB", { weekday: "short" })} ${time}`;
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "short" });
}

function NudgeCountdown({ lastNudgedAt }: { lastNudgedAt: string }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.ceil((Date.parse(lastNudgedAt) + NUDGE_DEDUP_WINDOW_MS - now) / 1000);
  if (Number.isNaN(seconds)) return null;
  if (seconds <= 0) return "Reminder soon";
  return `Reminder in ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** The one short line about a task: what it waits for, what its agent does now, or since when. */
function TaskMeta({ task, before }: { task: GoalTask; before?: GoalTask }) {
  const runs = useWorkspaceStore((state) => state.globalActiveRuns);
  const activity = useWorkspaceStore((state) => state.activity);
  if (before) return `After “${before.title}”`;
  if (task.status === "completed") return when(task.updatedAt);
  if (task.status === "in_progress") {
    const live = liveActivityTextForRuns(runs.filter((run) => run.agentId === task.assigneeId), activity);
    return live ?? `since ${when(task.updatedAt)}`;
  }
  if (task.status === "pending" && task.lastNudgedAt && (task.nudgeCount ?? 0) < MAX_TASK_NUDGES) {
    return <NudgeCountdown lastNudgedAt={task.lastNudgedAt} />;
  }
  return null;
}

/** A column or an agent, with its cards. */
function Lane({ children, ...props }: { children: ReactNode } & React.HTMLAttributes<HTMLElement>) {
  return (
    <section {...props} className={`flex min-w-0 flex-[1_1_240px] flex-col gap-2.5 rounded-bubble bg-soft px-3 pt-4 pb-3 ${props.className ?? ""}`}>
      {children}
    </section>
  );
}

const CARD =
  "w-full cursor-pointer rounded-[20px] border border-line bg-card px-4 py-3.5 text-left shadow-card hover:border-accent";

/** A card that opens the task. It is a `div` so that every browser can drag it. */
function Card({ task, board, children }: { task: GoalTask; board: GoalBoard; children: ReactNode }) {
  return (
    <div
      role="button"
      tabIndex={0}
      draggable
      onDragStart={(e) => e.dataTransfer.setData("text/plain", task.id)}
      onClick={() => board.openTask(task)}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== " ") return;
        e.preventDefault();
        board.openTask(task);
      }}
      aria-busy={board.busyTaskId === task.id || undefined}
      className={`${CARD} ${board.busyTaskId === task.id ? "pointer-events-none opacity-50" : ""}`}
    >
      <p className="mb-2.5 leading-[22px] font-bold break-words">{task.title}</p>
      <div className="flex min-w-0 items-center gap-2.25 text-small text-mute">{children}</div>
    </div>
  );
}

export type ViewMode = "board" | "list" | "agents";

export function GoalTaskBoard({
  board,
  tasks,
  members,
  view,
}: {
  board: GoalBoard;
  /** The tasks to show, already filtered. */
  tasks: GoalTask[];
  members: Members;
  view: ViewMode;
}) {
  const faceState = useFaceState();
  const [overColumn, setOverColumn] = useState<ColumnId | null>(null);
  const [openDone, setOpenDone] = useState<string | null>(null);
  const memberOf = (task: GoalTask) => members.find((member) => member.id === task.assigneeId);
  const face = (task: GoalTask, size: number) => {
    const member = memberOf(task);
    return member ? <MemberFace member={member} members={members} state={faceState(member.id)} size={size} /> : null;
  };

  if (view === "board") {
    return (
      <div className="flex flex-1 flex-wrap items-stretch gap-3">
        {COLUMNS.map((column) => {
          const items = tasks.filter((task) => taskStatus(task).column === column.id);
          return (
            <Lane
              key={column.id}
              aria-label={`${column.label} tasks`}
              onDragOver={(e) => {
                e.preventDefault();
                setOverColumn(column.id);
              }}
              onDragLeave={(e) => {
                if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOverColumn(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                setOverColumn(null);
                const task = board.tasks.find((item) => item.id === e.dataTransfer.getData("text/plain"));
                if (task) board.moveTo(task, column.id);
              }}
              className={overColumn === column.id ? "outline-2 outline-accent" : ""}
            >
              <h2 className="px-2 font-extrabold">
                {column.label} {items.length > 0 ? <span className="font-medium text-mute">{items.length}</span> : null}
              </h2>
              {items.length === 0 ? <p className="px-2 text-sub text-mute">{column.empty}</p> : null}
              {items.map((task) => {
                const before = waitsOn(task, board.tasks);
                const status = taskStatus(task, before);
                return (
                  <Card key={task.id} task={task} board={board}>
                    {face(task, 26)}
                    <span className="shrink-0">{memberOf(task)?.name ?? "Unassigned"}</span>
                    {status.tone === "bad" || status.tone === "you" || task.status === "cancelled" ? <Chip tone={status.tone}>{status.label}</Chip> : null}
                    <span className="min-w-0 flex-1 truncate text-right" title={before?.title}>
                      <TaskMeta task={task} before={before} />
                    </span>
                  </Card>
                );
              })}
            </Lane>
          );
        })}
      </div>
    );
  }

  if (view === "agents") {
    const people = members.filter((member) => member.kind === "agent" || tasks.some((task) => task.assigneeId === member.id));
    const openCard = (task: GoalTask) => {
      const before = waitsOn(task, board.tasks);
      const status = taskStatus(task, before);
      return (
        <Card key={task.id} task={task} board={board}>
          <Chip tone={status.tone}>{status.label}</Chip>
          <span className="min-w-0 flex-1 truncate" title={before?.title}>
            <TaskMeta task={task} before={before} />
          </span>
        </Card>
      );
    };
    return (
      <div className="grid grid-cols-[repeat(auto-fill,minmax(225px,1fr))] items-start gap-3">
        {people.map((member) => {
          const own = tasks.filter((task) => task.assigneeId === member.id);
          const done = own.filter((task) => task.status === "completed");
          const open = own.filter((task) => task.status !== "completed");
          return (
            <Lane key={member.id} aria-label={member.name}>
              <header className="flex items-center gap-3 px-1.5">
                <MemberFace member={member} members={members} state={faceState(member.id)} size={56} />
                <div className="min-w-0 leading-[21px]">
                  <h2 className="truncate text-lg font-black">{member.name}</h2>
                  <p className="truncate text-sub text-mute">{roleTitle(member.roleName, [])}</p>
                </div>
              </header>
              {open.length === 0 ? <p className="px-1.5 text-sub text-mute">Nothing to do now.</p> : null}
              {open.map(openCard)}
              {done.length > 0 ? (
                <>
                  <Button
                    kind="ghost"
                    size="xs"
                    className="self-start"
                    aria-expanded={openDone === member.id}
                    onClick={() => setOpenDone((current) => (current === member.id ? null : member.id))}
                  >
                    {done.length} done
                    <ChevronDown className={openDone === member.id ? "rotate-180" : ""} />
                  </Button>
                  {openDone === member.id ? done.map(openCard) : null}
                </>
              ) : null}
            </Lane>
          );
        })}
      </div>
    );
  }

  return (
    <>
      {board.goals.map((goal) => {
        const items = tasks.filter((task) => task.goalId === goal.id);
        if (items.length === 0) return null;
        const all = board.tasks.filter((task) => task.goalId === goal.id && task.status !== "cancelled");
        const { done, total } = goalProgress(all);
        return (
          <section key={goal.id}>
            <h2 className="text-section">{goal.title}</h2>
            <p className="text-sub text-mute">
              {done} of {total} done
            </p>
            <div role="progressbar" aria-label={`${done} of ${total} done`} aria-valuenow={done} aria-valuemax={total} className="my-3 flex gap-1.25">
              {all.map((task, index) => (
                <span key={task.id} className={`h-2.25 flex-1 rounded-full ${index < done ? "bg-accent" : "bg-fill-strong"}`} />
              ))}
            </div>
            <Group label={`Tasks of ${goal.title}`}>
              {items.map((task) => {
                const before = waitsOn(task, board.tasks);
                const status = taskStatus(task, before);
                return (
                  <Row
                    key={task.id}
                    className={`flex-nowrap! ${board.busyTaskId === task.id ? "opacity-50" : ""}`}
                    leading={face(task, 38)}
                    primary={<span className="break-words">{task.title}</span>}
                    secondary={
                      <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="sm:hidden">
                          <Chip tone={status.tone}>{status.label}</Chip>
                        </span>
                        <span className="max-sm:hidden">{memberOf(task)?.name ?? "Unassigned"}</span>
                        <span className="min-w-0 break-words">
                          <TaskMeta task={task} before={before} />
                        </span>
                      </span>
                    }
                    actions={
                      <>
                        <span className="max-sm:hidden">
                          <Chip tone={status.tone}>{status.label}</Chip>
                        </span>
                        <Menu
                          label={`More for ${task.title}`}
                          panelClassName="w-56"
                          trigger={(props) => (
                            <IconButton label={`More for ${task.title}`} {...props}>
                              <MoreHorizontal />
                            </IconButton>
                          )}
                        >
                          <MenuItem onClick={() => board.openTask(task)}>Edit task</MenuItem>
                          {COLUMNS.filter((column) => column.id !== status.column).map((column) => (
                            <MenuItem key={column.id} onClick={() => board.moveTo(task, column.id)}>
                              Move to {column.label.toLowerCase()}
                            </MenuItem>
                          ))}
                        </Menu>
                      </>
                    }
                  />
                );
              })}
            </Group>
          </section>
        );
      })}
      {tasks.length === 0 ? <p className="py-8 text-center text-mute">No matching tasks.</p> : null}
    </>
  );
}

/** The face of the agent that leads a goal, looking at you. */
export function SupervisorFace({ goal, members, size }: { goal: Goal; members: Members; size: number }) {
  const name = members.find((member) => member.id === goal.supervisorId)?.name ?? "Agent";
  return <AgentFace name={name} index={agentIndex(members, goal.supervisorId)} state="waiting" size={size} />;
}
