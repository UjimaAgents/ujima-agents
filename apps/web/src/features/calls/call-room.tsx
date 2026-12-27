"use client";

import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { useEffect, useRef, type ReactNode } from "react";
import { CallFace, FaceShape, agentIndex, type CallFaceState } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { creditUrl } from "@/features/decisions/decision-model";
import { CallBar, CallTime } from "./call-controls";
import { askAgent, hangUp, startCall, useCall, yourVoice } from "./call-store";
import { lastWords, perMinute } from "./words";

type Agent = { id: string; name: string; kind: string };

/** Two soft shapes behind the face that grow with your voice. */
function VoiceRings({ index }: { index: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    let frame = 0;
    let shown = 0;
    const draw = () => {
      shown += (yourVoice() - shown) * 0.25;
      ref.current?.style.setProperty("--voice", shown.toFixed(3));
      frame = requestAnimationFrame(draw);
    };
    frame = requestAnimationFrame(draw);
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <span ref={ref} className="motion-reduce:[--voice:0]!">
      <FaceShape index={index} className="absolute inset-0 size-full opacity-13 [scale:calc(1.14+var(--voice,0)*0.24)]" />
      <FaceShape index={index} className="absolute inset-0 size-full opacity-24 [scale:calc(1.07+var(--voice,0)*0.12)]" />
    </span>
  );
}

/** White cards on the tinted room: the two grays of a card change places. */
const OnTint = ({ children, className = "" }: { children: ReactNode; className?: string }) => (
  <div className="contents [--on-tint:var(--card)] [--on-white:var(--fill)]">
    <div className={`[--card:var(--on-white)] [--fill:var(--on-tint)] ${className}`}>{children}</div>
  </div>
);

/** The call fills the place of the chat. The faces are the screen, and one big line says what you or the agent says. */
export function CallRoom({
  agents,
  members,
  steps,
  question,
  chatOpen,
  onToggleChat,
}: {
  /** The agent, or all agents of the channel. */
  agents: Agent[];
  members: Agent[];
  /** What the agent does now. */
  steps?: ReactNode;
  /** What needs a button of the person, next to the given face. */
  question?: (face: ReactNode) => ReactNode;
  chatOpen: boolean;
  onToggleChat: () => void;
}) {
  const { target, phase, problem, centsPerMinute, call, speaker } = useCall();
  if (!target) return null;
  const direct = !!target.agentId;
  const stuck = phase === "blocked" || phase === "failed";
  const faceState = (id: string): CallFaceState =>
    stuck ? "sleeps" : speaker?.memberId === id ? "speaks" : call?.working.includes(id) ? "thinks" : "listens";
  const face = (agent: Agent, className: string, state = faceState(agent.id)) => (
    <CallFace name={agent.name} index={agentIndex(members, agent.id)} state={state} className={className} />
  );
  const nameOf = (id?: string) => agents.find((agent) => agent.id === id)?.name;

  const { small, big, hint } = wordsOf();
  function wordsOf(): { small?: string; big: string; hint?: ReactNode } {
    if (stuck) return { big: phase === "blocked" ? "I cannot hear you." : "I cannot pick up.", hint: withSettingsLinks(problem) };
    if (phase === "permission") return { small: "Your browser asks once.", big: `Press Allow, and ${direct ? "I" : "we"} can hear you.` };
    if (!call) return { big: "One moment, I pick up." };
    const you = call.heard ? "You" : undefined;
    if (direct) {
      // The voice says "one moment" while the agent works, and its words stay until the person speaks.
      if (call.turn === "agent" && call.said) {
        return { small: speaker ? `Speak at any time, and ${target?.name} stops.` : undefined, big: lastWords(call.said.text) };
      }
      return { small: you, big: call.heard || "I am listening." };
    }
    if (speaker?.text) {
      return { small: call.heard ? `You: ${call.heard}` : undefined, big: speaker.text, hint: "Press another face to ask somebody else." };
    }
    if (call.unanswered?.undecided) {
      const { problem: why } = call.unanswered;
      const credit = why && creditUrl(why);
      return {
        small: "I cannot tell who you mean right now.",
        big: "Say a name, and that agent answers.",
        hint: why ? (
          <span className="flex flex-wrap items-center justify-center gap-3 rounded-[24px] bg-card px-5 py-2 text-sub text-ink has-[a]:pr-2">
            <span className="py-1.5">
              <strong>{withSettingsLinks(why)}</strong> The call goes on.
            </span>
            {credit ? (
              <Button kind="soft" size="sm" href={credit}>
                Add credit
              </Button>
            ) : null}
          </span>
        ) : undefined,
      };
    }
    const next = nameOf(call.askNext);
    const busy = call.working.map(nameOf).filter((name) => name !== undefined);
    return {
      small: you,
      big: call.heard || "We are listening.",
      hint: call.unanswered
        ? "You said this to somebody else, so nobody answers."
        : next
          ? `${next} answers what you say next.`
          : busy.length
            ? `One moment, ${new Intl.ListFormat("en").format(busy)} ${busy.length === 1 ? "looks" : "look"} at it.`
            : "Just talk. The right agent answers.",
    };
  }

  const [agent] = agents;
  // Before the call, what goes wrong with it comes first. The question waits in the chat too.
  const asked = call && question && agent;
  return (
    <section
      aria-label={`Call with ${target.name}`}
      className={`flex min-w-0 flex-1 flex-col items-center overflow-y-auto bg-tint-strong px-5 pt-4.5 pb-8 md:rounded-panel md:px-6.5 md:pb-6.5 ${chatOpen ? "max-md:hidden" : ""}`}
    >
      <header className="flex min-h-11 w-full items-center gap-3 max-md:flex-col max-md:gap-0">
        <h1 className="truncate text-title">{target.name}</h1>
        <p className="text-mute">
          <CallTime />
        </p>
      </header>

      <div className="flex w-full flex-1 flex-col items-center justify-center gap-3.5 py-4">
        {asked ? (
          <OnTint className="w-full max-w-215">
            {question(face(agents.find(({ id }) => call?.working.includes(id)) ?? agent, "size-18 md:size-29.5", "listens"))}
            <p className="mt-3 text-right text-sub text-mute">
              Please press a button. {direct ? target.name : "An agent"} does not take a spoken yes.
            </p>
          </OnTint>
        ) : direct && agent ? (
          <div className={`relative m-8.5 ${chatOpen ? "size-42.5" : "size-47.5 md:size-57.5"}`}>
            {phase === "live" && faceState(agent.id) === "listens" ? <VoiceRings index={agentIndex(members, agent.id)} /> : null}
            {face(agent, "size-full")}
          </div>
        ) : (
          <ul className="flex min-h-72 flex-wrap items-center justify-center gap-x-8.5 gap-y-5">
            {agents.map((item) => {
              const speaks = speaker?.memberId === item.id;
              const small = !!speaker || agents.length > 4 || chatOpen;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-label={`Ask ${item.name}`}
                    aria-pressed={call?.askNext === item.id}
                    disabled={!call}
                    onClick={() => askAgent(item.id)}
                    className={`flex flex-col items-center gap-3 rounded-group p-1.5 aria-pressed:bg-card ${speaks ? "text-section" : small ? "font-semibold text-mute" : "font-semibold"}`}
                  >
                    {face(item, `transition-[width,height] motion-reduce:transition-none ${speaks ? "size-35 md:size-52.5" : small ? "size-18 md:size-26" : "size-25 md:size-37.5"}`)}
                    {item.name}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {asked ? null : (
          <div aria-live="polite" className={`flex max-w-190 flex-col gap-2 text-center ${stuck ? "" : "min-h-29"}`}>
            {small ? <p className="line-clamp-2 text-[17px] leading-[25px] text-mute">{small}</p> : null}
            <p className="line-clamp-5 text-[24px] leading-[33px] font-bold text-balance md:text-[27px] md:leading-[37px]">{big}</p>
          </div>
        )}
        {!asked && hint ? <div className="max-w-115 text-center leading-[25px] text-mute">{hint}</div> : null}
        {!asked && direct && steps && !speaker ? <OnTint className="max-w-full [&>button]:rounded-bubble!">{steps}</OnTint> : null}
      </div>

      {stuck ? (
        <div className="flex flex-wrap justify-center gap-2.5">
          <Button kind="card" size="lg" onClick={hangUp}>
            Write instead
          </Button>
          <Button size="lg" onClick={() => void startCall(target)}>
            Try again
          </Button>
        </div>
      ) : call ? (
        <CallBar chatOpen={chatOpen} onToggleChat={onToggleChat} />
      ) : (
        <div className="flex flex-col items-center gap-4">
          {centsPerMinute ? <p className="text-sub text-mute">A call costs {perMinute(centsPerMinute)}</p> : null}
          <Button kind="card" onClick={hangUp}>
            Cancel
          </Button>
        </div>
      )}
    </section>
  );
}
