import { useCallback } from "react";
import type { FaceState } from "@/components/ui/agent-face";
import { useWorkspaceStore } from "../workspace-store";

/** What every agent does now, for its face: it waits for your answer, it works, or it rests. */
export function useFaceState(): (memberId: string) => FaceState {
  const runs = useWorkspaceStore((state) => state.globalActiveRuns);
  const approvals = useWorkspaceStore((state) => state.pendingApprovals);
  const activity = useWorkspaceStore((state) => state.memberActivity);
  return useCallback(
    (memberId) => {
      const waits =
        approvals.some((approval) => approval.requestedBy === memberId) ||
        runs.some(
          (run) => run.agentId === memberId && (run.status === "waiting_for_approval" || run.status === "waiting_for_input"),
        );
      if (waits) return "waiting";
      return activity[memberId] === "working" || activity[memberId] === "loading" ? "working" : "idle";
    },
    [activity, approvals, runs],
  );
}
