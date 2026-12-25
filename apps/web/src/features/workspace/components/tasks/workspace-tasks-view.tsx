"use client";

import { useState } from "react";
import { MoreHorizontal } from "lucide-react";
import type { BootstrapResponse } from "@ujima/api-schema";
import { Button, IconButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Card, PageHeader } from "@/components/ui/frame";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { Loading, SearchField, Segmented } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { QuestionCard } from "../chat/question-card";
import { HistoryButtons } from "../history-buttons";
import { GoalTaskBoard, SupervisorFace, goalProgress, useGoalBoard, type ViewMode } from "./goal-task-board";

interface WorkspaceTasksViewProps {
  channelId?: string;
  members: BootstrapResponse["members"];
  selfMemberId?: string;
}

const VIEWS = [
  { value: "board", label: "Board" },
  { value: "list", label: "List" },
  { value: "agents", label: "By agent" },
] as const;

export function WorkspaceTasksView({ channelId, members, selfMemberId }: WorkspaceTasksViewProps) {
  const board = useGoalBoard(channelId, members);
  const [view, setView] = useState<ViewMode>("board");
  const [searching, setSearching] = useState(false);
  const [query, setQuery] = useState("");
  const [onlyMine, setOnlyMine] = useState(false);
  const [showCancelled, setShowCancelled] = useState(false);
  const { goal, goals } = board;

  const inGoal = board.activeGoalId ? board.tasks.filter((task) => task.goalId === board.activeGoalId) : board.tasks;
  const cancelled = inGoal.filter((task) => task.status === "cancelled").length;
  const needle = query.trim().toLowerCase();
  const tasks = inGoal.filter((task) => {
    if (!showCancelled && task.status === "cancelled") return false;
    if (onlyMine && task.assigneeId !== selfMemberId) return false;
    const assignee = members.find((member) => member.id === task.assigneeId)?.name ?? "";
    return !needle || task.title.toLowerCase().includes(needle) || assignee.toLowerCase().includes(needle);
  });

  const progress = goalProgress(inGoal);
  const summary = goal ? `${goal.title}, ${progress.done} of ${progress.total} done` : undefined;
  const assignees = [...new Set(inGoal.map((task) => members.find((member) => member.id === task.assigneeId)?.name))];
  const planning = goal?.status === "planning" ? goal : null;

  const views = <Segmented label="View" options={VIEWS} value={view} onChange={setView} className="max-md:w-full" />;
  const goalPicker =
    goals.length > 0 ? (
      <Select
        ariaLabel="Goal"
        size="sm"
        className="max-w-60 max-md:max-w-none"
        value={board.activeGoalId ?? ""}
        onChange={(e) => board.selectGoal(e.target.value)}
        options={[
          { value: "", label: "All goals" },
          ...goals.map((item) => ({ value: item.id, label: item.title })),
        ]}
      />
    ) : null;
  const more = (
    <Menu
      label="More for tasks"
      panelClassName="w-64"
      trigger={(props) => (
        <IconButton label="More for tasks" {...props}>
          <MoreHorizontal />
        </IconButton>
      )}
    >
      {view !== "list" ? (
        <MenuItem selected={searching} onClick={() => setSearching((value) => !value)}>
          Find a task
        </MenuItem>
      ) : null}
      <MenuItem selected={onlyMine} onClick={() => setOnlyMine((value) => !value)}>
        Only my tasks
      </MenuItem>
      {cancelled > 0 ? (
        <MenuItem selected={showCancelled} onClick={() => setShowCancelled((value) => !value)}>
          Show cancelled ({cancelled})
        </MenuItem>
      ) : null}
      {planning ? <MenuItem onClick={() => void board.implement(planning)}>Start goal</MenuItem> : null}
    </Menu>
  );

  return (
    <Card>
      <PageHeader
        leading={<HistoryButtons />}
        title="Tasks"
        description={summary}
        actions={
          goals.length > 0 ? (
            <>
              <div className="flex items-center gap-1.5 max-md:hidden">
                {views}
                {goalPicker}
              </div>
              {more}
            </>
          ) : null
        }
      />
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto px-3.5 pt-2 pb-4 md:px-6 md:pb-6">
        {board.error ? (
          <Notice
            kind="bad"
            title="Tasks unavailable"
            body={board.error}
            actions={
              <Button kind="card" size="sm" onClick={() => void board.refresh()}>
                Try again
              </Button>
            }
          />
        ) : null}
        {board.loading ? (
          <Loading label="Loading tasks…" />
        ) : goals.length === 0 ? (
          board.error ? null : (
            <EmptyState title="No goals yet" description="Give an agent a goal in a channel. Its tasks show here." />
          )
        ) : (
          <>
            <div className="flex flex-col gap-2 md:hidden">
              {views}
              {goalPicker}
              {goal && view !== "list" ? (
                <p className="text-sub text-mute">
                  {progress.done} of {progress.total} done
                </p>
              ) : null}
            </div>
            {board.questions.map((question) => (
              <div key={question.id} className="shrink-0">
                <QuestionCard question={question} onAnswer={(id, option) => board.answer(id, option)} />
              </div>
            ))}
            {planning && board.questions.length === 0 ? (
              <Notice
                className="shrink-0"
                leading={<SupervisorFace goal={planning} members={members} size={44} />}
                title={`Shall we start on ${planning.title}?`}
                body={
                  inGoal.length > 0
                    ? `${inGoal.length} ${inGoal.length === 1 ? "task" : "tasks"} for ${new Intl.ListFormat("en-GB").format(assignees.filter((name) => name !== undefined))}`
                    : undefined
                }
                actions={
                  <Button busy={board.starting} onClick={() => void board.implement(planning)}>
                    Yes, start
                  </Button>
                }
              />
            ) : null}
            {view === "list" || searching || query ? (
              <SearchField placeholder="Find a task" value={query} onChange={setQuery} className="shrink-0" />
            ) : null}
            <GoalTaskBoard board={board} tasks={tasks} members={members} view={view} />
          </>
        )}
      </div>
      {board.dialogs}
    </Card>
  );
}
