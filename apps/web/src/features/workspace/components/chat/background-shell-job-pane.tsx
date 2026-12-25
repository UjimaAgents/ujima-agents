"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Square } from "lucide-react";
import type { ShellJobDetail } from "@ujima/api-schema";
import { Button } from "@/components/ui/button";
import { ToolPane } from "./primitives";
import { usePolling } from "@/hooks/use-polling";
import { clientFetchJson, clientFetchVoid } from "@/lib/client-api";

const POLL_MS = 700;

function combineStreams(stdout: string, stderr: string): string {
  const parts: string[] = [];
  if (stdout.trim()) parts.push(stdout.trimEnd());
  if (stderr.trim()) parts.push(`stderr:\n${stderr.trimEnd()}`);
  return parts.join("\n\n").trim();
}

export function BackgroundShellJobPane({
  className = "",
  cwd,
  commandLine,
  runId,
  jobId,
  organizationId,
}: {
  className?: string;
  cwd: string;
  commandLine: string;
  runId: string;
  jobId: string;
  organizationId: string;
}) {
  const [snapshot, setSnapshot] = useState<ShellJobDetail | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [stopping, setStopping] = useState(false);
  const bottomRef = useRef<HTMLDivElement>(null);

  const fetchSnapshot = useCallback(async () => {
    const qs = new URLSearchParams({ organizationId });
    return clientFetchJson<ShellJobDetail>(
      `/api/runs/${encodeURIComponent(runId)}/jobs/${encodeURIComponent(jobId)}?${qs.toString()}`,
      { method: "GET", credentials: "include" },
      "Failed to load job output.",
    );
  }, [organizationId, runId, jobId]);

  const load = useCallback(async () => {
    try {
      setLoadError(null);
      setSnapshot(await fetchSnapshot());
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Failed to load job output");
    }
  }, [fetchSnapshot]);

  useEffect(() => {
    queueMicrotask(() => void load());
  }, [load]);
  usePolling(load, {
    intervalMs: POLL_MS,
    enabled: snapshot?.status === "running",
    immediate: false,
  });

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: "end" });
  }, [snapshot?.stdout, snapshot?.stderr, snapshot?.status]);

  const combined =
    snapshot != null ? combineStreams(snapshot.stdout, snapshot.stderr) : "";

  const handleStop = async () => {
    setStopping(true);
    setLoadError(null);
    try {
      await clientFetchVoid(
        `/api/runs/${encodeURIComponent(runId)}/jobs/${encodeURIComponent(jobId)}/terminate`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId }),
        },
        "Stop failed.",
      );
      try {
        const next = await fetchSnapshot();
        setSnapshot(next);
      } catch {
        setSnapshot((prev: ShellJobDetail | null) =>
          prev
            ? {...prev, status: "exited"}
            : {
                id: jobId,
                status: "exited",
                cwd,
                commandLine,
                stdout: "",
                stderr: "",
              },
        );
      }
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : "Stop failed");
    } finally {
      setStopping(false);
    }
  };

  const showRunning = snapshot?.status === "running";
  const exited =
    snapshot?.status === "exited" ? (snapshot.exitCode != null ? `Finished (exit ${snapshot.exitCode})` : "Finished") : null;
  const output =
    loadError || combined || (showRunning ? "Waiting for output…" : exited);

  return (
    <ToolPane
      className={className}
      storageKey={`bgshell:${jobId}`}
      tone={snapshot?.status === "error" || loadError ? "error" : "default"}
      title={`$ ${commandLine}`}
      meta={cwd}
      footer={
        showRunning ? (
          <Button kind="card" size="sm" busy={stopping} onClick={() => void handleStop()} className="w-full">
            <Square className="fill-current" aria-hidden />
            Stop
          </Button>
        ) : null
      }
    >
      {output || snapshot?.error ? (
        <>
          {output}
          {snapshot?.error ? <div className="mt-2 border-t border-line pt-2 text-bad-ink">{snapshot.error}</div> : null}
          <div ref={bottomRef} className="h-px w-full shrink-0" aria-hidden />
        </>
      ) : null}
    </ToolPane>
  );
}
