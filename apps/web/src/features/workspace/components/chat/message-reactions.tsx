import type { MessageReaction } from "@ujima/shared/browser";

/** The emoji that members put on a message, under it. */
export function MessageReactions({
  reactions,
  members,
}: {
  reactions: MessageReaction[];
  members: { id: string; name: string }[];
}) {
  const names = new Map<string, string[]>();
  for (const { emoji, memberId } of reactions) {
    const name = members.find((member) => member.id === memberId)?.name ?? memberId;
    names.set(emoji, [...(names.get(emoji) ?? []), name]);
  }
  return (
    <ul className="mt-1 flex flex-wrap gap-1.5" aria-label="Reactions">
      {[...names].map(([emoji, who]) => {
        const label = `${new Intl.ListFormat("en").format(who)} reacted with ${emoji}`;
        return (
          <li
            key={emoji}
            title={label}
            aria-label={label}
            className="inline-flex h-6.5 items-center gap-1 rounded-full bg-fill px-2.5 text-small"
          >
            <span aria-hidden="true">{emoji}</span>
            {who.length > 1 ? (
              <span aria-hidden="true" className="text-xs font-bold text-mute">
                {who.length}
              </span>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}
