import { useEffect, useState } from "react";
import type { ReasoningEffort, ReasoningModes } from "@ujima/shared/browser";
import { clientFetchJson } from "@/lib/client-api";
import { useWorkspaceStore } from "../workspace-store";

/** Where a person sets how much the agent of a chat thinks. */
export interface ReasoningChoice {
  options: { value: ReasoningEffort; label: string; description?: string }[];
  /** The mode in use. Undefined when the provider does not say which one its model takes by itself. */
  value?: ReasoningEffort;
  /** Only what the person chose. Without it the model takes its own mode. */
  chosen?: ReasoningEffort;
  onChange: (effort: ReasoningEffort) => void;
}

/** The names that Codex shows. */
export const reasoningLabel = (id: ReasoningEffort) =>
  id === "xhigh" ? "Extra high" : id.charAt(0).toUpperCase() + id.slice(1);

/** The lists read so far, so that the choice does not jump in again each time a chat opens. */
const known = new Map<string, ReasoningModes>();

/** Undefined for a model that offers no choice. */
export function useReasoningChoice(
  orgId: string | undefined,
  model: { provider: string; model: string } | undefined,
  threadId: string | undefined,
): ReasoningChoice | undefined {
  const stored = useWorkspaceStore((state) => (threadId ? state.composerReasoningEffortByThread[threadId] : undefined));
  const setEffort = useWorkspaceStore((state) => state.setComposerReasoningEffort);
  const [, setRead] = useState(0);
  const query = orgId && model && new URLSearchParams({ organizationId: orgId, provider: model.provider, model: model.model }).toString();
  useEffect(() => {
    if (!query) return;
    let current = true;
    clientFetchJson<ReasoningModes>(`/api/settings/reasoning-modes?${query}`, undefined, "Unable to read the reasoning modes.").then(
      (modes) => {
        known.set(query, modes);
        if (current) setRead((count) => count + 1);
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [query]);

  const { modes, standard } = (query && known.get(query)) || { modes: [] };
  if (!threadId || modes.length < 2) return undefined;
  const chosen = modes.find(({ id }) => id === stored)?.id;
  return {
    options: modes.map(({ id, description }) => ({ value: id, label: reasoningLabel(id), description })),
    value: chosen ?? standard,
    chosen,
    onChange: (effort) => setEffort(threadId, effort),
  };
}
