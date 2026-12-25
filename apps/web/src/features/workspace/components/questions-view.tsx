import { useEffect, useMemo, useState } from "react";
import { HelpCircle, Workflow } from "lucide-react";
import { AgentFace, agentIndex } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Card, PageHeader } from "@/components/ui/frame";
import { Tile } from "@/components/ui/parts";
import { ApprovalCard, type ApprovalCardData } from "./chat/approval-card";
import { HistoryButtons } from "./history-buttons";
import { useWorkspaceStore } from "../workspace-store";
import { useApprovalResolution } from "../hooks/use-approval-resolution";
import { approvalToCard } from "../approval-card-data";
import { createDesktopAlerts } from "../desktop-alerts";
import { approvalConversation } from "../notification-events";
import type { SelectedConversation } from "../types";

/** An approval that waits for the owner, or an agent that asked something in a conversation. */
export interface Question {
  id: string;
  from: string;
  agentId?: string;
  threadId?: string;
  at: string;
  /** What the agent asked, when it does not wait for an approval. */
  text?: string;
  card?: ApprovalCardData;
}

/** Everything that waits for an answer anywhere in the workspace, oldest first. */
export function useQuestions(): Question[] {
  const members = useWorkspaceStore((state) => state.members);
  const pendingApprovals = useWorkspaceStore((state) => state.pendingApprovals);
  const conversationApprovals = useWorkspaceStore((state) => state.approvals);
  const activeRuns = useWorkspaceStore((state) => state.globalActiveRuns);

  return useMemo(() => {
    // Workflow gates are loaded apart. A tool approval inside a workflow is in
    // both lists; the second one has the full request.
    const cards = new Map(
      [
        ...conversationApprovals.filter((card) => card.workflowRunId && card.status === "pending"),
        ...pendingApprovals.map((approval) => approvalToCard(approval, { members })),
      ].map((card) => [card.id, card]),
    );
    const approvals = [...cards.values()].map((card): Question => ({
      id: card.id,
      from: card.requestedBy ?? "An agent",
      agentId: card.requestedByMemberId,
      threadId: card.threadId,
      at: card.createdAt ?? "",
      card,
    }));
    const asked = activeRuns
      .filter((run) => run.status === "waiting_for_input")
      .map((run): Question => ({
        id: run.id,
        from: members.find((member) => member.id === run.agentId)?.name ?? "An agent",
        agentId: run.agentId,
        threadId: run.threadId,
        at: run.startedAt,
        text: run.summary,
      }));
    return [...approvals, ...asked].sort((a, b) => a.at.localeCompare(b.at));
  }, [activeRuns, conversationApprovals, members, pendingApprovals]);
}

/** Desktop alerts for new questions, on every page of the workspace. */
export function useQuestionAlerts(
  questions: Question[],
  currentMemberId: string | undefined,
  onOpenConversation: (conversation: SelectedConversation) => void,
) {
  const channels = useWorkspaceStore((state) => state.channels);
  const members = useWorkspaceStore((state) => state.members);
  const [updateDesktopAlerts] = useState(createDesktopAlerts);
  useEffect(() => {
    if (!currentMemberId) return;
    updateDesktopAlerts(
      questions.map(({ id, card, from, threadId, agentId }) => ({
        id,
        kind: card ? "approval" : "question",
        from,
        open: () => {
          const asked = { threadId, requestedByMemberId: agentId };
          const conversation = approvalConversation(asked, currentMemberId, { channels, members });
          if (conversation) onOpenConversation(conversation);
        },
      })),
    );
  }, [channels, currentMemberId, members, onOpenConversation, questions, updateDesktopAlerts]);
}

function timeLabel(at: string): string {
  if (!at) return "";
  const date = new Date(at);
  const time = date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  return date.toDateString() === new Date().toDateString() ? time : `${date.toLocaleDateString()} ${time}`;
}

export function QuestionsView({
  questions,
  organizationId,
  currentMemberId,
  onOpenConversation,
}: {
  questions: Question[];
  organizationId: string | undefined;
  currentMemberId: string;
  onOpenConversation: (conversation: SelectedConversation) => void;
}) {
  const channels = useWorkspaceStore((state) => state.channels);
  const members = useWorkspaceStore((state) => state.members);
  const openWorkflowRunDrawer = useWorkspaceStore((state) => state.openWorkflowRunDrawer);
  const { resolve, resolving, errors } = useApprovalResolution(organizationId);

  return (
    <Card>
      <PageHeader leading={<HistoryButtons />} title="Questions" description={questions.length ? "The oldest first" : undefined} />
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-3.5 pt-2 pb-5 md:px-6">
        {questions.length === 0 ? (
          <EmptyState icon={HelpCircle} title="No questions" description="When an agent needs your OK or an answer, it shows up here." />
        ) : (
          <ul aria-label="Questions" className="mx-auto flex w-full max-w-215 flex-col gap-4">
            {questions.map(({ id, card, text, from, agentId, threadId, at }) => {
              const conversation = approvalConversation({ threadId, requestedByMemberId: agentId }, currentMemberId, { channels, members });
              const workflow = card?.workflowScope?.workflowName;
              const where = workflow
                ? `in the workflow ${workflow}`
                : !conversation
                  ? ""
                  : channels.some((channel) => channel.id === conversation.id)
                    ? `in #${conversation.name}`
                    : "in your chat";
              const time = timeLabel(at);
              const open = conversation
                ? { label: "Open the chat", run: () => onOpenConversation(conversation) }
                : card?.workflowRunId
                  ? { label: "Open the run", run: () => openWorkflowRunDrawer(card.workflowRunId!) }
                  : undefined;
              return (
                <li key={id} className="grid grid-cols-[auto_minmax(0,1fr)] content-start gap-x-3 gap-y-1.5 md:gap-x-4">
                  <span className="md:row-span-2">
                    {members.some((member) => member.id === agentId && member.kind === "agent") ? (
                      <AgentFace name={from} index={agentIndex(members, agentId)} state="waiting" />
                    ) : (
                      <Tile icon={Workflow} />
                    )}
                  </span>
                  <div className="flex items-center justify-between gap-x-3">
                    <p className="min-w-0 text-sub text-mute">
                      <strong className="text-ink max-md:block">{from}</strong> {[where, time].filter(Boolean).join(", ")}
                    </p>
                    {open ? (
                      <Button kind="ghost" size="xs" onClick={open.run}>
                        {open.label}
                      </Button>
                    ) : null}
                  </div>
                  <div className="min-w-0 max-md:col-span-2">
                    {card ? (
                      <ApprovalCard data={{ ...card, error: errors[card.id] }} resolving={!!resolving[card.id]} onResolve={resolve} />
                    ) : (
                      <p className="rounded-bubble bg-fill px-5 py-4 font-bold">{text || `${from} has a question for you.`}</p>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </Card>
  );
}
