"use client";

import { Handle, Position, type Node, type NodeProps } from "@xyflow/react";
import { Check, FileText, Flag, Play, Shield, Sparkles, User, Wrench, type LucideIcon } from "lucide-react";
import type { CSSProperties } from "react";
import type { WorkflowNode, WorkflowNodeKind, WorkflowNodeRunStatus, WorkflowRun } from "@ujima/shared";
import { MemberFace, type FaceState } from "@/components/ui/agent-face";
import { Chip } from "@/components/ui/parts";
import { useWorkspaceStore } from "@/features/workspace/workspace-store";

export type FlowNodeData = { node: WorkflowNode; status?: WorkflowNodeRunStatus; isError?: boolean };
export type FlowNode = Node<FlowNodeData, "workflow">;

export const RUN_STATUS: Record<WorkflowRun["status"], { label: string; tone: "neutral" | "you" | "good" | "bad" }> = {
  running: { label: "Running", tone: "neutral" },
  awaiting_approval: { label: "Waits for you", tone: "you" },
  paused: { label: "Failed", tone: "bad" },
  completed: { label: "Finished", tone: "good" },
  failed: { label: "Failed", tone: "bad" },
};

export const NODE_KINDS: Record<WorkflowNodeKind, { icon: LucideIcon; label: string }> = {
  agent: { icon: User, label: "Agent" },
  approval: { icon: Shield, label: "Approval" },
  skill: { icon: Sparkles, label: "Skill" },
  tool: { icon: Wrench, label: "Tool" },
  output: { icon: FileText, label: "File" },
  goal_handoff: { icon: Flag, label: "Goal" },
  trigger: { icon: Play, label: "Start" },
};

/** The order of the bar that adds a step. */
export const PALETTE_KINDS = Object.keys(NODE_KINDS) as WorkflowNodeKind[];

/** Skills and tools hang on an agent. Everything else is a step of its own. */
export const isStep = (node: WorkflowNode) => node.kind !== "skill" && node.kind !== "tool";

export const stepTitle = (node: WorkflowNode) => node.label?.trim() || NODE_KINDS[node.kind].label;

/** React Flow takes its colors from these, so it follows the theme. */
export const FLOW_THEME = {
  "--xy-background-color": "var(--ground)",
  "--xy-edge-stroke": "var(--fill-strong)",
  "--xy-edge-stroke-selected": "var(--accent)",
  "--xy-connectionline-stroke": "var(--accent)",
  "--xy-controls-button-background-color": "var(--card)",
  "--xy-controls-button-background-color-hover": "var(--fill)",
  "--xy-controls-button-color": "var(--mute)",
  "--xy-controls-button-color-hover": "var(--ink)",
  "--xy-controls-button-border-color": "transparent",
  "--xy-minimap-background-color": "var(--card)",
  "--xy-minimap-mask-background-color": "color-mix(in srgb, var(--ground) 70%, transparent)",
  "--xy-minimap-node-background-color": "var(--fill-strong)",
} as CSSProperties;

export const CONTROLS_CLASS = "overflow-hidden rounded-[18px] !shadow-card [&_button]:size-10";

export function formatDuration(from?: string | null, to?: string | number | null): string {
  if (!from || !to) return "";
  const seconds = Math.round((new Date(to).getTime() - new Date(from).getTime()) / 1000);
  if (!Number.isFinite(seconds) || seconds <= 0) return "";
  if (seconds < 60) return `${seconds} s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return `${Math.floor(seconds / 3600)} h ${Math.floor((seconds % 3600) / 60)} min`;
}

/** Where a workflow can be run, in words. */
export function useScopeLabel(): (channelId: string | null | undefined) => string {
  const channels = useWorkspaceStore((state) => state.channels);
  return (channelId) => {
    if (!channelId) return "In all channels";
    const channel = channels.find((item) => item.id === channelId);
    return channel ? `In #${channel.name}` : "In one channel";
  };
}

/** The agent or person who does a step, or an icon for steps nobody does. */
export function StepFace({ node, size = 44, state }: { node: WorkflowNode; size?: number; state?: FaceState }) {
  const members = useWorkspaceStore((s) => s.members);
  const agentId = node.kind === "agent" ? node.config.agentId : node.kind === "approval" ? node.config.approverAgentId : "";
  const people = members.filter((member) => member.kind !== "agent");
  const member = agentId
    ? members.find((item) => item.id === agentId)
    : node.kind === "approval" && people.length === 1
      ? people[0]
      : undefined;
  if (member) return <MemberFace member={member} members={members} size={size} state={state} />;
  const Icon = NODE_KINDS[node.kind].icon;
  return (
    <span
      style={{ width: size, height: size, borderRadius: Math.round(size / 3) }}
      className="flex shrink-0 items-center justify-center bg-fill text-mute"
    >
      <Icon className="size-[45%]" aria-hidden="true" />
    </span>
  );
}

function useStepLine(node: WorkflowNode): string {
  const members = useWorkspaceStore((s) => s.members);
  const nameOf = (id: string) => members.find((member) => member.id === id)?.name ?? id;
  switch (node.kind) {
    case "agent":
      return node.config.agentId ? nameOf(node.config.agentId) : "No agent yet";
    case "approval":
      return node.config.approverAgentId ? nameOf(node.config.approverAgentId) : "You";
    case "skill":
      return node.config.skillName || "No skill yet";
    case "tool":
      return node.config.toolId || "No tool yet";
    case "goal_handoff":
      return "Creates a goal";
    case "output":
      return node.config.outputPath ? `Saves ${node.config.outputPath.split("/").pop()}` : "Saves a file";
    case "trigger":
      return { manual: "You start it", mention: "A @workflow mention", tool: "An agent starts it" }[node.config.source];
  }
}

const STATUS_MARK: Partial<Record<WorkflowNodeRunStatus, React.ReactNode>> = {
  completed: <Check role="img" aria-label="Finished" className="size-5 shrink-0 text-good-ink" />,
  running: <Chip>Working</Chip>,
  awaiting_approval: <Chip tone="you">Your turn</Chip>,
  failed: <Chip tone="bad">Failed</Chip>,
  skipped: <Chip>Skipped</Chip>,
};

const HANDLE = "!size-2.5 !border-2 !border-card !bg-faint";

export function WorkflowFlowNode({ data, selected, isConnectable }: NodeProps<FlowNode>) {
  const { node, status, isError } = data;
  const line = useStepLine(node);
  const waiting = status === "pending" || status === "skipped";
  const ring =
    isError || status === "failed"
      ? "inset-ring-[2.5px] inset-ring-bad-ink"
      : selected || status === "awaiting_approval"
        ? "inset-ring-[2.5px] inset-ring-accent"
        : "inset-ring-1 inset-ring-line";
  // Hidden handles still anchor the lines in a graph that cannot be edited.
  const handle = `${HANDLE} ${isConnectable ? "" : "!opacity-0"}`;

  return (
    <div className={`relative flex ${isConnectable ? "w-65" : "w-80"} items-center gap-3 rounded-3xl px-3.5 py-3 ${waiting ? "bg-soft text-mute" : "bg-card text-ink"} ${ring}`}>
      {isStep(node) && node.kind !== "trigger" ? <Handle id="main-in" type="target" position={Position.Top} className={handle} /> : null}
      {node.kind === "agent" ? <Handle id="cap-in" type="target" position={Position.Right} className={handle} /> : null}
      {!isStep(node) ? <Handle id="cap-out" type="source" position={Position.Left} className={handle} /> : null}
      <span className={waiting ? "opacity-60" : ""}>
        <StepFace node={node} state={status === "running" ? "working" : status === "awaiting_approval" ? "waiting" : "idle"} />
      </span>
      <span className="min-w-0 flex-1 text-left">
        <span className="line-clamp-2 leading-5 font-extrabold break-words">{stepTitle(node)}</span>
        <span className="block truncate text-sub text-mute">{line}</span>
      </span>
      {isError ? <Chip tone="bad">Fix</Chip> : status ? STATUS_MARK[status] : null}
      {isStep(node) ? <Handle id="main-out" type="source" position={Position.Bottom} className={handle} /> : null}
    </div>
  );
}

export const workflowNodeTypes = { workflow: WorkflowFlowNode };
