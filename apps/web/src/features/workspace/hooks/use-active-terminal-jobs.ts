"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { clientFetchJson } from "@/lib/client-api";
import { usePolling } from "@/hooks/use-polling";
import type { RunState } from "@ujima/shared/browser";
import { isRunEvent, subscribeWorkspaceLiveEvents, subscribeWorkspaceReconnect } from "../live-events";
import type { ActiveJob } from "../workspace-store";

const POLL_MS = 3000;

/**
 * Background commands of the active runs. The daemon sends a run event when a
 * command starts or ends; `live` false means those events may not arrive, so poll.
 */
export function useActiveTerminalJobs(
  runs: RunState[],
  organizationId: string | undefined,
  live: boolean,
): ActiveJob[] {
  const [jobsByRun, setJobsByRun] = useState<Record<string, ActiveJob[]>>({});
  const latestRequest = useRef<Record<string, number>>({});
  const runIds = runs.map((run) => run.id).join("\n");

  const refreshRun = useCallback(
    async (runId: string) => {
      if (!organizationId) return;
      const request = (latestRequest.current[runId] ?? 0) + 1;
      latestRequest.current[runId] = request;
      const jobs = await loadRunningJobs(runId, organizationId);
      // A slow, older answer must not bring back a command that has ended.
      if (latestRequest.current[runId] !== request) return;
      setJobsByRun((current) => ({ ...current, [runId]: jobs }));
    },
    [organizationId],
  );
  const refreshAll = useCallback(async () => {
    await Promise.all(runIds.split("\n").filter(Boolean).map(refreshRun));
  }, [refreshRun, runIds]);

  useEffect(() => {
    void refreshAll();
    return subscribeWorkspaceReconnect(() => void refreshAll());
  }, [refreshAll]);

  useEffect(
    () =>
      subscribeWorkspaceLiveEvents(({ event, payload }) => {
        if (isRunEvent(event)) void refreshRun((payload as { run: RunState }).run.id);
      }),
    [refreshRun],
  );

  usePolling(refreshAll, { intervalMs: POLL_MS, enabled: !live && runs.length > 0, immediate: false });

  return useMemo(() => runs.flatMap((run) => jobsByRun[run.id] ?? []), [jobsByRun, runs]);
}

async function loadRunningJobs(runId: string, organizationId: string): Promise<ActiveJob[]> {
  const data = await clientFetchJson<unknown[]>(
    `/api/runs/${encodeURIComponent(runId)}/jobs?organizationId=${encodeURIComponent(organizationId)}`,
    {},
    "Unable to load terminal jobs.",
  ).catch(() => []);
  return data.flatMap((job): ActiveJob[] => {
    if (!job || typeof job !== "object") return [];
    const record = job as Record<string, unknown>;
    if (typeof record.id !== "string" || record.status !== "running") return [];
    return [
      {
        runId,
        jobId: record.id,
        commandLine: typeof record.commandLine === "string" ? record.commandLine : "",
        cwd: typeof record.cwd === "string" ? record.cwd : "",
        status: record.status,
      },
    ];
  });
}
