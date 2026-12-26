"use client";

import { useState } from "react";
import { defaultDecisionModel } from "@ujima/shared/browser";
import type { Decider, ProviderStatus } from "@ujima/api-schema";
import { AgentFace } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Toggle } from "@/components/ui/parts";
import { settingsFetchVoid } from "@/features/settings/shared/settings-api";
import { PROVIDER_SETTINGS_HREF } from "@/features/workspace/run-failure";
import { jsonRequest } from "@/lib/json-request";
import { creditUrl, modelTitle, pricePerThousandMessages, type DecidedAgent } from "./decision-model";
import { DecisionModelModal } from "./decision-model-modal";
import { useDecisionModels } from "./use-decision-models";

/** One switch: a small model decides who answers, so that nobody has to name an agent. */
export function DecisionsCard({
  orgId,
  agents,
  providers,
  decider,
  onChange,
}: {
  orgId: string;
  agents: DecidedAgent[];
  providers: ProviderStatus[];
  /** Absent while decisions are off. */
  decider: Decider | undefined;
  onChange: (decider: Decider | undefined) => void;
}) {
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const connected = providers.filter(({ hasKey }) => hasKey).map(({ name }) => name);
  // OpenRouter has models made for this. A local server counts as connected even while it is off.
  const provider =
    decider?.provider ??
    ["openrouter", ...connected.filter((name) => name !== "ollama"), "ollama"].find((name) => connected.includes(name));
  const models = useDecisionModels(orgId, provider);

  /** The daemon asks the model one question first, so a model that cannot decide is never saved. */
  const save = async (next: Decider | null) => {
    setBusy(true);
    setError(null);
    try {
      await settingsFetchVoid(
        `/api/orgs/${encodeURIComponent(orgId)}/policies`,
        jsonRequest("PATCH", { organizationId: orgId, decider: next }),
        "Unable to change this.",
      );
      onChange(next ?? undefined);
      setChoosing(false);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to change this.");
    } finally {
      setBusy(false);
    }
  };

  const chosen = models?.find(({ id }) => id === decider?.model) ?? { id: decider?.model ?? "" };
  const price = pricePerThousandMessages(chosen);
  const addCredit = error && creditUrl(error);

  return (
    <>
      <section className={`mb-4 rounded-panel p-5.5 ${decider ? "bg-tint-strong" : "bg-fill"}`} aria-label="Decisions">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-4">
          <div className="flex gap-1.5 max-md:hidden" aria-hidden="true">
            {agents.slice(0, 4).map((agent, index) => (
              <AgentFace key={agent.id} name={agent.name} index={agent.face} size={44} state={decider && index === 0 ? "waiting" : "idle"} />
            ))}
          </div>
          <div className="min-w-0 flex-[1_1_220px]">
            <h2 className="text-section">Agents decide when to answer</h2>
            <p className="text-sub text-mute">Write without naming anyone. The right agent wakes up, the others sleep.</p>
          </div>
          {provider ? (
            <Toggle
              label="Agents decide when to answer"
              checked={Boolean(decider)}
              disabled={busy || !models}
              onChange={(on) => void save(on ? { provider, model: defaultDecisionModel(provider, models ?? []) } : null)}
            />
          ) : (
            <Button kind="card" href={PROVIDER_SETTINGS_HREF}>
              Connect a provider
            </Button>
          )}
        </div>
        {decider ? (
          <div className="mt-4 flex items-center justify-between gap-2 border-t border-accent/20 pt-3 text-sub">
            <p>
              {modelTitle(chosen).title} decides{price ? `, for about ${price.toLowerCase()} per 1,000 messages` : ""}
            </p>
            <Button kind="ghost" size="sm" onClick={() => setChoosing(true)}>
              <span className="font-bold text-accent-ink">Change</span>
            </Button>
          </div>
        ) : null}
      </section>

      {error && !choosing ? (
        <Notice
          kind="bad"
          className="mb-4"
          title={error}
          actions={
            <>
              {addCredit ? (
                <Button kind="card" size="sm" href={addCredit}>
                  Add credit
                </Button>
              ) : null}
              <Button kind="card" size="sm" onClick={() => setChoosing(true)}>
                Choose another model
              </Button>
            </>
          }
          onDismiss={() => setError(null)}
        />
      ) : null}

      {choosing && provider ? (
        <DecisionModelModal
          orgId={orgId}
          agents={agents}
          connected={connected}
          current={decider ?? { provider, model: defaultDecisionModel(provider, models ?? []) }}
          saving={busy}
          error={error}
          onSave={(next) => void save(next)}
          onClose={() => {
            setChoosing(false);
            setError(null);
          }}
        />
      ) : null}
    </>
  );
}
