"use client";

import { MessageCircle, Mic, MicOff, Phone, PhoneOff } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { useShallow } from "zustand/react/shallow";
import { CallFace, agentIndex } from "@/components/ui/agent-face";
import { Button, IconButton } from "@/components/ui/button";
import { Tile } from "@/components/ui/parts";
import { useWorkspaceStore } from "@/features/workspace/workspace-store";
import type { Member } from "@ujima/shared/browser";
import type { CallTarget } from "./api";
import { agentVoice, hangUp, startCall, toggleMute, useCall } from "./call-store";
import { clock, costWords } from "./words";

export function CallButton({ target }: { target: CallTarget }) {
  return (
    <Button
      kind="soft"
      aria-label={`Call ${target.name}`}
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

export function CallBar({ chatOpen, onToggleChat }: { chatOpen: boolean; onToggleChat: () => void }) {
  const muted = useCall((state) => state.muted);
  return (
    <div className="flex justify-center gap-3">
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
          <CallTime />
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
      <IconButton kind="card" label={muted ? "Unmute" : "Mute"} aria-pressed={muted} onClick={toggleMute}>
        {muted ? <MicOff /> : <Mic />}
      </IconButton>
      <IconButton kind="danger" label="End call" onClick={hangUp}>
        <PhoneOff />
      </IconButton>
    </section>
  );
}
