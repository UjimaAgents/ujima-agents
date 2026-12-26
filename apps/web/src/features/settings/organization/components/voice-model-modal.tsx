"use client";

import { useEffect, useState } from "react";
import { Phone } from "lucide-react";
import { getDirectMessageThreadId, type Member } from "@ujima/shared/browser";
import type { VoiceModel } from "@ujima/api-schema";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Chip } from "@/components/ui/parts";
import { MiniCall } from "@/features/calls/call-controls";
import { hangUp, startCall, useCall } from "@/features/calls/call-store";
import { perMinute } from "@/features/calls/words";

/** Talk to each voice model and keep one. */
export function VoiceModelModal({
  orgId,
  members,
  models,
  current,
  onSave,
  onClose,
}: {
  orgId: string;
  members: Member[];
  models: VoiceModel[];
  current: VoiceModel;
  onSave: (model: Pick<VoiceModel, "provider" | "model">) => Promise<unknown>;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState(current.model);
  const [saving, setSaving] = useState(false);
  const { target, phase, problem, call } = useCall();
  const trying = target?.tryModel;
  const agent = members.find(({ kind, retiredAt }) => kind === "agent" && !retiredAt);
  const chosen = models.find(({ model }) => model === picked) ?? current;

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
            onClick={() => {
              setSaving(true);
              void onSave({ provider: chosen.provider, model: chosen.model }).finally(() => setSaving(false));
            }}
          >
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <p className="-mt-1">Talk to each one and keep the one you like.</p>
        <div role="radiogroup" aria-label="Voice model" className="divide-y divide-line overflow-hidden rounded-group border border-line">
          {models.map(({ provider, model, name, maker, centsPerMinute }, index) => (
            <div key={model} className="flex items-center gap-3 px-4 py-2.5 hover:bg-fill has-checked:bg-tint">
              <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-3">
                <input type="radio" name="voice-model" checked={model === picked} onChange={() => setPicked(model)} className="size-5 shrink-0 accent-accent" />
                {/* On a phone the chip goes under the name. */}
                <span className="flex min-w-0 flex-1 gap-x-3 gap-y-1 max-md:flex-col max-md:items-start md:items-center">
                  <span className="min-w-0 flex-1 leading-[21px]">
                    <span className="block font-bold">{name}</span>
                    <span className="block text-small text-mute">
                      {maker}, {perMinute(centsPerMinute)}
                    </span>
                  </span>
                  {index === 0 ? <Chip tone="you">Recommended</Chip> : null}
                </span>
              </label>
              {agent ? (
                <Button
                  kind="soft"
                  size="sm"
                  aria-label={`Talk to ${name}`}
                  busy={trying?.model === model && (phase === "permission" || phase === "connecting")}
                  onClick={() => {
                    setPicked(model);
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
        </div>
        {trying && problem ? <Notice kind="bad" title={problem} /> : trying && call ? <MiniCall team={members} /> : null}
        <p className="mx-1 text-small text-mute">These are the voice models of the providers you connected.</p>
      </div>
    </Modal>
  );
}
