"use client";

import { useEffect, useState } from "react";
import { DEFAULT_DECISION_MODEL, type DiscoveredModel } from "@ujima/shared/browser";
import type { DecisionModelTryResponse } from "@ujima/api-schema";
import { AgentFace } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Chip, SearchField } from "@/components/ui/parts";
import { settingsFetch } from "@/features/settings/shared/settings-api";
import { modelTitle, pricePerThousandMessages, type DecidedAgent } from "./decision-model";

type Trial = { model: string; result?: DecisionModelTryResponse; error?: string };

/** Every decision model that OpenRouter lists today, and what the chosen one would do. */
export function DecisionModelModal({
  orgId,
  agents,
  models,
  current,
  saving,
  error,
  onSave,
  onClose,
}: {
  orgId: string;
  agents: DecidedAgent[];
  models: DiscoveredModel[];
  current: string;
  saving: boolean;
  error: string | null;
  onSave: (model: string) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState(current);
  const [trial, setTrial] = useState<Trial | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => {
      settingsFetch<DecisionModelTryResponse>(
        "/api/settings/decision-models/try",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId: orgId, model: selected }),
          signal: controller.signal,
        },
        "Unable to try this model.",
      ).then(
        (result) => setTrial({ model: selected, result }),
        (cause: unknown) =>
          controller.signal.aborted ||
          setTrial({ model: selected, error: cause instanceof Error ? cause.message : "Unable to try this model." }),
      );
    }, 300);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [orgId, selected]);

  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = models
    .filter(({ id, name }) => words.every((word) => `${id} ${name ?? ""}`.toLowerCase().includes(word)))
    .sort((a, b) => Number(b.id === DEFAULT_DECISION_MODEL) - Number(a.id === DEFAULT_DECISION_MODEL));
  const tried = trial?.model === selected ? trial : null;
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
          <Button busy={saving} disabled={!tried?.result} onClick={() => onSave(selected)}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <SearchField value={query} onChange={setQuery} placeholder={`Search ${models.length} models`} />
        <div role="radiogroup" aria-label="Model" className="max-h-76 divide-y divide-line overflow-y-auto rounded-group border border-line">
          {rows.map((model) => {
            const { maker, title } = modelTitle(model);
            return (
              <label key={model.id} title={model.id} className="flex cursor-pointer items-center gap-3 px-4 py-2.5 hover:bg-fill has-checked:bg-tint">
                <input
                  type="radio"
                  name="decision-model"
                  checked={model.id === selected}
                  onChange={() => setSelected(model.id)}
                  className="size-5 shrink-0 accent-accent"
                />
                <span className="min-w-0 flex-1">
                  <span className="block truncate font-bold">{title}</span>
                  {maker ? <span className="block text-small text-mute">{maker}</span> : null}
                </span>
                {model.id === DEFAULT_DECISION_MODEL ? <Chip tone="you">Recommended</Chip> : null}
                <span className="text-sub tabular-nums">{pricePerThousandMessages(model)}</span>
              </label>
            );
          })}
          {rows.length === 0 ? <p className="px-4 py-3 text-mute">{models.length ? "No matches." : "OpenRouter did not send its list."}</p> : null}
        </div>
        <p className="mx-1 text-small text-mute">Prices are per 1,000 messages. OpenRouter keeps this list up to date.</p>

        {error || tried?.error ? (
          <Notice kind="bad" title={error ?? tried?.error} />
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
