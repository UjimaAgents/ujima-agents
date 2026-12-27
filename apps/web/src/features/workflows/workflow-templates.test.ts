import { validateWorkflowGraph } from "@ujima/shared";
import { expect, it } from "vitest";
import { templateGraph, WORKFLOW_TEMPLATES } from "./workflow-templates";

it.each(WORKFLOW_TEMPLATES)("makes a workflow that can be saved: $name", (template) => {
  expect(validateWorkflowGraph(templateGraph(template, "ana"), { agentIds: new Set(["ana"]) }).issues).toEqual([]);
});
