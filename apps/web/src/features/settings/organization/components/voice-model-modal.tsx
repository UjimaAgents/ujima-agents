"use client";

import { useEffect, useState } from "react";
import { Phone } from "lucide-react";
import { getDirectMessageThreadId, type Member } from "@ujima/shared/browser";
import type { VoiceModel } from "@ujima/api-schema";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Chip, SearchField } from "@/components/ui/parts";
import { MiniCall } from "@/features/calls/call-controls";
import { hangUp, startCall, useCall } from "@/features/calls/call-store";
import { priceWords } from "@/features/calls/words";
import { withSettingsLinks } from "@/features/settings/shared/settings-links";

const keyOf = ({ provider, model }: Pick<VoiceModel, "provider" | "model">) => `${provider} ${model}`;

/** Below this many models, nobody needs a search. */
const FEW = 6;

/** Talk to each voice model and keep one. */
export function VoiceModelModal({
  orgId,
  members,
  models,
  offers,
  current,
  saveLabel = "Save",
  onSave,
  onClose,
}: {
  orgId: string;
  members: Member[];
  models: VoiceModel[];
  /** The best model of every provider that can talk, connected or not. */
  offers: VoiceModel[];
  /** Absent until somebody chooses one. */
  current?: VoiceModel;
  saveLabel?: string;
  onSave: (model: Pick<VoiceModel, "provider" | "model">) => Promise<unknown>;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState(current && keyOf(current));
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string>();
  const { target, phase, problem, call } = useCall();
  const trying = target?.tryModel;
  const agent = members.find(({ kind, retiredAt }) => kind === "agent" && !retiredAt);
  const chosen = models.find((model) => keyOf(model) === picked);
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = models.filter(({ name, maker, model }) => words.every((word) => `${name} ${maker} ${model}`.toLowerCase().includes(word)));
  const others = offers.filter(({ provider }) => !models.some((model) => model.provider === provider)).map(({ maker }) => maker);

  // A trial ends with this dialog.
  useEffect(
    () => () => {
      if (useCall.getState().target?.tryModel) hangUp();
    },
    [],
  );

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="Voice model"
      footer={
        <>
          <Button kind="soft" onClick={onClose}>
            Cancel
          </Button>
          <Button
            busy={saving}
            disabled={!chosen}
            onClick={() => {
              if (!chosen) return;
              setSaving(true);
              setError(undefined);
              onSave({ provider: chosen.provider, model: chosen.model })
                .catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Unable to change this."))
                .finally(() => setSaving(false));
            }}
          >
            {saveLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="-mt-1">Your agents speak with this model. You pay its provider for each call.{models.some(({ priceRises }) => priceRises) ? " A price with “from” rises on long calls." : null}</p>
        {models.length > FEW ? <SearchField value={query} onChange={setQuery} placeholder={`Search ${models.length} models`} /> : null}
        <div role="radiogroup" aria-label="Voice model" className="max-h-84 overflow-y-auto divide-y divide-line rounded-group border border-line">
          {rows.map(({ provider, model, name, maker, ...price }) => (
            <div key={keyOf({ provider, model })} className="flex items-center gap-3 px-4 py-2.5 hover:bg-fill has-checked:bg-tint">
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                <input type="radio" name="voice-model" checked={keyOf({ provider, model }) === picked} onChange={() => setPicked(keyOf({ provider, model }))} className="size-5 shrink-0 accent-accent" />
                {/* On a phone the chip goes under the name. */}
                <span className="flex min-w-0 flex-1 gap-x-3 gap-y-1 max-md:flex-col max-md:items-start md:items-center">
                  <span className="min-w-0 flex-1 leading-[21px]">
                    <span className="block font-bold">{name}</span>
                    <span className="block text-small text-mute">
                      {[maker, priceWords(price)].filter(Boolean).join(", ")}
                    </span>
                  </span>
                  {provider === models[0]?.provider && model === models[0].model ? <Chip tone="you">Recommended</Chip> : null}
                </span>
              </label>
              {agent ? (
                <Button
                  kind="soft"
                  size="sm"
                  aria-label={`Talk to ${name} from ${maker}`}
                  busy={!!trying && keyOf(trying) === keyOf({ provider, model }) && (phase === "permission" || phase === "connecting")}
                  onClick={() => {
                    setPicked(keyOf({ provider, model }));
                    void startCall({
                      organizationId: orgId,
                      threadId: getDirectMessageThreadId("", agent.id),
                      name: agent.name,
                      agentId: agent.id,
                      tryModel: { provider, model },
                    });
                  }}
                >
                  <Phone aria-hidden="true" />
                  Talk
                </Button>
              ) : null}
            </div>
          ))}
          {rows.length ? null : <p className="px-4 py-3 text-mute">No matches.</p>}
        </div>
        {error ? <Notice kind="bad" title={error} /> : trying && problem ? <Notice kind="bad" title={problem} /> : trying && call ? <MiniCall team={members} /> : null}
        <p className="mx-1 text-small text-mute">These come from the providers you connected.
          {others.length ? <> You can also connect {new Intl.ListFormat("en", { type: "disjunction" }).format(others)} in {withSettingsLinks("Settings → Providers")}.</> : null}
        </p>
      </div>
    </Modal>
  );
}
