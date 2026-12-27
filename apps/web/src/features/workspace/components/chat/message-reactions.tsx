import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { MessageReaction } from "@ujima/shared/browser";

const list = new Intl.ListFormat("en");

export function MessageReactions({
  reactions,
  members,
}: {
  reactions: MessageReaction[];
  members: { id: string; name: string }[];
}) {
  const [open, setOpen] = useState<{ emoji: string; rect: DOMRect } | null>(null);
  useEffect(() => {
    if (!open) return;
    const hide = () => setOpen(null);
    window.addEventListener("scroll", hide, true);
    window.addEventListener("resize", hide);
    window.addEventListener("pointerdown", hide, true);
    return () => {
      window.removeEventListener("scroll", hide, true);
      window.removeEventListener("resize", hide);
      window.removeEventListener("pointerdown", hide, true);
    };
  }, [open]);

  const names = new Map<string, string[]>();
  for (const { emoji, memberId } of reactions) {
    const name = members.find((member) => member.id === memberId)?.name ?? "Former member";
    names.set(emoji, [...(names.get(emoji) ?? []), name]);
  }
  return (
    <ul className="mt-1 flex flex-wrap gap-1.5" aria-label="Reactions">
      {[...names].map(([emoji, who]) => {
        const label = list.format(who);
        const show = (button: HTMLButtonElement) => setOpen({ emoji, rect: button.getBoundingClientRect() });
        const rect = open?.emoji === emoji ? open.rect : null;
        return (
          <li key={emoji} className="flex">
            <button
              type="button"
              aria-label={`${label} reacted with ${emoji}`}
              className="inline-flex h-6.5 items-center gap-1 rounded-full bg-fill px-2.5 text-small hover:bg-fill-strong"
              onPointerEnter={(event) => { if (event.pointerType !== "touch") show(event.currentTarget); }}
              onPointerLeave={(event) => { if (event.pointerType !== "touch") setOpen(null); }}
              onFocus={(event) => show(event.currentTarget)}
              onClick={(event) => show(event.currentTarget)}
              onBlur={() => setOpen(null)}
              onKeyDown={(event) => { if (event.key === "Escape") setOpen(null); }}
            >
              {emoji}
              {who.length > 1 && <span className="text-xs font-bold text-mute">{who.length}</span>}
            </button>
            {rect && createPortal(
              <div
                role="tooltip"
                className="pointer-events-none fixed z-50 w-max max-w-[min(16rem,90vw)] -translate-x-1/2 rounded-xl border border-line bg-card px-3 py-2 text-center text-small font-semibold break-words text-ink shadow-lg"
                style={{
                  left: `clamp(min(9rem,50vw), ${rect.left + rect.width / 2}px, max(50vw,100vw - 9rem))`,
                  ...(rect.top > 100 ? { bottom: window.innerHeight - rect.top + 6 } : { top: rect.bottom + 6 }),
                }}
              >
                {label}
              </div>,
              document.body,
            )}
          </li>
        );
      })}
    </ul>
  );
}
