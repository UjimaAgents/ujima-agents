"use client";

import { useEffect, useRef, useState } from "react";
import type { Call } from "@ujima/shared/browser";
import { voiceProgress } from "./call-store";
import { wordsUntil } from "./words";

/** After this time without sound, the words come alone. */
const SILENT_MS = 1_500;
const STEP_MS = 60;

/** The daemon has the words of an agent before you hear them. They appear when its voice says them. */
function Spoken({ text }: { text: string }) {
  const [shown, setShown] = useState(0);
  const newest = useRef(text);
  useEffect(() => {
    newest.current = text;
  }, [text]);
  useEffect(() => {
    const begun = Date.now();
    let count = 0;
    /** The sound that plays now, and how many letters stood there before it. */
    let part: { startedAt: number; from: number } | undefined;
    const timer = setInterval(() => {
      const { known, now } = voiceProgress();
      if (now) {
        if (part?.startedAt !== now.startedAt) part = { startedAt: now.startedAt, from: count };
        count = Math.max(count, wordsUntil(newest.current, part.from, now.share));
      } else if (!known || part || Date.now() - begun > SILENT_MS) count = newest.current.length;
      setShown(count);
    }, STEP_MS);
    return () => clearInterval(timer);
  }, []);
  return text.slice(0, shown).trim() || "…";
}

/** What everybody says, while they say it. Words never move once they stand there, and the newest line stays in view. */
export function Captions({ lines, personId, nameOf }: { lines: Call["lines"]; personId: string; nameOf: (id: string) => string }) {
  return (
    <div
      aria-live="polite"
      className="@container flex min-h-34 w-full max-w-170 shrink! grow basis-0 flex-col-reverse overflow-y-auto overscroll-contain [mask-image:linear-gradient(transparent,black_1.25rem)] [scrollbar-width:none]"
    >
      <ol className="mb-auto flex flex-col gap-3 py-4 text-[clamp(16px,4.6cqw,23px)] leading-[1.4] font-semibold">
        {lines.map(({ memberId, text, at }, index) => {
          const newest = index === lines.length - 1;
          return (
            <li key={at} className={`wrap-break-word transition-colors ${newest ? "text-ink" : "text-mute"}`}>
              <span className={`block text-sub font-bold ${newest ? "text-accent-ink" : ""}`}>{memberId === personId ? "You" : nameOf(memberId)}</span>
              {newest && memberId !== personId ? <Spoken text={text} /> : text || "…"}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
