"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { Play, Plus } from "lucide-react";
import type { WorkflowDefinition } from "@ujima/shared";
import { Button, IconButton } from "@/components/ui/button";
import { FieldShell, TextArea } from "@/components/ui/form-fields";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Loading } from "@/components/ui/parts";
import { listWorkflows, runWorkflow } from "./use-workflows";

interface Props {
  channelId: string;
  threadId: string;
}

/** The block "Workflows in this channel" of the Work panel. */
export function ChannelWorkflowsTab({ channelId, threadId }: Props) {
  const router = useRouter();
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [runningId, setRunningId] = useState<string | null>(null);
  const [runModalWf, setRunModalWf] = useState<WorkflowDefinition | null>(null);
  const [runInput, setRunInput] = useState("");

  useEffect(() => {
    let cancelled = false;
    listWorkflows(channelId)
      .then((items) => !cancelled && setWorkflows(items))
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : "Failed to load."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [channelId]);

  async function executeRun() {
    if (!runModalWf) return;
    const wf = runModalWf;
    setRunModalWf(null);
    setRunningId(wf.id);
    setError(null);
    try {
      const { workflow_run_id } = await runWorkflow(wf.id, runInput, channelId, threadId);
      router.push(`/workflows/runs/${workflow_run_id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start workflow.");
    } finally {
      setRunningId(null);
    }
  }

  return (
    <section aria-label="Workflows in this channel" className="flex flex-col gap-1">
      <header className="flex items-center justify-between gap-2 text-mute">
        <h2 className="text-small">Workflows in this channel</h2>
        <IconButton label="New workflow" size="sm" href={`/workflows/new?channelId=${encodeURIComponent(channelId)}`}>
          <Plus />
        </IconButton>
      </header>
      {error ? <Notice kind="bad" title={error} /> : null}
      {loading ? (
        <Loading />
      ) : workflows.length === 0 ? (
        <p className="text-sub text-mute">No workflows yet.</p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {workflows.map((wf) => (
            <li key={wf.id} className="flex items-center gap-3">
              <Link href={`/workflows/${wf.id}`} title={wf.description} className="min-w-0 flex-1 font-bold break-words">
                {wf.name}
              </Link>
              <Button
                kind="soft"
                size="xs"
                aria-label={`Run ${wf.name}`}
                busy={runningId === wf.id}
                onClick={() => {
                  setRunModalWf(wf);
                  setRunInput("");
                }}
              >
                <Play aria-hidden="true" />
                Run
              </Button>
            </li>
          ))}
        </ul>
      )}

      <Modal
        isOpen={Boolean(runModalWf)}
        onClose={() => setRunModalWf(null)}
        title={`Run ${runModalWf?.name}`}
        contentClassName="max-w-135"
        footer={
          <>
            <Button kind="soft" onClick={() => setRunModalWf(null)}>
              Cancel
            </Button>
            <Button onClick={() => void executeRun()}>
              <Play aria-hidden="true" />
              Start run
            </Button>
          </>
        }
      >
        <FieldShell label="Input" htmlFor="workflow-run-input" hint="Every step can read this text">
          <TextArea id="workflow-run-input" rows={4} value={runInput} onChange={(e) => setRunInput(e.target.value)} />
        </FieldShell>
      </Modal>
    </section>
  );
}
