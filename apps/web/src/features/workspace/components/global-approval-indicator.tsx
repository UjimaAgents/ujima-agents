import { useEffect, useMemo, useState } from "react";
import { isOtherMembersDm } from "@ujima/shared/browser";
import { ArrowUpRight, ShieldAlert, X } from "lucide-react";
import { ApprovalCard } from "./chat/approval-card";
import { useWorkspaceStore } from "../workspace-store";
import { useApprovalResolution } from "../hooks/use-approval-resolution";
import { approvalToCard } from "../approval-card-data";
import { createDesktopAlerts, type DesktopAlert } from "../desktop-alerts";
import { approvalConversation } from "../notification-events";
import type { SelectedConversation } from "../types";

/**
 * Floating list of every approval that waits in the workspace, oldest first,
 * with the same controls as the conversation it belongs to and a link to it.
 * Hidden when nothing is pending. Also raises the desktop alerts.
 */
export function GlobalApprovalIndicator({
  organizationId,
  currentMemberId,
  onOpenConversation,
}: {
  organizationId: string;
  currentMemberId: string;
  onOpenConversation: (conversation: SelectedConversation) => void;
}) {
  const channels = useWorkspaceStore((state) => state.channels);
  const members = useWorkspaceStore((state) => state.members);
  const pendingApprovals = useWorkspaceStore((state) => state.pendingApprovals);
  const conversationApprovals = useWorkspaceStore((state) => state.approvals);
  const [open, setOpen] = useState(false);
  const { resolve: onResolve, resolving, errors } = useApprovalResolution(organizationId);

  const pending = useMemo(() => {
    // Workflow gates are loaded apart. A tool approval inside a workflow is in
    // both lists; the second one has the full request.
    const cards = new Map(
      [
        ...conversationApprovals.filter((card) => card.workflowRunId && card.status === "pending"),
        ...pendingApprovals.map((approval) => approvalToCard(approval, { members })),
      ].map((card) => [card.id, card]),
    );
    return [...cards.values()].sort((a, b) => (a.createdAt ?? "").localeCompare(b.createdAt ?? ""));
  }, [conversationApprovals, members, pendingApprovals]);

  const activeRuns = useWorkspaceStore((state) => state.globalActiveRuns);
  const [updateDesktopAlerts] = useState(createDesktopAlerts);
  useEffect(() => {
    const alert = (kind: DesktopAlert["kind"], id: string, from: string, threadId?: string, agentId?: string) => ({
      id,
      kind,
      from,
      open: () => {
        const asked = { threadId, requestedByMemberId: agentId };
        const conversation = approvalConversation(asked, currentMemberId, { channels, members });
        if (conversation) onOpenConversation(conversation);
      },
    });
    updateDesktopAlerts([
      ...pending.map((card) =>
        alert("approval", card.id, card.requestedBy ?? "An agent", card.threadId, card.requestedByMemberId),
      ),
      ...activeRuns
        .filter(
          (run) =>
            run.status === "waiting_for_input" && !isOtherMembersDm(run.threadId, currentMemberId, members),
        )
        .map((run) => {
          const agent = members.find((member) => member.id === run.agentId);
          return alert("question", run.id, agent?.name ?? "An agent", run.threadId, run.agentId);
        }),
    ]);
  }, [activeRuns, channels, currentMemberId, members, onOpenConversation, pending, updateDesktopAlerts]);

  if (pending.length === 0) return null;

  return (
    <div className="fixed bottom-4 right-4 z-50 flex flex-col items-end gap-2">
      {open ? (
        <section
          id="pending-approvals"
          aria-label="Pending approvals"
          className="w-[min(92vw,28rem)] rounded-xl border border-zinc-200 bg-white p-3 shadow-2xl dark:border-zinc-800 dark:bg-zinc-950"
        >
          <div className="mb-2 flex items-center justify-between">
            <span className="flex items-center gap-1.5 text-xs font-semibold text-zinc-700 dark:text-zinc-200">
              <ShieldAlert className="h-3.5 w-3.5 text-violet-500" />
              Pending approvals
            </span>
            <button
              type="button"
              onClick={() => setOpen(false)}
              className="rounded-md p-1 text-zinc-400 transition hover:bg-zinc-100 hover:text-zinc-600 dark:hover:bg-zinc-800"
              aria-label="Close approvals"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
          <ul className="max-h-[70vh] space-y-3 overflow-y-auto">
            {pending.map((card) => {
              const conversation = approvalConversation(card, currentMemberId, { channels, members });
              return (
                <li key={card.id} className="space-y-1">
                  {conversation ? (
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        onOpenConversation(conversation);
                      }}
                      className="inline-flex items-center gap-1 rounded-md px-1 text-xs font-medium text-violet-600 hover:underline dark:text-violet-400"
                    >
                      Open {channels.some((channel) => channel.id === conversation.id) ? "#" : ""}
                      {conversation.name}
                      <ArrowUpRight aria-hidden className="h-3 w-3" />
                    </button>
                  ) : null}
                  <ApprovalCard
                    data={{ ...card, error: errors[card.id] }}
                    resolving={!!resolving[card.id]}
                    onResolve={onResolve}
                  />
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls="pending-approvals"
        className="inline-flex h-11 items-center gap-2 rounded-full bg-violet-600 pl-3.5 pr-4 text-sm font-semibold text-white shadow-lg shadow-violet-500/30 transition hover:bg-violet-700"
      >
        <ShieldAlert className="h-4 w-4" />
        {pending.length} pending
      </button>
    </div>
  );
}
