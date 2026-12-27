"use client";

import { useEffect, useRef } from "react";

const COLORS = ["#8e51ff", "#fe9a00", "#2b7fff", "#00bc7d", "#ff2056", "#00b8db", "#e12afb", "#ff6900"];
const HEADS = [
  <rect key="square" width="40" height="40" rx="14" />,
  <rect key="diamond" x="4.5" y="4.5" width="31" height="31" rx="11" transform="rotate(45 20 20)" />,
  <circle key="circle" cx="20" cy="20" r="20" />,
  <path key="arch" d="M0 20a20 20 0 0 1 40 0v11a9 9 0 0 1-9 9H9a9 9 0 0 1-9-9z" />,
];

/** Asleep, busy, or looking at you because it needs an answer. */
export type FaceState = "idle" | "working" | "waiting";
const STATE_WORDS: Record<FaceState, string> = { idle: "idle", working: "working", waiting: "needs you" };

/** The place of an agent in the team. It decides the face, so an agent looks the same on every screen. */
export function agentIndex(members: readonly { id: string; kind: string }[], id: string | undefined): number {
  return Math.max(members.filter((member) => member.kind === "agent").findIndex((member) => member.id === id), 0);
}

export function AgentFace({
  name,
  index,
  state = "idle",
  size = 40,
}: {
  name: string;
  /** From `agentIndex`. */
  index: number;
  state?: FaceState;
  size?: number;
}) {
  const eye = (x: number) =>
    state === "idle" ? (
      <path d={`M${x - 4} 19q4 4 8 0`} stroke="#fff" strokeWidth="2.6" fill="none" strokeLinecap="round" />
    ) : (
      <>
        <ellipse cx={x} cy="18" rx="4.6" ry="5.6" fill="#fff" />
        <circle cx={state === "working" ? x + 1 : x} cy={state === "working" ? 20.5 : 17.5} r="2.7" fill="#18181b" />
      </>
    );
  return (
    <svg role="img" aria-label={`${name}, ${STATE_WORDS[state]}`} width={size} height={size} viewBox="0 0 40 40" className="shrink-0">
      <Head index={index} />
      {eye(13)}
      {eye(27)}
      {state === "waiting" ? (
        <path d="M16.5 28.5q3.5 3 7 0" stroke="#fff" strokeWidth="2.4" fill="none" strokeLinecap="round" />
      ) : null}
    </svg>
  );
}

const Head = ({ index }: { index: number }) => <g fill={COLORS[index % COLORS.length]}>{HEADS[index % HEADS.length]}</g>;

/** On a call: it looks at you, thinks, speaks, or cannot hear you. */
export type CallFaceState = "listens" | "thinks" | "speaks" | "sleeps";
const PUPILS: Record<CallFaceState, [number, number]> = { listens: [0, 18], speaks: [0, 18], thinks: [1.6, 15.2], sleeps: [0, 18] };

/** Opens as far as the voice is loud, so the mouth moves with the words. `loudness` is from 0 to 1. */
function Mouth({ loudness }: { loudness: () => number }) {
  const ref = useRef<SVGEllipseElement>(null);
  useEffect(() => {
    let frame = 0;
    let open = 0;
    const draw = () => {
      open += (loudness() - open) * 0.4;
      ref.current?.setAttribute("ry", (0.9 + open * 4.6).toFixed(2));
      ref.current?.setAttribute("rx", (4.8 - open * 1.1).toFixed(2));
      frame = requestAnimationFrame(draw);
    };
    draw();
    return () => cancelAnimationFrame(frame);
  }, [loudness]);
  return <ellipse ref={ref} cx="20" cy="30" rx="4.8" ry="0.9" fill="#fff" />;
}

/** The same agent on a call. `className` sets its size, and `loudness` moves its mouth while it speaks. */
export function CallFace({ name, index, state, loudness = () => 0, className }: { name: string; index: number; state: CallFaceState; loudness?: () => number; className: string }) {
  const [px, py] = PUPILS[state];
  return (
    <svg
      role="img"
      aria-label={`${name} ${state === "sleeps" ? "cannot hear you" : state}`}
      viewBox="0 0 40 40"
      className={`relative block shrink-0 motion-safe:transition-transform ${state === "listens" ? "-rotate-4" : ""} ${className}`}
    >
      <Head index={index} />
      {state === "sleeps" ? (
        <path d="M9 19q4 4 8 0M23 19q4 4 8 0" stroke="#fff" strokeWidth="2.6" fill="none" strokeLinecap="round" />
      ) : (
        <g className="call-eyes">
          {[13, 27].map((x) => (
            <g key={x}>
              <ellipse cx={x} cy="18" rx="4.6" ry="5.6" fill="#fff" />
              <circle cx={x + px} cy={py} r="2.7" fill="#18181b" />
            </g>
          ))}
        </g>
      )}
      {state === "speaks" ? (
        <Mouth loudness={loudness} />
      ) : state === "sleeps" ? null : (
        <path d={state === "thinks" ? "M18 30h4" : "M16.5 29q3.5 2.6 7 0"} stroke="#fff" strokeWidth="2.2" fill="none" strokeLinecap="round" />
      )}
    </svg>
  );
}

/** The bare shape of an agent, to grow behind its face while you speak. */
export function FaceShape({ index, className }: { index: number; className: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 40 40" className={className}>
      <Head index={index} />
    </svg>
  );
}

/** You, or another person: two letters in a circle. */
export function PersonFace({ name, size = 36 }: { name: string; size?: number }) {
  const letters = name.split(/[-\s]+/).map((word) => word[0] ?? "").join("").slice(0, 2).toUpperCase();
  return (
    <span
      role="img"
      aria-label={name}
      style={{ width: size, height: size, fontSize: Math.round(size * 0.36) }}
      className="flex shrink-0 items-center justify-center rounded-full bg-tint-strong font-bold text-accent-ink"
    >
      {letters}
    </span>
  );
}

/** The face of any member. */
export function MemberFace({
  member,
  members,
  ...props
}: {
  member: { id: string; name: string; kind: string };
  members: readonly { id: string; kind: string }[];
  state?: FaceState;
  size?: number;
}) {
  return member.kind === "agent" ? (
    <AgentFace name={member.name} index={agentIndex(members, member.id)} {...props} />
  ) : (
    <PersonFace name={member.name} size={props.size} />
  );
}

export function Logo({ size = 32 }: { size?: number }) {
  return (
    <svg role="img" aria-label="Ujima" width={size} height={size} viewBox="0 0 30 30" className="shrink-0">
      <rect width="30" height="30" rx="10" className="fill-accent" />
      <path d="M9 8.5V15a6 6 0 0 0 12 0V8.5" stroke="#fff" strokeWidth="4" fill="none" strokeLinecap="round" />
    </svg>
  );
}
