"use client";

import type { Edge } from "@xyflow/react";
import { WorkflowPortSchema, workflowPortForNodeKind } from "@ujima/shared";
import type {
  WorkflowEdge,
  WorkflowNode,
  WorkflowNodeKind,
  WorkflowPort,
} from "@ujima/shared";
import type { FlowNode } from "./nodes";

/**
 * The edge port is inferred from the *source* node's kind: a skill node always
 * attaches via `ai_skill`, a tool via `ai_tool`, everything else is `main`.
 * This lets the canvas use a single handle per side while still producing the
 * correct typed ports for the backend.
 */
export function inferPort(sourceKind: WorkflowNodeKind | undefined): WorkflowPort {
  return workflowPortForNodeKind(sourceKind);
}

/** How an edge is drawn and which handles it joins. */
export function edgeLook(port: WorkflowPort): Partial<Edge> {
  const main = port === "main";
  return {
    sourceHandle: main ? "main-out" : "cap-out",
    targetHandle: main ? "main-in" : "cap-in",
    style: main ? { strokeWidth: 3 } : { strokeWidth: 2, strokeDasharray: "4 4" },
    data: { port },
  };
}

/**
 * Lays the main flow out from top to bottom, with skills and tools beside their agent.
 * For graphs that are only read: the saved positions do not change.
 */
export function stackNodes(nodes: WorkflowNode[], edges: WorkflowEdge[]): WorkflowNode[] {
  const kind = new Map(nodes.map((node) => [node.id, node.kind] as const));
  const main = edges.filter((edge) => workflowPortForNodeKind(kind.get(edge.source)) === "main");
  const depth = new Map(nodes.map((node) => [node.id, 0]));
  // As many passes as there are nodes settle the longest path, and end on a loop too.
  nodes.forEach(() =>
    main.forEach((edge) => depth.set(edge.target, Math.max(depth.get(edge.target) ?? 0, (depth.get(edge.source) ?? 0) + 1))),
  );
  const used = new Map<number, number>();
  const isMain = (node: WorkflowNode) => workflowPortForNodeKind(node.kind) === "main";
  return [...nodes].sort((a, b) => Number(isMain(b)) - Number(isMain(a))).map((node) => {
    const anchor = isMain(node) ? node.id : (edges.find((edge) => edge.source === node.id)?.target ?? node.id);
    const row = depth.get(anchor) ?? 0;
    const column = used.get(row) ?? 0;
    used.set(row, column + 1);
    return { ...node, position: { x: column * 340, y: row * 104 } };
  }).sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);
}

export function graphToFlow(
  nodes: WorkflowNode[],
  edges: WorkflowEdge[],
): { flowNodes: FlowNode[]; flowEdges: Edge[] } {
  // Keep the editor projection draft-safe. New skill/tool nodes intentionally
  // start unconfigured; strict schema validation belongs to save/API/runtime.
  const nodeKinds = new Map(nodes.map((node) => [node.id, node.kind] as const));
  const normalizedEdges = edges.map((edge) => {
    const targetPort = WorkflowPortSchema.safeParse(edge.targetPort).success
      ? edge.targetPort
      : undefined;
    const sourcePort = WorkflowPortSchema.safeParse(edge.sourcePort).success
      ? edge.sourcePort
      : undefined;
    const port = targetPort ?? sourcePort ?? workflowPortForNodeKind(nodeKinds.get(edge.source));
    return {
      ...edge,
      sourcePort: port,
      targetPort: port,
    };
  });
  const flowNodes: FlowNode[] = nodes.map((node) => ({
    id: node.id,
    type: "workflow",
    position: node.position,
    data: { node },
  }));
  const flowEdges: Edge[] = normalizedEdges.map((edge) => {
    const port = edge.targetPort;
    return { id: edge.id, source: edge.source, target: edge.target, ...edgeLook(port) } as Edge;
  });
  return { flowNodes, flowEdges };
}

export function flowToGraph(
  flowNodes: FlowNode[],
  flowEdges: Edge[],
): { nodes: WorkflowNode[]; edges: WorkflowEdge[] } {
  const kindById = new Map(flowNodes.map((n) => [n.id, n.data.node.kind] as const));
  const nodes: WorkflowNode[] = flowNodes.map((fn) => ({
    ...fn.data.node,
    position: { x: Math.round(fn.position.x), y: Math.round(fn.position.y) },
  }));
  const edges: WorkflowEdge[] = flowEdges.map((fe) => {
    const port = inferPort(kindById.get(fe.source));
    return {
      id: fe.id,
      source: fe.source,
      sourcePort: port,
      target: fe.target,
      targetPort: port,
    };
  });
  return { nodes, edges };
}
