"use client";

import { idleVoiceLevels, VOICE_INPUT_BAR_COUNT } from "./voice-input-support";

export function VoiceInputWaves({ levels }: { levels?: readonly number[] }) {
  const bars = levels && levels.length === VOICE_INPUT_BAR_COUNT ? levels : idleVoiceLevels();

  return (
    <div className="flex size-8 shrink-0 items-center justify-center gap-0.5" aria-hidden>
      {bars.map((level, index) => (
        <span
          key={index}
          className="block h-3.5 w-0.75 rounded-full bg-accent will-change-transform"
          style={{ transform: `scaleY(${(0.22 + level * 0.92).toFixed(3)})`, opacity: 0.5 + level * 0.5 }}
        />
      ))}
    </div>
  );
}
