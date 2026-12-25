"use client";

import Link from "next/link";
import { MessageSquare } from "lucide-react";
import { useSearchParams } from "next/navigation";
import type { SelectedConversation } from "../types";
import { useWorkspaceStore } from "../workspace-store";
import { POLICY_SETTINGS_HREF } from "../run-failure";

export const FIRST_TASK_PROMPT =
  "Review this project and tell me the three most useful improvements to make first.";

const NEXT_UP_LINK =
  "font-medium text-violet-700 underline-offset-2 transition hover:underline dark:text-violet-300";

export function EmptyChat({
  conversation,
  loading,
  onUsePrompt,
}: {
  conversation: SelectedConversation;
  loading?: boolean;
  /** Puts the prompt in the composer and focuses it; the user still presses send. */
  onUsePrompt?: (prompt: string) => void;
}) {
  const searchParams = useSearchParams();
  const openCreateModal = useWorkspaceStore((state) => state.openCreateModal);
  const isAgent = conversation.type === "agent";
  const justOnboarded = searchParams.get("onboarding") === "complete";

  if (isAgent && justOnboarded && !loading) {
    return (
      <div className="flex h-full flex-col items-center justify-center px-6 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-violet-100 dark:bg-violet-500/15">
          <MessageSquare className="h-7 w-7 text-violet-600 dark:text-violet-300" />
        </div>
        <h3 className="mt-4 text-base font-semibold text-zinc-900 dark:text-white">
          Your workspace is ready
        </h3>
        <p className="mt-2 text-sm text-zinc-500">Try this first task with {conversation.name}:</p>
        <div className="mt-2 flex max-w-md flex-col items-center gap-3 rounded-xl border border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <p className="text-sm font-medium leading-6 text-zinc-700 dark:text-zinc-200">
            &ldquo;{FIRST_TASK_PROMPT}&rdquo;
          </p>
          {onUsePrompt ? (
            <button
              type="button"
              onClick={() => onUsePrompt(FIRST_TASK_PROMPT)}
              className="inline-flex h-8 items-center rounded-lg bg-violet-600 px-3 text-xs font-semibold text-white transition hover:bg-violet-700"
            >
              Use this prompt
            </button>
          ) : null}
        </div>
        <div className="mt-6 max-w-md rounded-xl bg-zinc-50 px-5 py-4 text-left dark:bg-zinc-900">
          <p className="text-xs font-semibold uppercase tracking-wide text-zinc-500">Next up</p>
          <ul className="mt-3 space-y-2 text-sm text-zinc-600 dark:text-zinc-300">
            <li>
              <Link href={POLICY_SETTINGS_HREF} className={NEXT_UP_LINK}>
                Review safety and approval settings
              </Link>
            </li>
            <li>
              <button type="button" onClick={() => openCreateModal("agent")} className={NEXT_UP_LINK}>
                Add another agent
              </button>{" "}
              and try delegation
            </li>
            <li>
              <button type="button" onClick={() => openCreateModal("channel")} className={NEXT_UP_LINK}>
                Create channels
              </button>{" "}
              when your team needs them
            </li>
          </ul>
        </div>
      </div>
    );
  }
  return (
    <div className="flex h-full flex-col items-center justify-center px-6">
      <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-zinc-100 dark:bg-zinc-800">
        <MessageSquare className="h-7 w-7 text-zinc-400" />
      </div>
      <h3 className="mt-4 text-sm font-semibold text-zinc-900 dark:text-white">
        {loading
          ? "Loading conversation…"
          : isAgent
            ? `Start a conversation with ${conversation.name}`
            : `Welcome to #${conversation.name}`}
      </h3>
      <p className="mt-1 text-xs text-zinc-500 max-w-xs text-center">
        {loading
          ? "Loading messages…"
          : isAgent
            ? "Send a message or assign a task to get started."
            : "Send a message to start the conversation."}
      </p>
    </div>
  );
}
