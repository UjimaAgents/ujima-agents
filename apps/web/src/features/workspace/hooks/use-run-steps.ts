"use client";

import { useEffect, useMemo, useState } from "react";
import { RunTraceListResponseSchema, type RunTraceEntry } from "@ujima/api-schema";
import { clientFetchJson } from "@/lib/client-api";
import { buildHistoricalTraceSteps } from "../reasoning-trace";
import type { TraceStepData } from "../components/chat/trace-types";

/**
 * The steps of each run, by run id: the saved ones, loaded once per conversation, and the ones seen since.
 * ponytail: one page, the 20 newest runs (the server maximum). Older messages have no steps line.
 */
export function useRunSteps({
  organizationId,
  threadId,
  conversationName,
  conversationType,
  members,
  liveSteps,
}: {
  organizationId?: string;
  threadId?: string;
  conversationName: string;
  conversationType: "channel" | "agent";
  members: { id: string; name: string; kind?: string }[];
  liveSteps: TraceStepData[];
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
  }, [organizationId, threadId]);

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

  return useMemo(() => {
    const byRun = new Map<string, Map<string, TraceStepData>>();
    for (const step of [...saved, ...liveSteps]) {
      if (!step.runId) continue;
      const steps = byRun.get(step.runId) ?? new Map<string, TraceStepData>();
      byRun.set(step.runId, steps.set(step.id, step));
    }
    return new Map([...byRun].map(([runId, steps]) => [runId, [...steps.values()]]));
  }, [saved, liveSteps]);
}
