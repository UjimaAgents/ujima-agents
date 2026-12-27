"use client";

import Link from "next/link";
import { Trash2 } from "lucide-react";
import type { WorkflowNode, WorkflowNodeKind } from "@ujima/shared";
import { AgentFace } from "@/components/ui/agent-face";
import { Button, IconButton } from "@/components/ui/button";
import { FieldShell, TextArea, TextInput } from "@/components/ui/form-fields";
import { Select, type SelectOption } from "@/components/ui/select";
import { StepFace, stepTitle } from "./nodes";
import type { WorkflowCatalog } from "./use-workflows";

/** What each kind of step is, in one line. */
const STEP_HELP: Record<WorkflowNodeKind, string> = {
  trigger: "the run begins here",
  agent: "an agent does it",
  approval: "the run waits for an OK",
  goal_handoff: "the result becomes a goal",
  skill: "an agent may use this skill",
  tool: "an agent may use this tool",
  output: "it sets the form of a file",
};

interface Props {
  node: WorkflowNode | null;
  /** The place of the step in the run, from 1. Skills and tools have none. */
  number?: number;
  catalog: WorkflowCatalog;
  nodes: WorkflowNode[];
  readOnly?: boolean;
  onChange: (next: WorkflowNode) => void;
  onDelete: () => void;
}

/** Immutably patch a node's config, preserving its discriminated `kind`. */
function patch(node: WorkflowNode, config: Record<string, unknown>): WorkflowNode {
  return { ...node, config: { ...node.config, ...config } } as WorkflowNode;
}

/** A labelled list. A saved value that is no longer offered stays visible. */
function Pick({
  id,
  label,
  hint,
  value,
  options,
  disabled,
  onChange,
}: {
  id: string;
  label: string;
  hint?: React.ReactNode;
  value: string;
  options: SelectOption[];
  disabled?: boolean;
  onChange: (value: string) => void;
}) {
  const missing = value && !options.some((option) => option.value === value);
  return (
    <FieldShell label={label} htmlFor={id} hint={hint}>
      <Select
        id={id}
        ariaLabel={label}
        placeholder="Choose one"
        value={value}
        options={missing ? [...options, { value, label: `${value} (current)` }] : options}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value)}
      />
    </FieldShell>
  );
}

export function NodeInspector({ node, number, catalog, nodes, readOnly, onChange, onDelete }: Props) {
  if (!node) {
    return (
      <p className="m-auto max-w-70 text-center text-sub text-mute">
        Choose a step to change it. Drag from a dot to connect two steps. Skills and tools connect to the side of an agent.
      </p>
    );
  }

  /** One text field bound to a config key. An empty optional value is removed. */
  const text = (key: string, label: string, value: string | undefined, options: { placeholder?: string; rows?: number; hint?: string; optional?: boolean } = {}) => {
    const id = `step-${key}`;
    const Field = options.rows ? TextArea : TextInput;
    return (
      <FieldShell label={label} htmlFor={id} hint={options.hint}>
        <Field
          id={id}
          rows={options.rows}
          value={value ?? ""}
          placeholder={options.placeholder}
          disabled={readOnly}
          className={key === "outputPath" ? "font-mono text-small" : ""}
          onChange={(e: { target: { value: string } }) =>
            onChange(patch(node, { [key]: options.optional ? e.target.value || undefined : e.target.value }))
          }
        />
      </FieldShell>
    );
  };
  const pick = (key: string, label: string, value: string, options: SelectOption[], hint?: React.ReactNode) => (
    <Pick
      id={`step-${key}`}
      label={label}
      hint={hint}
      value={value}
      options={options}
      disabled={readOnly}
      onChange={(next) => onChange(patch(node, { [key]: next || undefined }))}
    />
  );
  const agents = catalog.agents.map((agent, index) => ({
    value: agent.id,
    label: `${agent.name}, ${agent.role.replaceAll("-", " ")}`,
    leading: <AgentFace name={agent.name} index={index} size={24} />,
  }));

  const insert = (token: string) => {
    if (node.kind !== "agent") return;
    onChange(patch(node, { prompt: node.config.prompt ? `${node.config.prompt} ${token}` : token }));
  };
  const tokens = [
    ["Input", "{{input}}"],
    ["This step's file", "{{node.output}}"],
    ["Run ID", "{{workflow_run_id}}"],
    ...nodes.filter((n) => n.id !== node.id && n.kind === "agent").map((n) => [`Result of ${stepTitle(n)}`, `{{nodes.${n.id}.output}}`]),
  ];

  return (
    <>
      <header className="flex items-center gap-3">
        <StepFace node={node} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-section">{stepTitle(node)}</h2>
          <p className="text-sub text-mute">{number ? `Step ${number}, ${STEP_HELP[node.kind]}` : STEP_HELP[node.kind]}</p>
        </div>
        {readOnly ? null : (
          <IconButton label="Delete this step" onClick={onDelete}>
            <Trash2 />
          </IconButton>
        )}
      </header>

      <FieldShell label="Name" htmlFor="step-label">
        <TextInput
          id="step-label"
          value={node.label ?? ""}
          placeholder={stepTitle(node)}
          disabled={readOnly}
          onChange={(e) => onChange({ ...node, label: e.target.value })}
        />
      </FieldShell>

      {node.kind === "trigger"
        ? pick("source", "Started by", node.config.source, [
            { value: "manual", label: "You, by hand" },
            { value: "mention", label: "A @workflow mention" },
            { value: "tool", label: "An agent, with its tool" },
          ])
        : null}

      {node.kind === "agent" ? (
        <>
          {pick("agentId", "Agent", node.config.agentId, agents)}
          <div>
            {text("prompt", "Instructions", node.config.prompt, { rows: 6, placeholder: "Write a short brief for {{input}}." })}
            {readOnly ? null : (
              <div role="group" aria-label="Insert a value from the run" className="mt-2 flex flex-wrap gap-1.5">
                {tokens.map(([label, token]) => (
                  <Button key={token} kind="soft" size="xs" title={token} onClick={() => insert(token!)}>
                    {label}
                  </Button>
                ))}
              </div>
            )}
          </div>
          {text("outputPath", "Output file", node.config.outputPath, {
            placeholder: "docs/{{workflow_run_id}}/brief.md",
            hint: "Where the agent saves its work",
            optional: true,
          })}
        </>
      ) : null}

      {node.kind === "skill" ? (
        catalog.skills.length > 0 ? (
          pick("skillName", "Skill", node.config.skillName, catalog.skills.map((s) => ({ value: s.name, label: s.name })))
        ) : (
          <>
            {text("skillName", "Skill", node.config.skillName, { placeholder: "brief" })}
            <p className="text-sub text-mute">
              No skill is installed yet.{" "}
              <Link href="/settings/organization?tab=plugins" className="font-bold text-accent-ink underline">
                Install skills in Settings
              </Link>
            </p>
          </>
        )
      ) : null}

      {node.kind === "tool"
        ? pick("toolId", "Tool", node.config.toolId, catalog.tools.map((t) => ({ value: t.id, label: `${t.label} (${t.group})` })))
        : null}

      {node.kind === "approval" ? (
        <>
          <Pick
            id="step-approver"
            label="Approver"
            hint="An agent reads the work before it and decides by itself"
            value={node.config.approverAgentId ?? ""}
            options={[{ value: "", label: "You, or another person" }, ...agents]}
            disabled={readOnly}
            onChange={(next) => onChange(patch(node, { approverAgentId: next || undefined }))}
          />
          {text("prompt", "Question", node.config.prompt, { rows: 4, placeholder: "Can engineering start?", optional: true })}
        </>
      ) : null}

      {node.kind === "goal_handoff" ? (
        <>
          {text("titleTemplate", "Goal title", node.config.titleTemplate, { placeholder: "{{input}}" })}
          {pick("tasksFrom", "Tasks from", node.config.tasksFrom, [
            { value: "json", label: "The step before (JSON)" },
            { value: "template", label: "A list you write (JSON)" },
          ])}
          {node.config.tasksFrom === "template"
            ? text("tasksTemplate", "Tasks", node.config.tasksTemplate, { rows: 5, placeholder: '[{"title": "Build sign in"}]', optional: true })
            : null}
        </>
      ) : null}

      {node.kind === "output" ? (
        <>
          {pick("format", "Format", node.config.format, [
            { value: "markdown", label: "Markdown" },
            { value: "text", label: "Plain text" },
            { value: "table", label: "Table (Markdown)" },
            { value: "json", label: "JSON" },
            { value: "csv", label: "CSV" },
          ])}
          {text("instructions", "Format details", node.config.instructions, { rows: 4, placeholder: "A table with columns: Topic, Note", optional: true })}
          {text("outputPath", "Output file", node.config.outputPath, {
            placeholder: "workflows/{{workflow_run_id}}/report.md",
            hint: "Empty means the file of the agent before",
            optional: true,
          })}
        </>
      ) : null}
    </>
  );
}
