import type { WorkflowEdge, WorkflowNode } from "@ujima/shared";

interface Template {
  id: string;
  name: string;
  description: string;
  /** What the agent does in each step. A later step reads the one before it. */
  steps: string[];
}

export const WORKFLOW_TEMPLATES: readonly Template[] = [
  {
    id: "daily-report",
    name: "Daily report",
    description: "What got done today, what is stuck and what comes next",
    steps: [
      "Look at the work of the last 24 hours: the messages in this channel, the tasks and the changed files. List what got done, what is stuck and what is still open. {{input}}",
      "Write a short daily report from these notes: {{nodes.agent-1.summary}}\n\nUse three parts: Done, Stuck, Next. Keep it under 200 words and use plain language.",
    ],
  },
  {
    id: "review-code",
    name: "Review my code",
    description: "Finds bugs in the latest changes and lists what to fix first",
    steps: [
      "Read the latest code changes in the workspace, committed or not. Look for bugs, missing tests and security problems. Do not change any file. {{input}}",
      "Check each finding against the code and drop the ones that are wrong: {{nodes.agent-1.summary}}\n\nThen list what is left, the most important first, with the file, the problem and the fix.",
    ],
  },
  {
    id: "write-draft",
    name: "Research and write",
    description: "Collects facts about a topic, then writes a first draft",
    steps: [
      "Research this topic and collect the facts that matter, each with its source: {{input}}",
      "Write a clear first draft from this research: {{nodes.agent-1.summary}}\n\nStart with the main point and name the sources at the end.",
    ],
  },
];

/** The steps of a template, all done by one agent. */
export function templateGraph(template: Template, agentId: string): { nodes: WorkflowNode[]; edges: WorkflowEdge[] } {
  const nodes: WorkflowNode[] = [
    { id: "trigger", kind: "trigger", position: { x: 240, y: 40 }, config: { source: "mention" } },
    ...template.steps.map((prompt, index): WorkflowNode => ({
      id: `agent-${index + 1}`,
      kind: "agent",
      position: { x: 240, y: 150 + index * 110 },
      config: { agentId, prompt: prompt.trim(), requiresApproval: false },
    })),
  ];
  const edges = nodes.slice(1).map((node, index): WorkflowEdge => ({
    id: `e-${nodes[index].id}-${node.id}`,
    source: nodes[index].id,
    sourcePort: "main",
    target: node.id,
    targetPort: "main",
  }));
  return { nodes, edges };
}
