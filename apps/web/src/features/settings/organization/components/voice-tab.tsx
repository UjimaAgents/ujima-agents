"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Loader2, Play } from "lucide-react";
import type { CallSettingsResponse, VoiceModel } from "@ujima/api-schema";
import type { Member } from "@ujima/shared/browser";
import { AgentFace, agentIndex } from "@/components/ui/agent-face";
import { Button, IconButton } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Group, Loading, Row } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { getCallSettings, sampleUrl } from "@/features/calls/api";
import { VoiceOffers } from "@/features/calls/voice-offers";
import { perMinute } from "@/features/calls/words";
import { settingsFetchVoid } from "@/features/settings/shared/settings-api";
import { jsonRequest } from "@/lib/json-request";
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

  const save = async (policies: { voices?: Record<string, string>; voiceModel?: Pick<VoiceModel, "provider" | "model"> }) => {
    setError(undefined);
    try {
      await settingsFetchVoid(
        `/api/orgs/${encodeURIComponent(orgId)}/policies`,
        jsonRequest("PATCH", { organizationId: orgId, ...policies }),
        "Unable to change this.",
      );
      await load();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Unable to change this.");
      return false;
    }
  };

  const hear = (agentId: string, voice: string) => {
    player.current?.pause();
    setError(undefined);
    setPlaying(agentId);
    const audio = new Audio(sampleUrl(orgId, agentId, voice));
    player.current = audio;
    const mine = () => player.current === audio;
    audio.onplaying = () => mine() && setPlaying(undefined);
    audio.play().catch(() => {
      if (!mine() || audio.ended) return;
      setPlaying(undefined);
      setError("This voice could not be played. Try again.");
    });
  };

  if (!settings) return error ? <Notice kind="bad" title={error} /> : <Loading />;
  const { current, models, voices, agents, offers } = settings;
  if (!current) {
    return (
      <>
        <p>Your provider has no voice for calls. Connect {offers.length === 1 ? "this one" : "one of these"} once, and all your agents can talk.</p>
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
                    onChange={({ target: { value } }) => void save({ voices: { [memberId]: value } })}
                  />
                </>
              }
            />
          );
        })}
      </Group>
      <p className="-mt-2 flex items-center gap-2 pl-4 text-sub text-mute">
        <span className="min-w-0 flex-1">
          Calls use {current.name}, for {perMinute(current.centsPerMinute)}
        </span>
        {models.length > 1 ? (
          <Button kind="ghost" size="sm" onClick={() => setChoosing(true)}>
            Change
          </Button>
        ) : null}
      </p>
      {choosing ? (
        <VoiceModelModal
          orgId={orgId}
          members={members}
          models={models}
          current={current}
          onSave={async (voiceModel) => (await save({ voiceModel })) && setChoosing(false)}
          onClose={() => setChoosing(false)}
        />
      ) : null}
    </>
  );
}
