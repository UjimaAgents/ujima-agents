"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import type { Decider, DecisionModelTryResponse } from "@ujima/api-schema";
import { AgentFace } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { FieldShell } from "@/components/ui/form-fields";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Chip, SearchField } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { providerLabelFromToken } from "@/features/providers/catalog";
import { settingsFetch } from "@/features/settings/shared/settings-api";
import { PROVIDER_SETTINGS_HREF } from "@/features/workspace/run-failure";
import { jsonRequest } from "@/lib/json-request";
import { creditUrl, modelTitle, pricePerThousandMessages, type DecidedAgent } from "./decision-model";
import { useDecisionModels } from "./use-decision-models";

type Trial = { decider: Decider; result?: DecisionModelTryResponse; error?: string };

/** Every model of a connected provider that can decide, and what the chosen one would do. */
export function DecisionModelModal({
  orgId,
  agents,
  connected,
  current,
  saving,
  error,
  onSave,
  onClose,
}: {
  orgId: string;
  agents: DecidedAgent[];
  /** Names of the providers to choose from. */
  connected: string[];
  current: Decider;
  saving: boolean;
  error: string | null;
  onSave: (decider: Decider) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [provider, setProvider] = useState(current.provider);
  /** Empty until the person chooses one at this provider. */
  const [picked, setPicked] = useState(current.model);
  const models = useDecisionModels(orgId, provider)?.models;
  const recommended = models?.[0]?.id;
  const model = picked || recommended;
  const [trial, setTrial] = useState<Trial | null>(null);

  useEffect(() => {
    if (!model) return;
    const decider = { provider, model };
    const controller = new AbortController();
    const timer = setTimeout(() => {
      settingsFetch<DecisionModelTryResponse>(
        "/api/settings/decision-models/try",
        { ...jsonRequest("POST", { organizationId: orgId, decider }), signal: controller.signal },
        "Unable to try this model.",
      ).then(
        (result) => setTrial({ decider, result }),
        (cause: unknown) =>
          controller.signal.aborted ||
          setTrial({ decider, error: cause instanceof Error ? cause.message : "Unable to try this model." }),
      );
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [orgId, provider, model]);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = (models ?? []).filter(({ id, name }) =>
    words.every((word) => `${id} ${name ?? ""}`.toLowerCase().includes(word)),
  );
  const tried = trial?.decider.provider === provider && trial.decider.model === model ? trial : null;
  const problem = error ?? tried?.error;
  const credit = problem && creditUrl(problem);
  const answering = agents.filter(({ id }) => tried?.result?.memberIds.includes(id));

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Who decides"
      footer={
        <>
          <Button kind="soft" onClick={onClose}>
            Cancel
          </Button>
          <Button busy={saving} disabled={!model || !tried?.result} onClick={() => model && onSave({ provider, model })}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <FieldShell label="Provider" htmlFor="decider-provider">
          <Select
            id="decider-provider"
            ariaLabel="Provider"
            value={provider}
            options={connected.map((name) => ({ value: name, label: providerLabelFromToken(name) }))}
            onChange={(event) => {
              setProvider(event.target.value);
              setPicked("");
              setQuery("");
            }}
          />
          <Link href={PROVIDER_SETTINGS_HREF} className="mt-1.5 ml-1 inline-block text-sub font-bold text-accent-ink">
            Connect another provider
          </Link>
        </FieldShell>
        {models && models.length > 8 ? (
          <SearchField value={query} onChange={setQuery} placeholder={`Search ${models.length} models`} />
        ) : null}
        <div role="radiogroup" aria-label="Model" className="max-h-76 divide-y divide-line overflow-y-auto rounded-group border border-line">
          {rows.map((row) => {
            const { maker, title } = modelTitle(row);
            return (
              <label key={row.id} title={row.id} className="flex cursor-pointer items-center gap-3 px-4 py-2.5 hover:bg-fill has-checked:bg-tint">
                <input
                  type="radio"
                  name="decision-model"
                  checked={row.id === model}
                  onChange={() => setPicked(row.id)}
                  className="size-5 shrink-0 accent-accent"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-bold">{title}</span>
                  {maker ? <span className="block text-small text-mute">{maker}</span> : null}
                </span>
                {row.id === recommended ? <Chip tone="you">Recommended</Chip> : null}
                <span className="text-sub tabular-nums">{pricePerThousandMessages(row)}</span>
              </label>
            );
          })}
          {rows.length === 0 ? <p className="px-4 py-3 text-mute">{!models ? "Loading…" : models.length ? "No matches." : `${providerLabelFromToken(provider)} did not send its list.`}</p> : null}
        </div>
        <p className="mx-1 text-small text-mute">
          {providerLabelFromToken(provider)} reads the newest messages of your channels.
          {rows.some(({ inputPrice }) => inputPrice !== undefined) ? " Prices are for 1,000 messages." : ""}
        </p>

        {problem ? (
          <Notice kind="bad" title={problem} actions={credit && <Button kind="card" size="sm" href={credit}>Add credit</Button>} />
        ) : (
          <div role="status" className="flex min-h-18 items-center gap-3 rounded-group bg-fill px-4 py-3">
            {tried?.result ? (
              <>
                <span className="flex gap-1" aria-hidden="true">
                  {answering.slice(0, 3).map(({ id, name, face }) => (
                    <AgentFace key={id} name={name} index={face} size={36} state="waiting" />
                  ))}
                </span>
                <span className="min-w-0">
                  <span className="block font-bold">{new Intl.ListFormat("en").format(answering.map(({ name }) => name))} would answer</span>
                  <span className="block truncate text-small text-mute">“{tried.result.text}”</span>
                </span>
              </>
            ) : (
              <span className="text-mute">Trying it on your last message…</span>
            )}
          </div>
        )}
      </div>
    </Modal>
  );
}
