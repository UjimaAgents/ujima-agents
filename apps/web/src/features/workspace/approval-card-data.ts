import {
  parseApprovalDisplayScopesFromReason,
  parseApprovalReasonValue,
  parseComputerScope,
  type ApprovalRequest,
  type Member,
} from "@ujima/shared/browser";
import type { ApprovalCardData } from "./components/chat";

export function approvalToCard(
  approval: ApprovalRequest,
  state: { members: Member[] },
): ApprovalCardData {
  const requestedBy =
    state.members.find((member) => member.id === approval.requestedBy)?.name ?? approval.requestedBy;
  const {
    shell: shellParsed,
    filesystem: fsParsed,
    connector: connectorParsed,
  } = parseApprovalDisplayScopesFromReason(approval.reason);
  const computer = parseComputerScope(parseApprovalReasonValue(approval.reason, "scope"));
  const note = parseApprovalReasonValue(approval.reason, "note");
  const actionLabel = approval.action
    ? `${approval.action}${approval.resourcePath ? ` · \`${approval.resourcePath}\`` : ""}`
    : approval.resourcePath
      ? `\`${approval.resourcePath}\``
      : "";
  let title = "Can I do this?";
  const description = note ?? actionLabel;
  let shellScope: ApprovalCardData["shellScope"];
  let filesystemScope: ApprovalCardData["filesystemScope"];
  let connectorScope: ApprovalCardData["connectorScope"];
  let attachmentRequestScope: ApprovalCardData["attachmentRequestScope"];

  // PR 11 — §17.5.6 attachment_request detection. The reason carries
  // `attachment_request_scope=<urlencoded JSON>` when the approval was
  // fired by request_attachment. Parsed BEFORE shell/connector/fs so
  // the variant takes priority; an attachment-request row can't carry
  // any other scope by construction.
  const attachmentRaw = parseApprovalReasonValue(
    approval.reason,
    "attachment_request_scope",
  );
  if (attachmentRaw) {
    try {
      const decoded = JSON.parse(attachmentRaw) as {
        serverId?: string;
        // PR 11 (bot fix) — daemon resolves this at request_attachment
        // time via safeServerLabel (for org MCPs) or the curated
        // registry entry name (for registry:<id> synthetic ids).
        // Carried through the approval payload so the card shows
        // "Fetch" rather than "registry:fetch".
        serverDisplayName?: string;
        target?: "agent" | "channel";
        targetId?: string;
        agentReason?: string;
      };
      if (
        decoded.serverId &&
        (decoded.target === "agent" || decoded.target === "channel") &&
        decoded.targetId
      ) {
        const targetMember =
          decoded.target === "agent"
            ? state.members.find((m) => m.id === decoded.targetId)
            : undefined;
        attachmentRequestScope = {
          serverId: decoded.serverId,
          // Prefer the daemon-resolved display name. Falls back to
          // serverId for back-compat with approval rows written
          // before this fix landed (rare — only between the bot
          // review and the deploy window).
          serverDisplayName: decoded.serverDisplayName ?? decoded.serverId,
          target: decoded.target,
          targetId: decoded.targetId,
          targetDisplayName:
            decoded.target === "channel"
              ? `#${decoded.targetId}`
              : (targetMember?.name ?? decoded.targetId),
          agentReason: decoded.agentReason ?? "",
        };
      }
    } catch {
      // Malformed payload — fall through to default rendering. The
      // approval row still resolves; the operator just won't see the
      // attachment-specific pane.
    }
  }

  // Mutually exclusive — a single approval row encodes exactly one of
  // shell / filesystem / connector / attachment_request under `scope=`
  // (or `attachment_request_scope=`) in `reason`. Match the order of
  // the parser so the discriminator is consistent across the codebase.
  if (attachmentRequestScope) {
    title = `Can I add ${attachmentRequestScope.serverDisplayName} to ${attachmentRequestScope.targetDisplayName}?`;
  } else if (computer) {
    title = computer.kind === "app" ? `Can I use ${computer.name}?` : `Can I press “${computer.label}” in ${computer.name}?`;
  } else if (shellParsed) {
    title = "Can I run this command?";
    shellScope = shellParsed;
  } else if (connectorParsed) {
    title = `Can I use ${connectorParsed.toolName} in ${connectorParsed.serverDisplayName || connectorParsed.serverId}?`;
    connectorScope = connectorParsed;
  } else if (fsParsed) {
    // A patch from line 0 holds a whole new text, not a change.
    const verb = fsParsed.action === "read" ? "read" : fsParsed.patch?.includes("\n@@ -0,0 ") ? "write" : "edit";
    title = `Can I ${verb} ${fsParsed.resourcePath.split("/").pop()}?`;
    filesystemScope = fsParsed;
  }

  return {
    id: approval.id,
    runId: approval.runId,
    threadId: approval.threadId,
    requestedByMemberId: approval.requestedBy,
    title,
    description: computer ? "" : description,
    computerScope: computer
      ? {
          ...computer,
          organizationId: approval.organizationId,
          model: state.members.find((member) => member.id === approval.requestedBy)?.model,
        }
      : undefined,
    shellScope,
    filesystemScope,
    connectorScope,
    attachmentRequestScope,
    status: approval.status,
    requestedBy,
    createdAt: approval.createdAt,
    approvalsNeeded: 1,
  };
}
