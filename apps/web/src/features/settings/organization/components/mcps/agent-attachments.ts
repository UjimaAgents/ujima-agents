import type { McpAttachmentScope } from "@ujima/shared";

export const INACTIVE_ATTACHMENT_NOTE = "Set up in an old way that no agent uses. Attach it again to turn it on.";

/**
 * Agents always run as workers, so an attachment stored for supervisors reaches
 * nobody, unless a tool on that server was also granted to the agent directly.
 */
export function isInactiveAttachment(scope: McpAttachmentScope, hasToolGrant = false): boolean {
  return scope === "supervisor" && !hasToolGrant;
}
