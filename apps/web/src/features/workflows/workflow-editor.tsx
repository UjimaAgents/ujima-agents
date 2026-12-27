"use client";

import "@xyflow/react/dist/style.css";
import { useCallback, useEffect, useMemo, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import {
  addEdge,
  Controls,
  MiniMap,
  ReactFlow,
  ReactFlowProvider,
  useEdgesState,
  useNodesState,
  useReactFlow,
  type Connection,
  type Edge,
} from "@xyflow/react";
import type { DragEvent } from "react";
import {
  validateWorkflowGraph,
  type WorkflowNodeKind,
  type WorkflowValidationIssue,
} from "@ujima/shared";
import { Lock } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card, PageHeader } from "@/components/ui/frame";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Chip, Loading } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import {
  CONTROLS_CLASS,
  FLOW_THEME,
  isStep,
  NODE_KINDS,
  PALETTE_KINDS,
  stepTitle,
  useScopeLabel,
  workflowNodeTypes,
  type FlowNode,
} from "./nodes";
import { NodeInspector } from "./node-inspector";
import { edgeLook, flowToGraph, graphToFlow, inferPort, stackNodes } from "./graph-flow";
import { createNode } from "./node-factory";
import { templateGraph, WORKFLOW_TEMPLATES } from "./workflow-templates";
import { useWorkspaceStore } from "@/features/workspace/workspace-store";
import {
  WorkflowApiError,
  createWorkflow,
  getWorkflow,
  getWorkflowCatalog,
  updateWorkflow,
  type WorkflowCatalog,
  type WorkflowInput,
} from "./use-workflows";

function newTriggerGraph(template: (typeof WORKFLOW_TEMPLATES)[number] | undefined) {
  if (template) {
    const agent = useWorkspaceStore.getState().members.find((member) => member.kind === "agent");
    const { nodes, edges } = templateGraph(template, agent?.id ?? "");
    return graphToFlow(nodes, edges);
  }
  return graphToFlow(
    [{ id: "trigger", kind: "trigger", position: { x: 240, y: 40 }, config: { source: "mention" } }],
    [],
  );
}

function snapshot(name: string, description: string, channelId: string | null, nodes: FlowNode[], edges: Edge[]): string {
  return JSON.stringify({ name, description, channelId, ...flowToGraph(nodes, edges) });
}

function WorkflowEditorInner({ workflowId }: { workflowId: string }) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { screenToFlowPosition, fitView } = useReactFlow();
  const scopeLabel = useScopeLabel();
  const isNew = workflowId === "new";
  const template = isNew ? WORKFLOW_TEMPLATES.find((item) => item.id === searchParams.get("template")) : undefined;
  const [channelId, setChannelId] = useState<string | null>(
    isNew ? searchParams.get("channelId") : null,
  );

  const initialFlow = useMemo(
    () => (isNew ? newTriggerGraph(template) : { flowNodes: [] as FlowNode[], flowEdges: [] as Edge[] }),
    [isNew, template],
  );
  const [nodes, setNodes, onNodesChange] = useNodesState<FlowNode>(initialFlow.flowNodes);
  const [edges, setEdges, onEdgesChange] = useEdgesState<Edge>(initialFlow.flowEdges);
  const [name, setName] = useState(template?.name ?? "");
  const [description, setDescription] = useState(template?.description ?? "");
  const [loading, setLoading] = useState(!isNew);
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issues, setIssues] = useState<WorkflowValidationIssue[]>([]);
  const [catalog, setCatalog] = useState<WorkflowCatalog>({ agents: [], tools: [], skills: [] });
  // Shared (org-wide) definitions open locked so they aren't edited by accident.
  const [readOnly, setReadOnly] = useState(false);

  // Unsaved means the saved data differs. React Flow's own state, like sizes and selection, does not count.
  // A new workflow starts from its first graph; after that only "save" and "load" set the baseline.
  const [initialSnapshot, setInitialSnapshot] = useState(() =>
    isNew ? snapshot(name, description, searchParams.get("channelId"), initialFlow.flowNodes, initialFlow.flowEdges) : "",
  );
  const [confirmBackOpen, setConfirmBackOpen] = useState(false);
  const currentSnapshot = useMemo(
    () => snapshot(name, description, channelId, nodes, edges),
    [name, description, channelId, nodes, edges],
  );
  const isDirty = Boolean(initialSnapshot) && currentSnapshot !== initialSnapshot;

  useEffect(() => {
    let cancelled = false;
    getWorkflowCatalog()
      .then((c) => {
        if (cancelled) return;
        setCatalog(c);
        // After a reload the team is not loaded yet when the template is filled in.
        if (template && c.agents[0]) {
          setNodes((current) =>
            current.map((item) => {
              const { node } = item.data;
              return node.kind === "agent" && !node.config.agentId
                ? { ...item, data: { ...item.data, node: { ...node, config: { ...node.config, agentId: c.agents[0].id } } } }
                : item;
            }),
          );
        }
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [setNodes, template]);

  // Auto-hide the "saved" confirmation after a few seconds.
  useEffect(() => {
    if (!saved) return;
    const t = setTimeout(() => setSaved(false), 3000);
    return () => clearTimeout(t);
  }, [saved]);

  // Load an existing definition (the "new" case is seeded as initial state).
  useEffect(() => {
    if (isNew) return;
    let cancelled = false;
    getWorkflow(workflowId)
      .then((def) => {
        if (cancelled) return;
        const { flowNodes, flowEdges } = graphToFlow(def.nodes, def.edges);
        setNodes(flowNodes);
        setEdges(flowEdges);
        setName(def.name);
        setDescription(def.description ?? "");
        setChannelId(def.channelId ?? null);
        setReadOnly(!def.channelId); // org-wide → locked until "Edit"
        setInitialSnapshot(snapshot(def.name, def.description ?? "", def.channelId ?? null, flowNodes, flowEdges));
      })
      .catch((err) => !cancelled && setError(err instanceof Error ? err.message : "Failed to load."))
      .finally(() => !cancelled && setLoading(false));
    return () => {
      cancelled = true;
    };
  }, [workflowId, isNew, setNodes, setEdges]);

  const isValidConnection = useCallback((conn: Connection | Edge) => {
    // capabilities only attach side→side; main flow only top↔bottom
    if (conn.sourceHandle === "cap-out") return conn.targetHandle === "cap-in";
    if (conn.sourceHandle === "main-out") return conn.targetHandle === "main-in";
    return false;
  }, []);

  const onConnect = useCallback(
    (conn: Connection) => {
      const srcKind = nodes.find((n) => n.id === conn.source)?.data.node.kind;
      const port = inferPort(srcKind);
      const edge: Edge = {
        id: `e-${conn.source}-${conn.target}-${Date.now()}`,
        source: conn.source,
        target: conn.target,
        ...edgeLook(port),
      };
      setEdges((eds) => addEdge(edge, eds));
    },
    [nodes, setEdges],
  );

  const addNode = useCallback(
    (kind: WorkflowNodeKind, at?: { x: number; y: number }) => {
      setNodes((ns) => {
        const lowest = ns.reduce<FlowNode | undefined>((low, n) => (low && low.position.y > n.position.y ? low : n), undefined);
        const below = lowest ? { x: lowest.position.x, y: lowest.position.y + 110 } : { x: 240, y: 40 };
        const node = createNode(kind, at ?? below, ns.map((n) => n.id));
        return [...ns, ...graphToFlow([node], []).flowNodes];
      });
      setTimeout(() => fitView({ duration: 250, padding: 0.15, maxZoom: 1 }), 50);
    },
    [setNodes, fitView],
  );

  const onDragOver = useCallback((e: DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
  }, []);

  const onDrop = useCallback(
    (e: DragEvent) => {
      e.preventDefault();
      const kind = e.dataTransfer.getData("application/workflow-node") as WorkflowNodeKind;
      if (kind) addNode(kind, screenToFlowPosition({ x: e.clientX, y: e.clientY }));
    },
    [screenToFlowPosition, addNode],
  );

  const selectedNode = useMemo(() => nodes.find((n) => n.selected)?.data.node ?? null, [nodes]);

  const updateSelected = useCallback(
    (next: FlowNode["data"]["node"]) => {
      setNodes((ns) => ns.map((n) => (n.id === next.id ? { ...n, data: { node: next } } : n)));
    },
    [setNodes],
  );

  const deleteSelected = useCallback(() => {
    setNodes((ns) => {
      const selected = new Set(ns.filter((n) => n.selected).map((n) => n.id));
      setEdges((eds) => eds.filter((e) => !selected.has(e.source) && !selected.has(e.target)));
      return ns.filter((n) => !n.selected);
    });
  }, [setNodes, setEdges]);

  // Graph validation error visualization on nodes
  const errorNodeIds = useMemo(
    () => new Set(issues.map((i) => i.nodeId).filter(Boolean) as string[]),
    [issues],
  );

  const displayNodes = useMemo(
    () =>
      nodes.map((n) => ({
        ...n,
        data: { ...n.data, isError: errorNodeIds.has(n.id) },
      })),
    [nodes, errorNodeIds],
  );

  const handleBack = useCallback(() => {
    if (isDirty) {
      setConfirmBackOpen(true);
    } else {
      router.push("/workflows");
    }
  }, [isDirty, router]);

  const onSave = useCallback(async () => {
    setError(null);
    setIssues([]);
    setSaved(false);
    if (!name.trim()) {
      setError("Give the workflow a name.");
      return false;
    }
    const graph = flowToGraph(nodes, edges);
    const result = validateWorkflowGraph(graph);
    if (!result.ok) {
      setIssues(result.issues);
      return false;
    }
    const input: WorkflowInput = {
      name: name.trim(),
      description: description.trim() || undefined,
      channelId,
      nodes: graph.nodes,
      edges: graph.edges,
    };
    setSaving(true);
    try {
      const savedDef = isNew ? await createWorkflow(input) : await updateWorkflow(workflowId, input);
      setSaved(true);
      setInitialSnapshot(currentSnapshot);
      if (isNew) router.push(`/workflows/${savedDef.id}`);
      router.refresh();
      return true;
    } catch (err) {
      if (err instanceof WorkflowApiError) {
        setError(err.message);
        if (err.issues) setIssues(err.issues);
      } else {
        setError(err instanceof Error ? err.message : "Failed to save.");
      }
      return false;
    } finally {
      setSaving(false);
    }
  }, [name, description, channelId, nodes, edges, isNew, workflowId, router, currentSnapshot]);

  const back = { onClick: handleBack, label: "Back to workflows" };
  if (loading) {
    return (
      <Card>
        <PageHeader back={back} title="Workflow" />
        <Loading />
      </Card>
    );
  }

  const steps = stackNodes(nodes.map((n) => ({ ...n.data.node, position: n.position })), flowToGraph(nodes, edges).edges).filter(isStep);
  // Messages from the check name steps by id and call them nodes.
  const readable = (message: string) =>
    message
      .replace(/"([^"]+)"/g, (quoted, id) => {
        const node = nodes.find((n) => n.id === id);
        return node ? `"${stepTitle(node.data.node)}"` : quoted;
      })
      .replace(/\bnode\b/gi, "step");
  const stepNumber = selectedNode ? steps.findIndex((step) => step.id === selectedNode.id) + 1 : 0;

  const scope =
    !readOnly && channelId ? (
      <Select
        size="sm"
        ariaLabel="Where it can run"
        value={channelId}
        onChange={(e) => setChannelId(e.target.value || null)}
        options={[
          { value: channelId, label: scopeLabel(channelId) },
          { value: "", label: "In all channels" },
        ]}
      />
    ) : (
      <Chip>{scopeLabel(channelId)}</Chip>
    );

  return (
    <Card>
      <PageHeader
        back={back}
        title={
          <input
            aria-label="Workflow name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            disabled={readOnly}
            placeholder="Untitled workflow"
            size={Math.max(name.length, 16)}
            className="max-w-full rounded-field bg-transparent font-black outline-none [field-sizing:content] focus:bg-fill"
          />
        }
        description={isDirty ? "Not saved" : undefined}
        actions={
          <>
            <div className="max-md:hidden">{scope}</div>
            {readOnly ? (
              <Button kind="soft" onClick={() => setReadOnly(false)}>
                Edit
              </Button>
            ) : (
              <Button onClick={() => void onSave()} busy={saving}>
                {isNew ? "Create" : "Save"}
              </Button>
            )}
          </>
        }
      />

      <div className="self-start px-3.5 md:hidden">{scope}</div>
      <div className="flex flex-col gap-2 px-3.5 pt-1 empty:hidden md:px-6">
        {readOnly ? <Notice icon={Lock} title="All channels share this workflow" body="Choose Edit to change it." /> : null}
        {saved ? <Notice title="Workflow saved" /> : null}
        {error && issues.length === 0 ? <Notice kind="bad" title={error} /> : null}
        {issues.length > 0 ? (
          <Notice
            kind="bad"
            title="This workflow cannot be saved yet"
            body={
              <ul className="list-disc pl-4">
                {issues.map((issue, i) => (
                  <li key={i}>{readable(issue.message)}</li>
                ))}
              </ul>
            }
          />
        ) : null}
      </div>

      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-3.5 md:flex-row md:overflow-hidden md:px-6 md:pb-4.5">
        <div
          className="flex h-[70vh] shrink-0 flex-col overflow-hidden rounded-bubble bg-ground md:h-auto md:flex-1"
          onDrop={readOnly ? undefined : onDrop}
          onDragOver={readOnly ? undefined : onDragOver}
        >
          <div className="min-h-0 flex-1">
            <ReactFlow
              style={FLOW_THEME}
              nodes={displayNodes}
              edges={edges}
              onNodesChange={onNodesChange}
              onEdgesChange={onEdgesChange}
              onConnect={onConnect}
              isValidConnection={isValidConnection}
              nodesDraggable={!readOnly}
              nodesConnectable={!readOnly}
              deleteKeyCode={readOnly ? null : ["Backspace", "Delete"]}
              nodeTypes={workflowNodeTypes}
              fitView
              fitViewOptions={{ maxZoom: 1, padding: 0.15 }}
              minZoom={0.2}
              maxZoom={1.5}
              proOptions={{ hideAttribution: true }}
            >
              <Controls className={CONTROLS_CLASS} />
              {nodes.length > 8 ? <MiniMap pannable zoomable className="rounded-field max-md:!hidden" /> : null}
            </ReactFlow>
          </div>
          {readOnly ? null : (
            <div
              role="toolbar"
              aria-label="Add a step"
              className="m-3 flex max-w-[calc(100%-24px)] flex-wrap justify-center gap-0.5 self-center rounded-group bg-card p-1.5 shadow-card"
            >
              {PALETTE_KINDS.map((kind) => {
                const { icon: Icon, label } = NODE_KINDS[kind];
                return (
                  <button
                    key={kind}
                    type="button"
                    draggable
                    onDragStart={(e) => e.dataTransfer.setData("application/workflow-node", kind)}
                    onClick={() => addNode(kind)}
                    className="flex w-16 flex-col items-center gap-1 rounded-field py-2 text-label text-mute hover:bg-fill hover:text-ink"
                  >
                    <Icon className="size-4.5" aria-hidden="true" />
                    {label}
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <section aria-label="Step" className="flex flex-col gap-4 md:w-72 md:shrink-0 md:overflow-y-auto md:px-1 xl:w-90">
          <NodeInspector
            node={selectedNode}
            number={stepNumber}
            catalog={catalog}
            nodes={nodes.map((n) => n.data.node)}
            readOnly={readOnly}
            onChange={updateSelected}
            onDelete={deleteSelected}
          />
        </section>
      </div>

      <Modal
        isOpen={confirmBackOpen}
        onClose={() => setConfirmBackOpen(false)}
        title="Unsaved changes"
        contentClassName="max-w-135"
        footer={
          <>
            <Button kind="ghost" className="mr-auto !text-bad-ink" onClick={() => router.push("/workflows")}>
              Discard changes
            </Button>
            <Button kind="soft" onClick={() => setConfirmBackOpen(false)}>
              Keep editing
            </Button>
            <Button
              busy={saving}
              onClick={async () => {
                setConfirmBackOpen(false);
                if (await onSave()) router.push("/workflows");
              }}
            >
              Save
            </Button>
          </>
        }
      >
        You changed “{name || "Untitled workflow"}”. Without a save, your changes are lost.
      </Modal>
    </Card>
  );
}

export function WorkflowEditor({ workflowId }: { workflowId: string }) {
  return (
    <ReactFlowProvider>
      <WorkflowEditorInner workflowId={workflowId} />
    </ReactFlowProvider>
  );
}
