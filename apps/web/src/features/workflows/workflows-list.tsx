"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { Fragment, useEffect, useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { normalizeWorkflowGraph, type WorkflowDefinition } from "@ujima/shared";
import { AgentFace, PersonFace } from "@/components/ui/agent-face";
import { Button, IconButton } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Card, PageHeader } from "@/components/ui/frame";
import { MenuItem, MoreMenu } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { Chip, Loading, SearchField, Segmented } from "@/components/ui/parts";
import { HistoryButtons } from "@/features/workspace/components/history-buttons";
import { useWorkspaceStore } from "@/features/workspace/workspace-store";
import { stackNodes } from "./graph-flow";
import { isStep, StepFace, useScopeLabel } from "./nodes";
import { WORKFLOW_TEMPLATES } from "./workflow-templates";
import { deleteWorkflow, listWorkflows } from "./use-workflows";

/** The card both lists share: the title, the switch between them and the main action. */
export function WorkflowsFrame({ view, children }: { view: "workflows" | "runs"; children: ReactNode }) {
  const router = useRouter();
  const views = (className: string) => (
    <Segmented
      label="View"
      className={className}
      value={view}
      onChange={(next) => router.push(next === "runs" ? "/workflows/runs" : "/workflows")}
      options={[
        { value: "workflows", label: "Workflows" },
        { value: "runs", label: "Runs" },
      ]}
    />
  );
  return (
    <Card>
      <PageHeader
        leading={<HistoryButtons />}
        title="Workflows"
        description="Work that always follows the same steps"
        actions={
          <>
            {views("max-md:hidden")}
            <Button href="/workflows/new" className="max-md:hidden">
              <Plus aria-hidden="true" />
              New workflow
            </Button>
            <IconButton label="New workflow" href="/workflows/new" className="md:hidden">
              <Plus />
            </IconButton>
          </>
        }
      />
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-3.5 md:px-6 md:pb-6">
        {views("shrink-0 md:hidden")}
        {children}
      </div>
    </Card>
  );
}

/** The steps of a workflow as a row of small faces. */
function StepChain({ workflow }: { workflow: WorkflowDefinition }) {
  const graph = normalizeWorkflowGraph(workflow);
  const steps = stackNodes(graph.nodes, graph.edges).filter(isStep);
  return (
    <span aria-hidden="true" className="flex max-w-full flex-wrap items-center gap-y-1">
      {steps.map((node, index) => (
        <Fragment key={node.id}>
          {index > 0 ? <span className="h-0.5 w-3 bg-line" /> : null}
          <StepFace node={node} size={30} />
        </Fragment>
      ))}
    </span>
  );
}

/** Workflows that are ready to use. Each opens filled in, so Create is the only step. */
function ReadyMade({ templates }: { templates: typeof WORKFLOW_TEMPLATES }) {
  return (
    <section aria-label="Ready-made workflows" className="shrink-0">
      <h2 className="mb-2.5 text-label text-mute">Ready to use</h2>
      <div className="grid gap-3 md:grid-cols-3">
        {templates.map((template) => (
          <Link
            key={template.id}
            href={`/workflows/new?template=${template.id}`}
            className="rounded-bubble border border-line px-4.5 py-4 hover:bg-fill"
          >
            <strong className="block">{template.name}</strong>
            <span className="text-small text-mute">{template.description}</span>
          </Link>
        ))}
      </div>
    </section>
  );
}

export function WorkflowsList() {
  const [workflows, setWorkflows] = useState<WorkflowDefinition[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [targetDeleteId, setTargetDeleteId] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState("");
  const scopeLabel = useScopeLabel();
  const agents = useWorkspaceStore((state) => state.members).filter((member) => member.kind === "agent");
  const you = useWorkspaceStore((state) => state.members).find((member) => member.kind !== "agent");

  useEffect(() => {
    let cancelled = false;
    listWorkflows()
      .then((items) => !cancelled && setWorkflows(items))
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : "Failed to load."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, []);

  const query = searchQuery.trim().toLowerCase();
  const shown = workflows.filter((w) => w.name.toLowerCase().includes(query) || w.description?.toLowerCase().includes(query));
  const unused = WORKFLOW_TEMPLATES.filter((template) => !workflows.some((workflow) => workflow.name === template.name));
  const target = workflows.find((w) => w.id === targetDeleteId);

  async function confirmDelete() {
    if (!targetDeleteId) return;
    const id = targetDeleteId;
    setTargetDeleteId(null);
    setDeletingId(id);
    try {
      await deleteWorkflow(id);
      setWorkflows((ws) => ws.filter((w) => w.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete.");
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <WorkflowsFrame view="workflows">
      {workflows.length > 0 ? (
        <SearchField placeholder="Find a workflow" value={searchQuery} onChange={setSearchQuery} className="shrink-0" />
      ) : null}
      {error ? <Notice kind="bad" title={error} /> : null}

      {loading ? (
        <Loading />
      ) : workflows.length === 0 ? (
        <EmptyState
          picture={
            <>
              {agents[0] ? <AgentFace name={agents[0].name} index={0} size={62} /> : null}
              {you ? <PersonFace name={you.name} size={72} /> : null}
              {agents[1] ? <AgentFace name={agents[1].name} index={1} size={72} /> : null}
            </>
          }
          title="No workflows yet"
          description="A workflow is a list of steps. Agents do the work, and it stops when it needs your OK. Open Work in a channel to run one."
          action={
            <Button href="/workflows/new">
              <Plus aria-hidden="true" />
              New workflow
            </Button>
          }
        />
      ) : shown.length === 0 ? (
        <p role="status" className="py-12 text-center text-mute">
          No workflow matches “{searchQuery}”.
        </p>
      ) : (
        shown.map((wf) => {
          const count = wf.nodes.filter(isStep).length;
          return (
            <article
              key={wf.id}
              className="flex flex-wrap items-center gap-x-6 gap-y-3 rounded-bubble border border-line px-4.5 py-4 md:px-5"
            >
              <div className="min-w-0 flex-[1_1_300px]">
                <h2 className="text-section break-words">
                  <Link href={`/workflows/${wf.id}`}>{wf.name}</Link>
                </h2>
                {wf.description ? <p className="break-words text-mute">{wf.description}</p> : null}
                <p className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-small text-mute">
                  {count > 0 ? <Chip>{count === 1 ? "1 step" : `${count} steps`}</Chip> : null}
                  {scopeLabel(wf.channelId)}
                </p>
              </div>
              <StepChain workflow={wf} />
              <div className="ml-auto flex items-center gap-1.5">
                <Button kind="soft" href={`/workflows/${wf.id}`}>
                  Edit
                </Button>
                <MoreMenu name={wf.name} disabled={deletingId === wf.id}>
                  <MenuItem icon={<Trash2 aria-hidden="true" />} danger onClick={() => setTargetDeleteId(wf.id)}>
                    Delete
                  </MenuItem>
                </MoreMenu>
              </div>
            </article>
          );
        })
      )}

      {!loading && !query && unused.length > 0 ? <ReadyMade templates={unused} /> : null}

      <ConfirmDialog
        isOpen={Boolean(target)}
        onClose={() => setTargetDeleteId(null)}
        onConfirm={confirmDelete}
        title="Delete workflow"
        message={`Delete “${target?.name}”? This cannot be undone.`}
        confirmLabel="Delete workflow"
        danger
      />
    </WorkflowsFrame>
  );
}
