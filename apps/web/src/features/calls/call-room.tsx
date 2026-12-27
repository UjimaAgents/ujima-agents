"use client";

import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { useEffect, useRef, type ReactNode } from "react";
import { CallFace, FaceShape, agentIndex, type CallFaceState } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { creditUrl } from "@/features/decisions/decision-model";
import { CallBar, CallTime } from "./call-controls";
import { agentVoice, askAgent, hangUp, startCall, useCall, yourVoice } from "./call-store";
import { Captions } from "./captions";
import { perMinute } from "./words";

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

/** The call fills the place of the chat. The faces are the screen, and below them stands what you and the agents say. */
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
    <CallFace name={agent.name} index={agentIndex(members, agent.id)} state={state} loudness={agentVoice} className={className} />
  );
  const nameOf = (id?: string) => agents.find((agent) => agent.id === id)?.name;

  // In a channel, the words of the next agent are there while another one still speaks. They wait for their turn.
  const lines = (call?.lines ?? []).filter(({ text }, index, all) => text || index === all.length - 1);
  const speaking = direct ? -1 : lines.findLastIndex(({ memberId }) => memberId === speaker?.memberId);
  const said = speaking < 0 ? lines : lines.filter(({ memberId }, index) => index <= speaking || memberId === call?.personId);

  const { big, hint } = wordsOf();
  function wordsOf(): { big: string; hint?: ReactNode } {
    if (stuck) return { big: phase === "blocked" ? "I cannot hear you." : "I cannot pick up.", hint: withSettingsLinks(problem) };
    if (phase === "permission") return { big: `Press Allow, and ${direct ? "I" : "we"} can hear you.`, hint: "Your browser asks once." };
    if (!call) return { big: "One moment, I pick up." };
    const words = direct ? "I am listening." : "We are listening.";
    if (direct) return { big: words };
    if (speaker) return { big: words, hint: "Press another face to ask somebody else." };
    if (call.unanswered?.undecided) {
      const { problem: why } = call.unanswered;
      const credit = why && creditUrl(why);
      return {
        big: words,
        hint: (
          <span className="flex flex-col items-center gap-2">
            I cannot tell who you mean. Say a name, and that agent answers.
            {why ? (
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
            ) : null}
          </span>
        ),
      };
    }
    const next = nameOf(call.askNext);
    const busy = call.working.map(nameOf).filter((name) => name !== undefined);
    return {
      big: words,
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
      className={`flex min-w-0 flex-1 flex-col items-center gap-3 overflow-hidden bg-tint-strong px-5 pt-4.5 pb-8 md:rounded-panel md:px-6.5 md:pb-6.5 ${chatOpen ? "max-md:hidden" : ""}`}
    >
      <header className="flex min-h-11 w-full items-center gap-3 max-md:flex-col max-md:gap-0">
        <h1 className="truncate text-title">{target.name}</h1>
        <p className="text-mute">
          <CallTime />
        </p>
      </header>

      {/* Only this part scrolls, so the button that ends the call is always there. */}
      <div className="flex min-h-0 w-full flex-1 flex-col items-center gap-3.5 overflow-y-auto py-2 *:shrink-0 before:mt-auto after:mb-auto">
        {asked ? (
          <OnTint className="w-full max-w-215">
            {question(face(agents.find(({ id }) => call?.working.includes(id)) ?? agent, "size-18 md:size-29.5", "listens"))}
            <p className="mt-3 text-right text-sub text-mute">
              Please press a button. {direct ? target.name : "An agent"} does not take a spoken yes.
            </p>
          </OnTint>
        ) : direct && agent ? (
          <div className={`relative ${said.length ? "m-5 size-32" : "m-8.5 size-47.5 md:size-57.5"} transition-[width,height] motion-reduce:transition-none`}>
            {phase === "live" && faceState(agent.id) === "listens" ? <VoiceRings index={agentIndex(members, agent.id)} /> : null}
            {face(agent, "size-full")}
          </div>
        ) : (
          <ul className={`flex flex-wrap items-center justify-center gap-y-3 ${chatOpen || said.length ? `gap-x-2 text-sub ${chatOpen ? "min-h-36" : "min-h-46"}` : "min-h-60 gap-x-6"}`}>
            {agents.map((item) => {
              const speaks = speaker?.memberId === item.id;
              const small = !!speaker || said.length > 0 || agents.length > 4 || chatOpen;
              return (
                <li key={item.id}>
                  <button
                    type="button"
                    aria-label={`Ask ${item.name}`}
                    aria-pressed={call?.askNext === item.id}
                    disabled={!call}
                    onClick={() => askAgent(item.id)}
                    className={`flex flex-col items-center rounded-group p-1.5 ${chatOpen ? "gap-1.5" : "gap-3"} aria-pressed:bg-card ${speaks ? "text-section" : small ? "font-semibold text-mute" : "font-semibold"}`}
                  >
                    {face(item, `transition-[width,height] motion-reduce:transition-none ${speaks ? (chatOpen ? "size-24" : "size-28 md:size-32") : chatOpen ? "size-14" : small ? "size-16 md:size-20" : "size-25 md:size-37.5"}`)}
                    {item.name}
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {asked ? null : call && said.length ? (
          <Captions lines={said} personId={call.personId} nameOf={(id) => nameOf(id) ?? "Somebody"} />
        ) : (
          <p aria-live="polite" className="text-center text-title text-balance">
            {big}
          </p>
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
