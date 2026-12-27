"use client";

import { useRouter } from "next/navigation";
import { ExternalLink } from "lucide-react";
import { IconButton } from "@/components/ui/button";
import { SidePanel } from "@/components/ui/frame";
import { Chip, Loading } from "@/components/ui/parts";
import { Notice } from "@/components/ui/notice";
import { RUN_STATUS } from "./nodes";
import { useWorkflowRun } from "./use-workflow-run";
import { WorkflowRunCanvas } from "./workflow-run-canvas";
import { WorkflowRunControls, WorkflowRunDetails } from "./workflow-run-side-panel";

/** A run beside the conversation, opened from its card: watch it and answer it without leaving. */
export function WorkflowRunDrawer({ runId, onClose }: { runId: string | null; onClose: () => void }) {
  if (!runId) return null;
  return <DrawerBody runId={runId} onClose={onClose} />;
}

function DrawerBody({ runId, onClose }: { runId: string; onClose: () => void }) {
  const router = useRouter();
  const { detail, loading, error, busy, act, reload } = useWorkflowRun(runId);
  const run = detail?.run;

  return (
    <div className="fixed inset-y-0 right-0 z-50 flex xl:py-4 xl:pr-4">
      <SidePanel
        title="Workflow run"
        width="440px"
        onClose={onClose}
        actions={
          <IconButton
            label="Open the full run"
            onClick={() => {
              onClose();
              router.push(`/workflows/runs/${runId}`);
            }}
          >
            <ExternalLink />
          </IconButton>
        }
      >
        {run ? (
          <>
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <strong>{run.name}</strong>
              <Chip tone={RUN_STATUS[run.status].tone}>{RUN_STATUS[run.status].label}</Chip>
              {run.input ? <span className="w-full text-sub break-words text-mute">{run.input}</span> : null}
            </div>
            <div className="flex flex-wrap gap-1.5 empty:hidden">
              <WorkflowRunControls status={run.status} busy={busy} onAct={(action) => void act(action)} />
            </div>
          </>
        ) : null}
        {error ? <Notice kind="bad" title={error} /> : null}
        {detail ? (
          <>
            <WorkflowRunCanvas detail={detail} className="max-md:order-2" />
            <WorkflowRunDetails detail={detail} busy={busy} act={act} reload={reload} />
          </>
        ) : loading ? (
          <Loading />
        ) : null}
      </SidePanel>
    </div>
  );
}
