"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { AgentFace, agentIndex } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import type { SelectedConversation } from "../types";
import { useWorkspaceStore, type WorkspaceMember } from "../workspace-store";
import { POLICY_SETTINGS_HREF } from "../run-failure";

export const FIRST_TASK_PROMPT =
  "Review this project and tell me the three most useful improvements to make first.";

const NEXT_UP_LINK = "font-bold text-accent-ink underline-offset-2 hover:underline";

export function EmptyChat({
  conversation,
  agents,
  members,
  onUsePrompt,
}: {
  conversation: SelectedConversation;
  /** The agents that read this conversation. */
  agents: WorkspaceMember[];
  members: WorkspaceMember[];
  /** Puts the prompt in the composer and focuses it; the user still presses send. */
  onUsePrompt?: (prompt: string) => void;
}) {
  const searchParams = useSearchParams();
  const openCreateModal = useWorkspaceStore((state) => state.openCreateModal);
  const isAgent = conversation.type === "agent";
  const picture = agents.length
    ? agents.slice(0, 3).map((agent) => <AgentFace key={agent.id} name={agent.name} index={agentIndex(members, agent.id)} size={72} />)
    : undefined;

  if (isAgent && searchParams.get("onboarding") === "complete") {
    return (
      <EmptyState
        picture={picture}
        title="Your workspace is ready"
        description={
          <>
            Try this first task with {conversation.name}:
            <span className="mt-2 block font-bold text-ink">&ldquo;{FIRST_TASK_PROMPT}&rdquo;</span>
            <span className="mt-4 block">
              Next up: <Link href={POLICY_SETTINGS_HREF} className={NEXT_UP_LINK}>review safety and approval settings</Link>,{" "}
              <button type="button" onClick={() => openCreateModal("agent")} className={NEXT_UP_LINK}>
                add another agent
              </button>{" "}
              and try delegation, or{" "}
              <button type="button" onClick={() => openCreateModal("channel")} className={NEXT_UP_LINK}>
                create channels
              </button>{" "}
              when your team needs them.
            </span>
          </>
        }
        action={onUsePrompt ? <Button onClick={() => onUsePrompt(FIRST_TASK_PROMPT)}>Use this prompt</Button> : undefined}
      />
    );
  }

  const names = new Intl.ListFormat("en").format(agents.map((agent) => agent.name));
  return (
    <EmptyState
      picture={picture}
      title="Nothing here yet"
      description={
        isAgent
          ? `Send ${conversation.name} a message or a task to get started.`
          : agents.length
            ? `${names} ${agents.length === 1 ? "listens" : "listen"} in #${conversation.name}. Write @ and a name to give ${agents.length === 1 ? "that agent" : "one of them"} work.`
            : "Send a message to start the conversation."
      }
    />
  );
}
