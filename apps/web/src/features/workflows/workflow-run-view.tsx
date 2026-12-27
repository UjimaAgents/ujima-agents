"use client";

import { useEffect, useState } from "react";
import { Card, PageHeader } from "@/components/ui/frame";
import { Chip, Loading } from "@/components/ui/parts";
import { Notice } from "@/components/ui/notice";
import { formatDuration, RUN_STATUS } from "./nodes";
import { useWorkflowRun } from "./use-workflow-run";
import { WorkflowRunCanvas } from "./workflow-run-canvas";
import { failedStepNumber, WorkflowRunControls, WorkflowRunDetails } from "./workflow-run-side-panel";

/** Current time, re-read every second while `active` is true. */
function useTickingNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  return now;
}

export function WorkflowRunView({ runId }: { runId: string }) {
  const { detail, loading, error, busy, act, reload } = useWorkflowRun(runId);
  const ended = detail?.run.status === "completed" || detail?.run.status === "failed";
  const now = useTickingNow(Boolean(detail) && !ended);
  const back = { href: "/workflows/runs", label: "Back to runs" };

  if (!detail) {
    return (
      <Card>
        <PageHeader back={back} title="Run" />
        {loading ? <Loading /> : <Notice kind="bad" title={error ?? "Run not found."} className="mx-6" />}
      </Card>
    );
  }

  const { run } = detail;
  const step = run.status === "paused" ? failedStepNumber(detail) : 0;
  const meta = (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-3 gap-y-1 align-middle">
      <Chip tone={RUN_STATUS[run.status].tone}>
        {RUN_STATUS[run.status].label}
        {step > 0 ? ` at step ${step}` : ""}
      </Chip>
      <span className="text-sub text-mute">
        {[run.input, formatDuration(run.createdAt, ended ? run.updatedAt : now)].filter(Boolean).join(", ")}
      </span>
    </span>
  );

  return (
    <Card>
      <PageHeader
        back={back}
        title={run.name}
        description={meta}
        actions={<WorkflowRunControls status={run.status} busy={busy} onAct={(action) => void act(action)} />}
      />
      <div className="px-3.5 py-1.5 md:hidden">{meta}</div>
      {error ? <Notice kind="bad" title={error} className="mx-3.5 mt-2 md:mx-6" /> : null}
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-3.5 md:flex-row md:overflow-hidden md:px-6 md:pb-5">
        <WorkflowRunCanvas detail={detail} className="max-md:order-2 md:h-auto md:flex-1" />
        <div className="flex flex-col gap-4 max-md:contents md:w-80 md:shrink-0 md:overflow-y-auto xl:w-100">
          <WorkflowRunDetails detail={detail} busy={busy} act={act} reload={reload} />
        </div>
      </div>
    </Card>
  );
}
