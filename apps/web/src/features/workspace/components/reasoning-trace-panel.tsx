"use client";

import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type SetStateAction } from "react";
import { ArrowDown, Loader2 } from "lucide-react";
import { RunTraceListResponseSchema, type RunTraceEntry } from "@ujima/api-schema";
import { buildHistoricalTraceSteps } from "../reasoning-trace";
import { groupTraceSteps } from "../trace-grouping";
import { TraceStep } from "./chat/details-sidebar";
import type { TraceStepData } from "./chat/trace-types";
import { TraceRow } from "./chat/trace-layout";
import { Button } from "@/components/ui/button";
import { Loading } from "@/components/ui/parts";
import { clientFetchJson } from "@/lib/client-api";

const TRACE_PAGE_SIZE = 8;
const TOP_LOAD_THRESHOLD = 40;

function formatElapsed(ms: number): string {
  const totalSeconds = Math.max(0, Math.floor(ms / 1000));
  const minutes = Math.floor(totalSeconds / 60);
  if (minutes < 1) return `${totalSeconds} s`;
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  return `${hours} h`;
}

const ElapsedBadge = memo(function ElapsedBadge({ startedAtMs }: { startedAtMs: number }) {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);
  return <span>Working for {formatElapsed(now - startedAtMs)}</span>;
});

function scrollContainerToBottom(container: HTMLElement) {
  container.scrollTop = Math.max(0, container.scrollHeight - container.clientHeight);
}

function getTraceScrollContainer(root: HTMLDivElement | null) {
  return root?.closest("[data-chat-font-size]")?.parentElement ?? null;
}

function TraceEmpty({ label, detail }: { label: string; detail?: string }) {
  return (
    <div className="py-6 text-center text-sub">
      <p className="font-bold">{withSettingsLinks(label)}</p>
      {detail ? <p className="text-mute">{detail}</p> : null}
    </div>
  );
}

export function ReasoningTracePanel({
  organizationId,
  threadId,
  conversationName,
  conversationType,
  members,
  liveSteps,
  autoScroll,
  startedAt,
}: {
  organizationId?: string;
  threadId?: string;
  conversationName: string;
  conversationType: "channel" | "agent";
  members: { id: string; name: string; kind?: string }[];
  liveSteps: TraceStepData[];
  /** When true, keep the view pinned to the newest trace while it is live. */
  autoScroll?: boolean;
  startedAt?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const pendingPrependRef = useRef<{ scrollHeight: number; scrollTop: number } | null>(null);
  const shouldScrollToBottomRef = useRef(false);
  const isAtBottomRef = useRef(true);
  const prevLiveStepsCountRef = useRef(0);
  const prevLiveSignalRef = useRef("");
  const autoFillRef = useRef(false);
  const [history, setHistory] = useState<RunTraceEntry[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [cursor, setCursor] = useState<string | undefined>();
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [showScrollBottom, setShowScrollBottom] = useState(false);
  const [newTraceCount, setNewTraceCount] = useState(0);

  const startedAtMs = useMemo(() => {
    if (!startedAt) return undefined;
    const ms = Date.parse(startedAt);
    return Number.isFinite(ms) ? ms : undefined;
  }, [startedAt]);
  const historyEnabled = !!organizationId && !!threadId;

  useEffect(() => {
    if (!historyEnabled) return;

    const controller = new AbortController();
    shouldScrollToBottomRef.current = true;

    void loadTracePage({
      organizationId,
      threadId,
      limit: TRACE_PAGE_SIZE,
      signal: controller.signal,
    })
      .then((page) => {
        if (controller.signal.aborted) return;
        setHistory(page.data.slice().reverse());
        setLoaded(true);
        setCursor(page.nextCursor);
        setHasMore(page.hasMore);
        setError(undefined);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof Error ? err.message : "Unable to load the steps.");
      });

    return () => {
      controller.abort();
    };
  }, [historyEnabled, organizationId, threadId]);

  useEffect(() => {
    const container = getTraceScrollContainer(rootRef.current);
    if (!container) return;

    const onScroll = () => {
      const { scrollTop, scrollHeight, clientHeight } = container;
      const distFromBottom = scrollHeight - scrollTop - clientHeight;
      const atBottom = distFromBottom < 96;
      const shouldShow = distFromBottom > 150;

      isAtBottomRef.current = atBottom;
      setShowScrollBottom((prev) => (prev !== shouldShow ? shouldShow : prev));
      shouldScrollToBottomRef.current = atBottom;
      if (atBottom) setNewTraceCount(0);

      if (!historyEnabled || loadingMore || !hasMore || !cursor) return;
      if (container.scrollTop > TOP_LOAD_THRESHOLD) return;

      pendingPrependRef.current = {
        scrollHeight: container.scrollHeight,
        scrollTop: container.scrollTop,
      };
      setLoadingMore(true);

      void loadTracePage({
        organizationId,
        threadId,
        cursor,
        limit: TRACE_PAGE_SIZE,
      })
      .then((page) => {
        setHistory((current) => [...page.data.slice().reverse(), ...current]);
        setCursor(page.nextCursor);
        setHasMore(page.hasMore);
      })
        .catch((err) => {
          setError(err instanceof Error ? err.message : "Unable to load older steps.");
        })
        .finally(() => {
          setLoadingMore(false);
        });
    };

    container.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      container.removeEventListener("scroll", onScroll);
    };
  }, [cursor, hasMore, historyEnabled, loadingMore, organizationId, threadId]);

  useEffect(() => {
    const container = getTraceScrollContainer(rootRef.current);
    if (!historyEnabled || loadingMore || autoFillRef.current) return;
    if (!container || history.length === 0 || !hasMore || !cursor) return;
    if (container.scrollHeight > container.clientHeight + 1) return;

    autoFillRef.current = true;
    let cancelled = false;

    void loadTracePage({
      organizationId,
      threadId,
      cursor,
      limit: TRACE_PAGE_SIZE,
    })
      .then((page) => {
        if (cancelled) return;
        setHistory((current) => [...page.data.slice().reverse(), ...current]);
        setCursor(page.nextCursor);
        setHasMore(page.hasMore);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : "Unable to load older steps.");
      })
      .finally(() => {
        autoFillRef.current = false;
      });

    return () => {
      cancelled = true;
    };
  }, [cursor, hasMore, history.length, historyEnabled, loadingMore, organizationId, threadId]);

  useLayoutEffect(() => {
    if (pendingPrependRef.current) {
      const { scrollHeight, scrollTop } = pendingPrependRef.current;
      pendingPrependRef.current = null;
      const frame = requestAnimationFrame(() => {
        const container = getTraceScrollContainer(rootRef.current);
        if (!container) return;
        if (shouldScrollToBottomRef.current) {
          scrollContainerToBottom(container);
          return;
        }
        container.scrollTop = scrollTop + (container.scrollHeight - scrollHeight);
      });
      return () => cancelAnimationFrame(frame);
    }

    if (shouldScrollToBottomRef.current) {
      const frame = requestAnimationFrame(() => {
        const container = getTraceScrollContainer(rootRef.current);
        if (!container) return;
        scrollContainerToBottom(container);
      });
      return () => cancelAnimationFrame(frame);
    }
  }, [history, liveSteps]);

  useEffect(() => {
    let nextNewTraceCount: SetStateAction<number> | undefined;
    const nextCount = liveSteps.length;
    const last = liveSteps.at(-1);
    const nextSignal = nextCount ? `${last?.id ?? ""}:${last?.status ?? ""}:${last?.title ?? ""}:${last?.detail ?? ""}` : "";
    const prevCount = prevLiveStepsCountRef.current;
    const prevSignal = prevLiveSignalRef.current;

    prevLiveStepsCountRef.current = nextCount;
    prevLiveSignalRef.current = nextSignal;

    if (nextCount === 0) {
      nextNewTraceCount = 0;
    } else if (nextSignal === prevSignal && nextCount === prevCount) {
      nextNewTraceCount = undefined;
    } else if (isAtBottomRef.current && autoScroll) {
      shouldScrollToBottomRef.current = true;
      nextNewTraceCount = 0;
    } else if (nextCount > prevCount) {
      shouldScrollToBottomRef.current = false;
      nextNewTraceCount = (count) => count + (nextCount - prevCount);
    }

    if (nextNewTraceCount === undefined) return;
    const frame = requestAnimationFrame(() => {
      const container = getTraceScrollContainer(rootRef.current);
      // Nothing is out of sight when all steps fit.
      const allInView = !!container && container.scrollHeight <= container.clientHeight + 1;
      setNewTraceCount(allInView ? 0 : nextNewTraceCount);
    });
    return () => cancelAnimationFrame(frame);
  }, [autoScroll, liveSteps]);

  const traceRows = useMemo(() => {
    const historySteps = historyEnabled
      ? history.flatMap((entry) => {
          return buildHistoricalTraceSteps({
            conversationName,
            conversationType,
            members,
            run: entry.run,
            steps: entry.steps,
            message: entry.message,
            organizationId,
          });
        })
      : [];

    // Deduplicate any overlapping steps by ID
    const historyStepIds = new Set(historySteps.map((step) => step.id));
    const uniqueLiveSteps = liveSteps.filter((step) => !historyStepIds.has(step.id));

    const grouped = groupTraceSteps([...historySteps, ...uniqueLiveSteps]);
    const lastToolGroup = grouped.findLast((step) => step.aggregatedOperations?.length);
    return grouped.map((step) => ({ step, autoOpen: step === lastToolGroup }));
  }, [
    conversationName,
    conversationType,
    history,
    historyEnabled,
    liveSteps,
    members,
    organizationId,
  ]);

  const scrollToBottom = () => {
    shouldScrollToBottomRef.current = true;
    isAtBottomRef.current = true;
    setNewTraceCount(0);
    const container = getTraceScrollContainer(rootRef.current);
    container?.scrollTo({ top: Math.max(0, container.scrollHeight - container.clientHeight), behavior: "smooth" });
  };
  const traceList = (
    <>
      <div ref={rootRef} className="relative min-h-0">
        {loadingMore ? (
          <div role="status" className="sticky top-0 z-10 flex items-center gap-2 bg-card pb-2 text-label text-faint">
            <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden="true" />
            Loading older steps…
          </div>
        ) : null}
        {traceRows.map(({ step, autoOpen }, index) => (
          <TraceStep
            key={step.id}
            step={step}
            isLast={index === traceRows.length - 1 && startedAtMs === undefined}
            autoOpen={autoOpen}
          />
        ))}
        {startedAtMs !== undefined ? (
          <div className="animate-in">
            <TraceRow marker={<Loader2 className="mt-2 size-4.5 text-mute motion-safe:animate-spin" aria-hidden="true" />}>
              <p className="trace-step-text text-sub leading-snug font-bold tabular-nums">
                <ElapsedBadge startedAtMs={startedAtMs} />
              </p>
            </TraceRow>
          </div>
        ) : null}
        {error ? <p role="alert" className="text-small text-bad-ink">{withSettingsLinks(error)}</p> : null}
        <div className="h-px w-full" aria-hidden />
      </div>
      {newTraceCount > 0 || showScrollBottom ? (
        <div className="pointer-events-none sticky bottom-3 z-20 flex justify-center">
          <Button kind="soft" size="sm" onClick={scrollToBottom} className="pointer-events-auto animate-in shadow-card">
            <ArrowDown aria-hidden="true" />
            {newTraceCount === 0 ? "Back to bottom" : newTraceCount === 1 ? "1 new step" : `${newTraceCount} new steps`}
          </Button>
        </div>
      ) : null}
    </>
  );

  if (traceRows.length > 0 || startedAtMs !== undefined) {
    return <div className="flex flex-col gap-4">{traceList}</div>;
  }

  if (loadingMore || (historyEnabled && !loaded && !error)) {
    return <Loading label="Loading steps…" />;
  }

  return <TraceEmpty label={error ?? "No steps yet."} detail="What the agent thinks and does shows here while it works." />;
}

async function loadTracePage(input: {
  organizationId: string;
  threadId: string;
  cursor?: string;
  limit: number;
  signal?: AbortSignal;
}) {
  const params = new URLSearchParams({
    organizationId: input.organizationId,
    limit: String(input.limit),
  });
  if (input.cursor) params.set("cursor", input.cursor);

  const body = await clientFetchJson<unknown>(
    `/api/conversations/${encodeURIComponent(input.threadId)}/traces?${params.toString()}`,
    { signal: input.signal },
    "Unable to load the steps.",
  );

  const parsed = RunTraceListResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new Error("The steps came back in an unknown form.");
  }

  return parsed.data;
}
