"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Play } from "lucide-react";
import type { CallSettingsResponse, VoiceModel } from "@ujima/api-schema";
import { ClientApiError } from "@/lib/client-api";
import type { Member } from "@ujima/shared/browser";
import { AgentFace, agentIndex } from "@/components/ui/agent-face";
import { Button, IconButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Group, Loading, Row } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { getCallSettings, getSample, saveVoice } from "@/features/calls/api";
import { NO_VOICE, VoiceOffers } from "@/features/calls/voice-offers";
import { perMinute } from "@/features/calls/words";
import { VoiceModelModal } from "./voice-model-modal";

const title = (voice: string) => voice.charAt(0).toUpperCase() + voice.slice(1);

/** Every agent has a voice already. This page is only for a change of mind. */
export function VoiceTab({ orgId, members }: { orgId: string; members: Member[] }) {
  const [settings, setSettings] = useState<CallSettingsResponse>();
  const [error, setError] = useState<string>();
  const [choosing, setChoosing] = useState(false);
  const [playing, setPlaying] = useState<string>();
  const player = useRef<HTMLAudioElement>(null);

  const load = useCallback(
    () => getCallSettings(orgId).then(setSettings, (cause: Error) => setError(cause.message)),
    [orgId],
  );
  useEffect(() => void load(), [load]);
  useEffect(() => () => player.current?.pause(), []);

  const saveModel = async (voiceModel: Pick<VoiceModel, "provider" | "model">) => {
    await saveVoice(orgId, { voiceModel });
    await load();
    setChoosing(false);
  };
  const saveVoiceOf = (agentId: string, voice: string) => {
    setError(undefined);
    saveVoice(orgId, { voices: { [agentId]: voice } }).then(load, (cause: Error) => setError(cause.message));
  };

  const hear = (agentId: string, voice: string) => {
    player.current?.pause();
    setError(undefined);
    setPlaying(agentId);
    const audio = new Audio();
    player.current = audio;
    const mine = () => player.current === audio;
    // Fetched first, because a player does not tell why there is no sound.
    getSample(orgId, agentId, voice)
      .then(async (sound) => {
        if (!mine()) return;
        audio.src = URL.createObjectURL(sound);
        audio.onended = () => URL.revokeObjectURL(audio.src);
        await audio.play();
      })
      .catch((cause: unknown) => mine() && setError(cause instanceof ClientApiError ? cause.message : "This voice could not be played. Try again."))
      .finally(() => mine() && setPlaying(undefined));
  };

  if (!settings) return error ? <Notice kind="bad" title={error} /> : <Loading />;
  const { current, models, voices, agents, offers } = settings;
  const chooser = choosing ? (
    <VoiceModelModal orgId={orgId} members={members} models={models} offers={offers} current={current} onSave={saveModel} onClose={() => setChoosing(false)} />
  ) : null;
  if (!current && models.length) {
    return (
      <>
        <p>Choose the model that your agents speak with. Then you can call them.</p>
        <div>
          <Button onClick={() => setChoosing(true)}>Choose a voice model</Button>
        </div>
        {chooser}
      </>
    );
  }
  if (!current) {
    return (
      <>
        <p>{NO_VOICE}</p>
        <VoiceOffers organizationId={orgId} offers={offers} onConnected={() => void load()} />
      </>
    );
  }
  return (
    <>
      {error ? <Notice kind="bad" title={error} /> : null}
      <Group label="Voices">
        {agents.map(({ memberId, voice }) => {
          const member = members.find(({ id }) => id === memberId);
          if (!member) return null;
          return (
            <Row
              key={memberId}
              leading={<AgentFace name={member.name} index={agentIndex(members, memberId)} size={42} />}
              primary={member.name}
              actions={
                <>
                  <IconButton kind="soft" label={`Hear ${member.name} as ${title(voice)}`} aria-busy={playing === memberId} onClick={() => hear(memberId, voice)}>
                    {playing === memberId ? <Loader2 className="motion-safe:animate-spin" /> : <Play />}
                  </IconButton>
                  <Select
                    size="sm"
                    className="w-32"
                    ariaLabel={`Voice of ${member.name}`}
                    value={voice}
                    options={voices.map((value) => ({ value, label: title(value) }))}
                    onChange={({ target: { value } }) => saveVoiceOf(memberId, value)}
                  />
                </>
              }
            />
          );
        })}
      </Group>
      <p className="-mt-2 flex items-center gap-2 pl-4 text-sub text-mute">
        <span className="min-w-0 flex-1">
          {[`Calls use ${current.name}`, perMinute(current.centsPerMinute)].filter(Boolean).join(", for ")}
        </span>
        <Button kind="ghost" size="sm" onClick={() => setChoosing(true)}>
          Change
        </Button>
      </p>
      {chooser}
    </>
  );
}
