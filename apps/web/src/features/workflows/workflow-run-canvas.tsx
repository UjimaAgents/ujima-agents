"use client";

import "@xyflow/react/dist/style.css";
import { useMemo, useState, type CSSProperties } from "react";
import { Controls, MiniMap, ReactFlow } from "@xyflow/react";
import { latestNodeRuns, normalizeWorkflowGraph } from "@ujima/shared";
import { CONTROLS_CLASS, FLOW_THEME, workflowNodeTypes } from "./nodes";
import { graphToFlow, stackNodes } from "./graph-flow";
import type { WorkflowRunDetail } from "./use-workflows";

/** The steps of one run, each with its state. Read only. On a phone it is as high as its rows. */
export function WorkflowRunCanvas({ detail, className }: { detail: WorkflowRunDetail; className: string }) {
  // On a touch screen a drag scrolls the page, not the graph.
  const [touch] = useState(() => typeof window !== "undefined" && window.matchMedia("(pointer: coarse)").matches);
  const { nodes, edges } = useMemo(() => {
    const graph = normalizeWorkflowGraph(JSON.parse(detail.run.graphSnapshot));
    const { flowNodes, flowEdges } = graphToFlow(stackNodes(graph.nodes, graph.edges), graph.edges);
    const latest = latestNodeRuns(detail.nodeRuns);
    return {
      nodes: flowNodes.map((n) => ({ ...n, data: { ...n.data, status: latest.get(n.id)?.status ?? ("pending" as const) } })),
      edges: flowEdges.map((edge) =>
        latest.get(edge.source)?.status === "completed" ? { ...edge, style: { ...edge.style, stroke: "var(--accent)" } } : edge,
      ),
    };
  }, [detail]);

  const rows = new Set(nodes.map((n) => n.position.y)).size;

  return (
    <div
      style={{ "--rows-height": `${rows * 104 + 32}px` } as CSSProperties}
      className={`h-(--rows-height) shrink-0 overflow-hidden rounded-bubble bg-ground ${className}`}
    >
      <ReactFlow
        style={FLOW_THEME}
        nodes={nodes}
        edges={edges}
        nodeTypes={workflowNodeTypes}
        nodesDraggable={false}
        nodesConnectable={false}
        elementsSelectable={false}
        panOnDrag={!touch}
        preventScrolling={!touch}
        fitView
        fitViewOptions={{ maxZoom: 1, padding: 0.08 }}
        minZoom={0.2}
        maxZoom={1.5}
        proOptions={{ hideAttribution: true }}
      >
        <Controls showInteractive={false} className={`${CONTROLS_CLASS} max-md:!hidden`} />
        {nodes.length > 8 ? <MiniMap pannable className="rounded-field max-md:!hidden" /> : null}
      </ReactFlow>
    </div>
  );
}
