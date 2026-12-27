"use client";

import { useState } from "react";
import type { McpCatalogTool } from "@ujima/api-schema";
import type { ToolRiskClass } from "@ujima/shared";
import { Select } from "@/components/ui/select";

type Effective = McpCatalogTool["effective"];
export type Permission = "allow" | "require_approval" | "deny";

/** What a tool does, by its risk class. */
export const EFFECT: Record<ToolRiskClass, string> = {
  read: "Reads",
  write: "Changes data",
  destructive: "Deletes data",
};

export const PERMISSIONS: { value: Permission; label: string }[] = [
  { value: "allow", label: "Allow" },
  { value: "require_approval", label: "Ask me" },
  { value: "deny", label: "Never" },
];

/** Where the permission of a tool comes from. */
export const WHY: Record<Effective["source"], string> = {
  platform_deny: "Blocked for everyone",
  agent_rule: "Rule of the agent",
  platform_allow: "Set for everyone",
  platform_require_approval: "Set for everyone",
  risk_default: "From the defaults",
  default: "No setting yet",
};

/** Everything that is not a plain yes or no waits for a person. */
export function permissionOf(state: Effective["state"]): Permission {
  return state === "allow" || state === "deny" ? state : "require_approval";
}

export const permissionLabel = (state: Effective["state"]) =>
  PERMISSIONS.find((option) => option.value === permissionOf(state))!.label;

/**
 * Picking a value writes a rule for this one tool. Picking the shown value does so too, unless
 * such a rule exists: that pins a value that now comes from the defaults or from a wider rule.
 */
export function PermissionSelect({
  tool,
  onChange,
}: {
  tool: McpCatalogTool;
  onChange: (next: Permission) => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const value = permissionOf(tool.effective.state);
  const choose = async (next: Permission) => {
    if (pending || (next === value && tool.effective.exactRule)) return;
    setPending(true);
    try {
      await onChange(next);
    } finally {
      setPending(false);
    }
  };
  return (
    // A click here must not open the row around it.
    <div onClick={(event) => event.stopPropagation()}>
      <Select
        size="sm"
        ariaLabel={`Permission for ${tool.name}: ${permissionLabel(tool.effective.state)}`}
        value={value}
        disabled={pending}
        onChange={(event) => void choose(event.target.value as Permission)}
        options={PERMISSIONS}
        className={`w-32 [&>button]:border-transparent [&>button]:font-bold ${
          value === "deny" ? "[&>button]:bg-bad [&>button]:text-bad-ink" : "[&>button]:bg-fill"
        }`}
      />
    </div>
  );
}
