import { memo, type ReactNode } from "react";
import { Workflow } from "lucide-react";
import { AgentFace, agentIndex } from "@/components/ui/agent-face";
import { Tile } from "@/components/ui/parts";
import { useWorkspaceStore } from "../../workspace-store";
import { BubbleRow } from "./chat-message";
import { ApprovalCard, type ApprovalCardData } from "./approval-card";

type Resolution = "allow_once" | "allow_always" | "allow_family" | "reject";

/**
 * Serializes pending approvals into a one-at-a-time queue: a counter
 * ("1 of N") plus the single oldest pending approval. As each is resolved it
 * drops out of `approvals` (recomputed by the parent) and the next one
 * surfaces automatically — so there is no index state to track here.
 *
 * Replaces the old "render every pending card in a vertical stack" layout,
 * which buried later approvals and made multi-agent runs hard to clear.
 */
export const ApprovalQueue = memo(function ApprovalQueue({
  approvals,
  resolving = {},
  errors = {},
  onResolve,
  face,
}: {
  approvals: ApprovalCardData[];
  resolving?: Record<string, boolean>;
  errors?: Record<string, string>;
  onResolve?: (approvalId: string, resolution: Resolution) => void;
  /** Instead of the usual face, on a call. */
  face?: ReactNode;
}) {
  const members = useWorkspaceStore((state) => state.members);
  const current = approvals[0];
  if (!current) return null;
  const isAgent = members.some((member) => member.id === current.requestedByMemberId && member.kind === "agent");

  return (
    <BubbleRow
      face={
        face ? (
          face
        ) : isAgent ? (
          <AgentFace name={current.requestedBy} index={agentIndex(members, current.requestedByMemberId)} state="waiting" />
        ) : (
          <Tile icon={Workflow} />
        )
      }
      header={
        <>
          <span className="font-bold text-ink">{current.requestedBy}</span>
          {approvals.length > 1 ? <span>Approval 1 of {approvals.length}</span> : null}
        </>
      }
    >
      <ApprovalCard
        key={current.id}
        data={{ ...current, error: errors[current.id] }}
        resolving={!!resolving[current.id]}
        onResolve={onResolve}
      />
    </BubbleRow>
  );
});
