"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ChevronRight, Workflow } from "lucide-react";
import type { WorkflowRun } from "@ujima/shared";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { Chip, Group, Loading, Row, SearchField, Segmented, Tile } from "@/components/ui/parts";
import { formatTimestamp } from "@/features/workspace/lib/format-timestamp";
import { formatDuration, RUN_STATUS } from "./nodes";
import { listWorkflowRuns } from "./use-workflows";
import { WorkflowsFrame } from "./workflows-list";

const FILTERS = [
  { value: "all", label: "All" },
  { value: "running", label: "Running" },
  { value: "awaiting_approval", label: "Waits for you" },
  { value: "completed", label: "Finished" },
  { value: "failed", label: "Failed" },
] as const;

export function WorkflowRunsList() {
  const [runs, setRuns] = useState<WorkflowRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const [statusFilter, setStatusFilter] = useState<(typeof FILTERS)[number]["value"]>("all");

  useEffect(() => {
    let cancelled = false;
    listWorkflowRuns()
      .then((items) => !cancelled && setRuns(items))
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : "Failed to load."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const query = searchQuery.trim().toLowerCase();
  // A run that waits after a failed step counts as failed.
  const shown = runs.filter(
    (run) =>
      (statusFilter === "all" || (run.status === "paused" ? "failed" : run.status) === statusFilter) &&
      (run.name.toLowerCase().includes(query) || run.input?.toLowerCase().includes(query)),
  );

  return (
    <WorkflowsFrame view="runs">
      <Segmented label="Filter" options={FILTERS} value={statusFilter} onChange={setStatusFilter} className="shrink-0 self-start max-md:max-w-full max-md:flex-nowrap max-md:overflow-x-auto" />
      <SearchField placeholder="Find a run by workflow or input" value={searchQuery} onChange={setSearchQuery} className="shrink-0" />
      {error ? <Notice kind="bad" title={error} /> : null}

      {loading ? (
        <Loading />
      ) : runs.length === 0 ? (
        <EmptyState icon={Workflow} title="No runs yet" description="Run a workflow from a channel to see it here." />
      ) : shown.length === 0 ? (
        <p role="status" className="py-12 text-center text-mute">
          No run matches your search or filter.
        </p>
      ) : (
        <Group label="Runs" className="shrink-0">
          {shown.map((run) => {
            const ended = run.status === "completed" || run.status === "failed";
            const duration = ended ? formatDuration(run.createdAt, run.updatedAt) : "";
            return (
              <Row
                key={run.id}
                className="relative hover:bg-soft"
                leading={<Tile icon={Workflow} />}
                primary={
                  <Link href={`/workflows/runs/${run.id}`} className="after:absolute after:inset-0">
                    {run.name}
                  </Link>
                }
                secondary={run.input}
                actions={
                  <>
                    <span className="mr-4 text-sub text-mute">
                      {[formatTimestamp(run.updatedAt), duration].filter(Boolean).join(", ")}
                    </span>
                    <Chip tone={RUN_STATUS[run.status].tone}>{RUN_STATUS[run.status].label}</Chip>
                    <ChevronRight className="size-4.5 text-mute" aria-hidden="true" />
                  </>
                }
              />
            );
          })}
        </Group>
      )}
    </WorkflowsFrame>
  );
}
