"use client";

import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { useState } from "react";
import { Lock, Server } from "lucide-react";
import type { VoiceModel } from "@ujima/api-schema";
import { CallFace, agentIndex } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Group, Row, Tile } from "@/components/ui/parts";
import { ProviderCredentialField } from "@/features/providers/provider-credential-field";
import { useWorkspaceStore } from "@/features/workspace/workspace-store";
import { connectVoiceProvider } from "./api";
import { startCall, useCall } from "./call-store";
import { perMinute } from "./words";

export const noVoice = (offers: VoiceModel[]) =>
  `Your provider has no voice for calls. Connect ${offers.length === 1 ? offers[0]?.maker : "one of these"} once, and all your agents can talk.`;

/** The providers with a voice, for a person who has none of them. */
export function VoiceOffers({ organizationId, offers, onConnected }: { organizationId: string; offers: VoiceModel[]; onConnected: () => void }) {
  const [chosen, setChosen] = useState(offers.length === 1 ? offers[0]?.provider : undefined);
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const connect = async (provider: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await connectVoiceProvider(organizationId, provider, key.trim());
      onConnected();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to save this key.");
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <Group label="Providers with a voice">
        {offers.map(({ provider, maker, centsPerMinute }) => (
          <div key={provider}>
            <Row
              leading={<Tile icon={Server} />}
              primary={maker}
              secondary={<span className="block first-letter:uppercase">{perMinute(centsPerMinute)}</span>}
              actions={
                chosen === provider ? undefined : (
                  <Button size="sm" onClick={() => setChosen(provider)}>
                    Connect
                  </Button>
                )
              }
            />
            {chosen === provider ? (
              <form
                className="flex flex-wrap items-center gap-2 px-4 pb-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  void connect(provider);
                }}
              >
                <ProviderCredentialField provider={provider} apiKey={key} onApiKeyChange={setKey} authMode="apikey" />
                <Button type="submit" busy={busy} disabled={!key.trim()}>
                  Connect
                </Button>
                {error ? (
                  <p role="alert" className="w-full text-small font-semibold text-bad-ink">
                    {withSettingsLinks(error)}
                  </p>
                ) : null}
              </form>
            ) : null}
          </div>
        ))}
      </Group>
      <p className="flex gap-2.5 text-sub text-mute">
        <Lock className="mt-0.5 size-4.5 shrink-0" aria-hidden="true" />
        During a call, your voice goes to this provider.
      </p>
    </div>
  );
}

/** Opens when somebody presses Call and no provider has a voice yet. The call starts when one is connected. */
export function CallSignIn() {
  const signIn = useCall((state) => state.signIn);
  const members = useWorkspaceStore((state) => state.members);
  if (!signIn) return null;
  const { target, offers } = signIn;
  const close = () => useCall.setState({ signIn: undefined });
  const agent = members.find(({ id }) => id === target.agentId) ?? members.find(({ kind }) => kind === "agent");
  return (
    <Modal
      isOpen
      onClose={close}
      title="Where should the voice come from?"
      footer={
        <Button kind="ghost" onClick={close}>
          Not now
        </Button>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex items-center gap-4.5">
          {agent ? <CallFace name={agent.name} index={agentIndex(members, agent.id)} state="listens" className="size-21" /> : null}
          <p className="flex-1 leading-[25px]">{noVoice(offers)}</p>
        </div>
        <VoiceOffers
          organizationId={target.organizationId}
          offers={offers}
          onConnected={() => {
            close();
            void startCall(target);
          }}
        />
      </div>
    </Modal>
  );
}
