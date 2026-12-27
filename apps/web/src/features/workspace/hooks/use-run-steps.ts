"use client";

import { useEffect, useMemo, useState } from "react";
import { RunTraceListResponseSchema, type RunTraceEntry } from "@ujima/api-schema";
import { clientFetchJson } from "@/lib/client-api";
import { buildHistoricalTraceSteps } from "../reasoning-trace";
import type { TraceStepData } from "../components/chat/trace-types";

/**
 * The saved runs, and the steps of each run, by run id: the saved ones, loaded again when a run ends, and the ones seen since.
 * ponytail: one page, the 20 newest runs (the server maximum). Older messages have no steps line.
 */
export function useRunSteps({
  organizationId,
  threadId,
  conversationName,
  conversationType,
  members,
  liveSteps,
  endedRuns,
}: {
  organizationId?: string;
  threadId?: string;
  conversationName: string;
  conversationType: "channel" | "agent";
  members: { id: string; name: string; kind?: string }[];
  liveSteps: TraceStepData[];
  /** Changes when a run ends: the saved steps are then complete. */
  endedRuns: string;
}) {
  const [history, setHistory] = useState<{ threadId: string; entries: RunTraceEntry[] }>();

  useEffect(() => {
    if (!organizationId || !threadId) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ organizationId, limit: "20" });
    clientFetchJson<unknown>(
      `/api/conversations/${encodeURIComponent(threadId)}/traces?${query}`,
      { signal: controller.signal },
      "Unable to load the steps.",
    )
      .then((body) => {
        const parsed = RunTraceListResponseSchema.safeParse(body);
        if (parsed.success && !controller.signal.aborted) setHistory({ threadId, entries: parsed.data.data });
      })
      // The chat works without the steps lines; Run details shows the error.
      .catch(() => undefined);
    return () => controller.abort();
  }, [endedRuns, organizationId, threadId]);

  const saved = useMemo(
    () =>
      history && history.threadId === threadId
        ? history.entries.flatMap((entry) =>
            buildHistoricalTraceSteps({
              conversationName,
              conversationType,
              members,
              run: entry.run,
              steps: entry.steps,
              message: entry.message,
              organizationId,
            }),
          )
        : [],
    [conversationName, conversationType, history, members, organizationId, threadId],
  );

  const stepsByRun = useMemo(() => {
    const byRun = new Map<string, Map<string, TraceStepData>>();
    for (const step of [...saved, ...liveSteps]) {
      if (!step.runId) continue;
      const steps = byRun.get(step.runId) ?? new Map<string, TraceStepData>();
      // A tool step's id ends in its event ids, which differ between saved and live: match on the call.
      // A finished saved step wins: after a reload, live events can lack the call and show "Used tool".
      const key = step.id.startsWith("tool:") ? step.id.split(":")[1] : step.id;
      if ((steps.get(key)?.status ?? "running") === "running") steps.set(key, step);
      byRun.set(step.runId, steps);
    }
    return new Map([...byRun].map(([runId, steps]) => [runId, [...steps.values()]]));
  }, [saved, liveSteps]);
  const savedRuns = useMemo(
    () => (history?.threadId === threadId ? (history?.entries.map((entry) => entry.run) ?? []) : []),
    [history, threadId],
  );
  return { runSteps: stepsByRun, savedRuns };
}
