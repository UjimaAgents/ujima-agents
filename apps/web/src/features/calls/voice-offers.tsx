"use client";

import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { useState } from "react";
import { Lock } from "lucide-react";
import type { VoiceModel } from "@ujima/api-schema";
import { CallFace, agentIndex } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Group, Row } from "@/components/ui/parts";
import { ProviderCredentialField } from "@/features/providers/provider-credential-field";
import { useWorkspaceStore } from "@/features/workspace/workspace-store";
import { VoiceModelModal } from "@/features/settings/organization/components/voice-model-modal";
import { connectVoiceProvider, saveVoice } from "./api";
import { startCall, useCall } from "./call-store";
import { perMinute } from "./words";

export const NO_VOICE =
  "The accounts you connected cannot talk yet. A Claude or ChatGPT subscription does not include calls in other apps. Connect one of these once, and all your agents can talk.";

/** The providers with a voice, for a person who has none of them. */
export function VoiceOffers({ organizationId, offers, onConnected }: { organizationId: string; offers: VoiceModel[]; onConnected: () => void }) {
  const [chosen, setChosen] = useState<string>();
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const connect = async (provider: string, key: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await connectVoiceProvider(organizationId, provider, key);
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
              primary={maker}
              secondary={centsPerMinute ? <span className="block first-letter:uppercase">{perMinute(centsPerMinute)}</span> : undefined}
              actions={
                chosen === provider ? undefined : (
                  <Button
                    size="sm"
                    aria-label={`Connect ${maker}`}
                    onClick={() => {
                      setChosen(provider);
                      setKey("");
                      setError(undefined);
                    }}
                  >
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
                  void connect(provider, key.trim());
                }}
              >
                <div className="min-w-0 flex-1">
                  <ProviderCredentialField
                    provider={provider}
                    apiKey={key}
                    onApiKeyChange={setKey}
                    authMode="apikey"
                    onSignedIn={(signedIn) => {
                      setKey(signedIn);
                      void connect(provider, signedIn);
                    }}
                  />
                </div>
                {/* OpenRouter first shows its own button, to sign in without a key. */}
                {key || provider !== "openrouter" ? (
                  <Button type="submit" busy={busy} disabled={!key.trim()}>
                    Connect
                  </Button>
                ) : null}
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

/** Opens when somebody presses Call and no voice model is chosen yet. The call starts when one is. */
export function CallSignIn() {
  const signIn = useCall((state) => state.signIn);
  const members = useWorkspaceStore((state) => state.members);
  if (!signIn) return null;
  const { target, offers, models } = signIn;
  const close = () => useCall.setState({ signIn: undefined });
  const agent = members.find(({ id }) => id === target.agentId) ?? members.find(({ kind }) => kind === "agent");
  if (models.length) {
    return (
      <VoiceModelModal
        orgId={target.organizationId}
        members={members}
        models={models}
        offers={offers}
        saveLabel="Call"
        onSave={async (voiceModel) => {
          await saveVoice(target.organizationId, { voiceModel });
          close();
          void startCall(target);
        }}
        onClose={close}
      />
    );
  }
  return (
    <Modal
      isOpen
      onClose={close}
      title="Connect a voice"
      footer={
        <Button kind="ghost" onClick={close}>
          Not now
        </Button>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex items-center gap-4.5">
          {agent ? <CallFace name={agent.name} index={agentIndex(members, agent.id)} state="listens" className="size-21" /> : null}
          <p className="flex-1 leading-[25px]">{NO_VOICE}</p>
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
