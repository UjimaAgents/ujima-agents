import type { McpAttachmentScope } from "@ujima/shared";
import { settingsFetchVoid } from "@/features/settings/shared/settings-api";

export const INACTIVE_ATTACHMENT_NOTE =
  "Attached for the old supervisor scope, which no agent uses. Re-attach to turn it on.";

/**
 * Agents always run as workers, so an attachment stored for supervisors reaches
 * nobody, unless a tool on that server was also granted to the agent directly.
 */
export function isInactiveAttachment(scope: McpAttachmentScope, hasToolGrant = false): boolean {
  return scope === "supervisor" && !hasToolGrant;
}

export function attachServerToAgent(
  organizationId: string,
  agentId: string,
  mcpServerId: string,
): Promise<void> {
  return settingsFetchVoid(
    `/api/settings/agents/${encodeURIComponent(agentId)}/mcps`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ organizationId, mcpServerId, scope: "worker" }),
    },
    "Failed to attach MCP server.",
  );
}
