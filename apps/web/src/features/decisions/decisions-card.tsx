"use client";

import { useEffect, useState } from "react";
import { DEFAULT_DECISION_MODEL } from "@ujima/shared/browser";
import type { DiscoverModelsResponse, ProviderSecretsUpsertResponse, ProviderStatus } from "@ujima/api-schema";
import { AgentFace } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Toggle } from "@/components/ui/parts";
import { ProviderCredentialField } from "@/features/providers/provider-credential-field";
import { settingsFetch, settingsFetchVoid } from "@/features/settings/shared/settings-api";
import { jsonRequest } from "@/lib/json-request";
import { ADD_CREDIT_URL, isOutOfCredit, modelTitle, pricePerThousandMessages, type DecidedAgent } from "./decision-model";
import { DecisionModelModal } from "./decision-model-modal";

/** One switch: a small model decides who answers, so that nobody has to name an agent. */
export function DecisionsCard({
  orgId,
  agents,
  decisionModel,
  onChange,
  onProvidersChange,
}: {
  orgId: string;
  agents: DecidedAgent[];
  /** Absent while decisions are off. */
  decisionModel: string | undefined;
  onChange: (decisionModel: string | undefined) => void;
  onProvidersChange: (providers: ProviderStatus[]) => void;
}) {
  const [listing, setListing] = useState<DiscoverModelsResponse | null>(null);
  const [dialog, setDialog] = useState<"sign-in" | "model" | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const on = Boolean(decisionModel);

  useEffect(() => {
    settingsFetch<DiscoverModelsResponse>(
      `/api/settings/decision-models?organizationId=${encodeURIComponent(orgId)}`,
      undefined,
      "Unable to read the list of models.",
    ).then(setListing, () => setListing({ models: [] }));
  }, [orgId]);

  /** The daemon asks the model one question first, so a model that cannot decide is never saved. */
  const save = async (model: string | null) => {
    setBusy(true);
    setError(null);
    try {
      await settingsFetchVoid(
        `/api/orgs/${encodeURIComponent(orgId)}/policies`,
        jsonRequest("PATCH", { organizationId: orgId, decisionModel: model }),
        "Unable to change this.",
      );
      onChange(model ?? undefined);
      setDialog(null);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to change this.");
      setDialog((open) => (open === "sign-in" ? null : open));
    } finally {
      setBusy(false);
    }
  };

  const connect = async (key: string) => {
    setBusy(true);
    setError(null);
    try {
      const { providers } = await settingsFetch<ProviderSecretsUpsertResponse>(
        "/api/settings/providers",
        jsonRequest("POST", { organizationId: orgId, providerKeys: { openrouter: key } }),
        "Unable to save the sign-in.",
      );
      onProvidersChange(providers);
      setListing((current) => current && { ...current, needsConnection: false });
      await save(DEFAULT_DECISION_MODEL);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save the sign-in.");
      setBusy(false);
    }
  };

  const chosen = listing?.models.find((model) => model.id === decisionModel) ?? { id: decisionModel ?? "" };
  const price = pricePerThousandMessages(chosen);

  return (
    <>
      <section className={`mb-4 rounded-panel p-5.5 ${on ? "bg-tint-strong" : "bg-fill"}`} aria-label="Decisions">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-4">
          <div className="flex gap-1.5 max-md:hidden" aria-hidden="true">
            {agents.slice(0, 4).map((agent, index) => (
              <AgentFace key={agent.id} name={agent.name} index={agent.face} size={44} state={on && index === 0 ? "waiting" : "idle"} />
            ))}
          </div>
          <div className="min-w-0 flex-[1_1_220px]">
            <h2 className="text-section">Agents decide when to answer</h2>
            <p className="text-sub text-mute">Write without naming anyone. The right agent wakes up, the others sleep.</p>
          </div>
          <Toggle
            label="Agents decide when to answer"
            checked={on}
            disabled={busy || !listing}
            onChange={(next) => (next && listing?.needsConnection ? setDialog("sign-in") : void save(next ? DEFAULT_DECISION_MODEL : null))}
          />
        </div>
        {on ? (
          <div className="mt-4 flex items-center justify-between gap-2 border-t border-accent/20 pt-3 text-sub">
            <p>
              {modelTitle(chosen).title} decides{price ? `, for about ${price.toLowerCase()} per 1,000 messages` : ""}
            </p>
            <Button kind="ghost" size="sm" onClick={() => setDialog("model")}>
              <span className="font-bold text-accent-ink">Change</span>
            </Button>
          </div>
        ) : null}
      </section>

      {error && dialog === null ? (
        <Notice
          kind="bad"
          className="mb-4"
          title={error}
          actions={
            <>
              {isOutOfCredit(error) ? (
                <Button kind="card" size="sm" href={ADD_CREDIT_URL}>
                  Add credit
                </Button>
              ) : null}
              <Button kind="card" size="sm" onClick={() => setDialog("model")}>
                Choose another model
              </Button>
            </>
          }
          onDismiss={() => setError(null)}
        />
      ) : null}

      <Modal
        isOpen={dialog === "sign-in"}
        onClose={() => setDialog(null)}
        title="Sign in once"
        footer={
          apiKey ? (
            <Button busy={busy} onClick={() => void connect(apiKey)}>
              Turn on
            </Button>
          ) : null
        }
      >
        <div className="flex flex-col gap-4">
          <p>
            A small model decides who answers. It runs at OpenRouter, one account for the models of many makers. OpenRouter then reads the
            newest messages of your channels.
          </p>
          <ProviderCredentialField provider="openrouter" apiKey={apiKey} onApiKeyChange={setApiKey} onSignedIn={(key) => void connect(key)} />
          {error ? <Notice kind="bad" title={error} /> : null}
        </div>
      </Modal>

      {dialog === "model" && listing ? (
        <DecisionModelModal
          orgId={orgId}
          agents={agents}
          models={listing.models}
          current={decisionModel ?? DEFAULT_DECISION_MODEL}
          saving={busy}
          error={error}
          onSave={(model) => void save(model)}
          onClose={() => {
            setDialog(null);
            setError(null);
          }}
        />
      ) : null}
    </>
  );
}
