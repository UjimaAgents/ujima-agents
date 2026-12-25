"use client";

import { useCallback, useEffect, useState } from "react";
import { SocketEventNames, WorkflowRunUpdatedEventSchema, type WorkflowRun } from "@ujima/shared/browser";
import { listWorkflowRuns } from "./use-workflows";
import { subscribeWorkspaceLiveEvents, subscribeWorkspaceReady } from "@/features/workspace/live-events";

const ACTIVE_STATUSES = new Set<WorkflowRun["status"]>(["running", "awaiting_approval", "paused"]);

/** How many workflow runs of the workspace are not finished. */
export function useRunningWorkflowCount(): number {
  const [runs, setRuns] = useState<WorkflowRun[]>([]);

  const refresh = useCallback(async () => {
    const [running, awaiting, paused] = await Promise.all([
      listWorkflowRuns("running").catch(() => []),
      listWorkflowRuns("awaiting_approval").catch(() => []),
      listWorkflowRuns("paused").catch(() => []),
    ]);
    setRuns([...new Map([...running, ...awaiting, ...paused].map((run) => [run.id, run])).values()]);
  }, []);

  useEffect(() => {
    queueMicrotask(() => void refresh());
    return subscribeWorkspaceLiveEvents(({ event, payload }) => {
      if (event !== SocketEventNames.workflowRunUpdated) return;
      const parsed = WorkflowRunUpdatedEventSchema.safeParse(payload);
      if (!parsed.success) return;
      setRuns((current) => {
        const next = current.filter((run) => run.id !== parsed.data.run.id);
        if (ACTIVE_STATUSES.has(parsed.data.run.status)) next.push(parsed.data.run);
        return next;
      });
    });
  }, [refresh]);

  useEffect(() => subscribeWorkspaceReady(() => void refresh()), [refresh]);

  return runs.length;
}
