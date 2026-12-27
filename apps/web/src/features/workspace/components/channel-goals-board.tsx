"use client";

import { memo } from "react";
import type { BootstrapResponse } from "@ujima/api-schema";
import { MemberFace } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Chip, Loading } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { useFaceState } from "../hooks/use-face-state";
import { taskStatus } from "../lib/status-tones";
import { goalProgress, useGoalBoard, waitsOn } from "./tasks/goal-task-board";

interface ChannelGoalsBoardProps {
  channelId?: string;
  members: BootstrapResponse["members"];
}

/** The goal of this conversation, small enough for the Work panel. */
export const ChannelGoalsBoard = memo(function ChannelGoalsBoard({ channelId, members }: ChannelGoalsBoardProps) {
  const board = useGoalBoard(channelId, members);
  const faceState = useFaceState();
  const { goal, goals } = board;
  const tasks = board.tasks.filter(
    (task) => task.status !== "cancelled" && (!board.activeGoalId || task.goalId === board.activeGoalId),
  );
  const { done, total } = goalProgress(tasks);
  const planning = goal?.status === "planning" ? goal : null;
  const supervisor = members.find((member) => member.id === planning?.supervisorId)?.name;

  return (
    <section aria-label="Goal" className="flex flex-col gap-2">
      <h3 className="text-small font-medium text-faint">Goal</h3>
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
        <p className="text-sub text-mute">No goals yet. Give an agent a goal to follow its tasks here.</p>
      ) : (
        <>
          {goals.length > 1 ? (
            <Select
              ariaLabel="Goal"
              size="sm"
              value={board.activeGoalId ?? ""}
              onChange={(e) => board.selectGoal(e.target.value)}
              options={[{ value: "", label: "All goals" }, ...goals.map((item) => ({ value: item.id, label: item.title }))]}
            />
          ) : null}
          <div>
            {goal ? <p className="text-[17px] leading-[23px] font-extrabold break-words">{goal.title}</p> : null}
            {total > 0 ? (
              <p className="text-small text-mute">
                {done} of {total} done.{planning && supervisor ? ` ${supervisor} waits for your OK to start.` : ""}
              </p>
            ) : null}
          </div>
          {planning ? (
            <Button size="sm" className="self-start" busy={board.starting} onClick={() => void board.implement(planning)}>
              Start goal
            </Button>
          ) : null}
          <ul className="-mx-2 flex flex-col gap-0.5">
            {tasks.map((task) => {
              const member = members.find((item) => item.id === task.assigneeId);
              const before = waitsOn(task, board.tasks);
              const status = taskStatus(task, before);
              return (
                <li key={task.id}>
                  <button
                    type="button"
                    onClick={() => board.openTask(task)}
                    disabled={board.busyTaskId === task.id}
                    className="flex w-full items-center gap-3 rounded-[14px] px-2 py-2.25 text-left hover:bg-fill disabled:opacity-50"
                  >
                    {member ? <MemberFace member={member} members={members} state={faceState(member.id)} size={28} /> : null}
                    <span className="min-w-0 flex-1 text-sub leading-5 break-words">
                      {task.title}
                      {before ? <span className="block truncate text-small text-faint">Starts after “{before.title}”</span> : null}
                    </span>
                    {task.status === "completed" || task.status === "in_progress" || status.tone !== "neutral" ? (
                      <Chip tone={status.tone}>{status.label}</Chip>
                    ) : null}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
      {board.dialogs}
    </section>
  );
});
