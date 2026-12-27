"use client";

import { MessageCircle, Mic, MicOff, Phone, PhoneOff } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { CallFace, agentIndex } from "@/components/ui/agent-face";
import { Button, IconButton } from "@/components/ui/button";
import { Tile } from "@/components/ui/parts";
import { useWorkspaceStore } from "@/features/workspace/workspace-store";
import type { Member } from "@ujima/shared/browser";
import type { CallTarget } from "./api";
import { agentVoice, hangUp, prepareCall, resumeAudio, startCall, switchMicrophone, toggleMute, useCall, yourVoice } from "./call-store";
import { clock, costWords } from "./words";

export function CallButton({ target }: { target: CallTarget }) {
  const prepare = () => void prepareCall(target.organizationId).catch(() => undefined);
  return (
    <Button
      kind="soft"
      aria-label={`Call ${target.name}`}
      onPointerEnter={prepare}
      onFocus={prepare}
      onClick={() => void startCall(target)}
      className="max-md:px-3"
    >
      <Phone aria-hidden="true" />
      <span className="max-md:sr-only">Call</span>
    </Button>
  );
}

/** How long the call goes on, and what it cost until now. */
export function CallTime() {
  const startedAt = useCall((state) => state.call?.startedAt);
  const cost = useCall((state) => costWords(state.call?.cents));
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, []);
  return startedAt ? <span className="tabular-nums">{[clock((now - Date.parse(startedAt)) / 1_000), cost].filter(Boolean).join(", ")}</span> : null;
}

/** What an agent does in this call, or nothing when it is not in it. */
export function useCallLine(): (agentId: string) => string | undefined {
  const channels = useWorkspaceStore((state) => state.channels);
  const { target, call, speaker } = useCall(useShallow(({ target, call, speaker }) => ({ target, call, speaker })));
  return (agentId) => {
    if (!target || !call || target.tryModel) return undefined;
    if (target.agentId) return target.agentId === agentId ? "On a call with you" : undefined;
    if (!channels.find(({ id }) => id === target.channelId)?.memberIds?.includes(agentId)) return undefined;
    return speaker?.memberId === agentId ? "Speaks" : "Listens";
  };
}

const ROUND = {
  plain: "bg-card text-ink hover:bg-fill-strong",
  on: "bg-ink text-card",
  end: "bg-red-700 text-white hover:bg-red-800",
};

function RoundButton({ label, look, onClick, children }: { label: string; look: keyof typeof ROUND; onClick: () => void; children: ReactNode }) {
  return (
    <button type="button" onClick={onClick} className="group flex w-21 flex-col items-center gap-1.75 text-sub text-mute">
      <span className={`flex size-16 items-center justify-center rounded-full [&_svg]:size-6.25 ${ROUND[look]}`}>{children}</span>
      {label}
    </button>
  );
}

/** A local level meter confirms the selected input is working, also in group calls. */
export function CallAudio() {
  const { muted, microphoneId, audioBlocked, reconnecting } = useCall(useShallow(
    ({ muted, microphoneId, audioBlocked, reconnecting }) => ({ muted, microphoneId, audioBlocked, reconnecting }),
  ));
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState(false);
  const meter = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const media = navigator.mediaDevices;
    if (!media?.enumerateDevices) return;
    let live = true;
    const list = () => void media.enumerateDevices().then((all) => {
      if (live) setDevices(all.filter((item) => item.kind === "audioinput" && item.deviceId));
    }).catch(() => undefined);
    list();
    media.addEventListener("devicechange", list);
    return () => {
      live = false;
      media.removeEventListener("devicechange", list);
    };
  }, []);
  useEffect(() => {
    if (muted) return;
    const timer = setInterval(() => {
      if (meter.current && !document.hidden) meter.current.style.transform = `scaleX(${Math.min(1, yourVoice() * 2)})`;
    }, 80);
    return () => clearInterval(timer);
  }, [muted]);
  return (
    <div className="flex w-full shrink-0 flex-col items-center gap-1.5 text-small text-mute">
      {audioBlocked ? <Button kind="card" size="sm" onClick={() => void resumeAudio()}>Enable audio</Button> : null}
      <span role="status" className="font-semibold text-ink">
        {reconnecting ? "Reconnecting audio…" : error ? "Couldn’t switch microphones" : muted ? "You’re muted" : null}
      </span>
      <div className="flex max-w-full items-center gap-2 rounded-full bg-card px-3 py-1.5">
        {muted ? <MicOff className="size-4 shrink-0" /> : (
          <span aria-hidden="true" className="h-1.5 w-10 shrink-0 overflow-hidden rounded-full bg-fill-strong">
            <span ref={meter} className="block size-full origin-left rounded-full bg-accent motion-safe:transition-transform" />
          </span>
        )}
        {devices.length > 1 ? (
          <select
            aria-label="Microphone"
            className="max-w-48 min-w-0 truncate bg-transparent font-semibold text-ink"
            value={microphoneId ?? ""}
            disabled={switching}
            onChange={(event) => {
              setSwitching(true);
              setError(false);
              void switchMicrophone(event.target.value).catch(() => setError(true)).finally(() => setSwitching(false));
            }}
          >
            {devices.map(({ deviceId, label }, index) => <option key={deviceId} value={deviceId}>{label || `Mic ${index + 1}`}</option>)}
          </select>
        ) : <span className="truncate">{devices[0]?.label || "Microphone"}</span>}
      </div>
    </div>
  );
}

export function CallBar({ chatOpen, onToggleChat }: { chatOpen: boolean; onToggleChat: () => void }) {
  const muted = useCall((state) => state.muted);
  return (
    <div className="flex shrink-0 justify-center gap-2">
      <RoundButton label={muted ? "Unmute" : "Mute"} look={muted ? "on" : "plain"} onClick={toggleMute}>
        {muted ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}
      </RoundButton>
      <RoundButton label={chatOpen ? "Hide chat" : "Show chat"} look="plain" onClick={onToggleChat}>
        <MessageCircle aria-hidden="true" />
      </RoundButton>
      <RoundButton label="End call" look="end" onClick={hangUp}>
        <PhoneOff aria-hidden="true" />
      </RoundButton>
    </div>
  );
}

/** The call in one line, for every page that is not the call itself. */
export function MiniCall({ onOpen, team, className = "" }: { onOpen?: () => void; /** Where the workspace is not loaded. */ team?: Member[]; className?: string }) {
  const { target, call, muted, speaker } = useCall(useShallow(({ target, call, muted, speaker }) => ({ target, call, muted, speaker })));
  const reconnecting = useCall((state) => state.reconnecting);
  const audioBlocked = useCall((state) => state.audioBlocked);
  const loaded = useWorkspaceStore((state) => state.members);
  const members = team ?? loaded;
  // A trial shows only in its dialog, which brings the team.
  if (!target || !call || (target.tryModel && !team)) return null;
  const shown = members.find(({ id }) => id === (speaker?.memberId ?? target.agentId));
  const face = shown ? (
    <CallFace name={shown.name} index={agentIndex(members, shown.id)} state={speaker ? "speaks" : call.working.length ? "thinks" : "listens"} loudness={agentVoice} className="size-10.5" />
  ) : (
    <Tile icon={Phone} />
  );
  const words = (
    <>
      {face}
      <span className="min-w-0 flex-1 leading-[19px]">
        <span className="block truncate font-extrabold">{target.name}</span>
        <span className="block text-small text-mute">
          {reconnecting ? "Reconnecting…" : <CallTime />}
        </span>
      </span>
    </>
  );
  return (
    <section aria-label={`Call with ${target.name}`} className={`flex shrink-0 items-center gap-1.5 rounded-3xl bg-tint-strong p-2.5 pl-3 text-ink ${className}`}>
      {onOpen ? (
        <button type="button" onClick={onOpen} className="flex min-w-0 flex-1 items-center gap-2.75 text-left">
          {words}
        </button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2.75">{words}</div>
      )}
      {audioBlocked ? <Button size="xs" kind="card" onClick={() => void resumeAudio()}>Enable audio</Button> : null}
      <IconButton kind="card" label={muted ? "Unmute" : "Mute"} aria-pressed={muted} onClick={toggleMute}>
        {muted ? <MicOff /> : <Mic />}
      </IconButton>
      <IconButton kind="danger" label="End call" onClick={hangUp}>
        <PhoneOff />
      </IconButton>
    </section>
  );
}
