import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { memo, useState } from "react";
import { ChevronLeft, ChevronRight, Loader2 } from "lucide-react";
import type { InteractiveQuestion } from "@ujima/shared/browser";
import { AgentFace, agentIndex } from "@/components/ui/agent-face";
import { Button, IconButton } from "@/components/ui/button";
import { useWorkspaceStore } from "../../workspace-store";
import { BubbleRow } from "./chat-message";

export interface QuestionCardProps {
  question: InteractiveQuestion;
  resolving?: boolean;
  error?: string;
  onAnswer?: (questionId: string, option: string) => void;
  // Pagination
  activeQuestionIndex?: number;
  totalQuestions?: number;
  onIndexChange?: (index: number) => void;
}

export const QuestionCard = memo(function QuestionCard({
  question,
  resolving,
  error,
  onAnswer,
  activeQuestionIndex = 0,
  totalQuestions = 1,
  onIndexChange,
}: QuestionCardProps) {
  const hasMultiple = totalQuestions > 1;
  const [pendingOption, setPendingOption] = useState<string | null>(null);
  const activePending = resolving ? pendingOption : null;

  const members = useWorkspaceStore((state) => state.members);
  const runs = useWorkspaceStore((state) => state.globalActiveRuns);
  const agentId = runs.find((run) => run.id === question.runId)?.agentId;
  const agent = members.find((member) => member.id === agentId);
  const counter = hasMultiple ? `Question ${activeQuestionIndex + 1} of ${totalQuestions}` : null;

  const card = (
    <div
      key={question.id}
      className="flex animate-in flex-col gap-3 rounded-bubble rounded-bl-lg bg-fill px-5 py-4 text-ink"
    >
      {!agent && counter ? <p className="text-small text-faint">{counter}</p> : null}
      <p className="text-section break-words">
        <span className="chat-text">{question.questionText}</span>
      </p>
      <div className="flex flex-col gap-2">
        {question.options.map((opt, index) => (
          <button
            key={`${question.id}:${index}:${opt}`}
            type="button"
            disabled={resolving}
            onClick={() => {
              setPendingOption(opt);
              onAnswer?.(question.id, opt);
            }}
            className="flex w-full items-center gap-3 rounded-field bg-card px-4 py-2.5 text-left font-semibold hover:bg-fill-strong disabled:opacity-50"
          >
            <span className="flex size-6.5 shrink-0 items-center justify-center rounded-full bg-tint-strong text-small font-bold text-accent-ink">
              {activePending === opt ? (
                <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden="true" />
              ) : (
                index + 1
              )}
            </span>
            <span className="chat-text min-w-0 break-words">{opt}</span>
          </button>
        ))}
      </div>
      {error ? <p className="text-small font-semibold text-bad-ink">{withSettingsLinks(error)}</p> : null}
      {hasMultiple && onIndexChange ? (
        <div className="flex items-center gap-1">
          <IconButton
            label="Previous question"
            disabled={activeQuestionIndex === 0 || resolving}
            onClick={() => onIndexChange(activeQuestionIndex - 1)}
          >
            <ChevronLeft />
          </IconButton>
          <Button
            kind="ghost"
            size="sm"
            disabled={activeQuestionIndex === totalQuestions - 1 || resolving}
            onClick={() => onIndexChange(activeQuestionIndex + 1)}
          >
            Next question
            <ChevronRight />
          </Button>
        </div>
      ) : null}
    </div>
  );

  return agent ? (
    <BubbleRow
      face={<AgentFace name={agent.name} index={agentIndex(members, agent.id)} state="waiting" />}
      header={
        <>
          <span className="font-bold text-ink">{agent.name}</span>
          {counter ? <span>{counter}</span> : null}
        </>
      }
    >
      {card}
    </BubbleRow>
  ) : (
    card
  );
});
