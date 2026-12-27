import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { ChevronDown } from "lucide-react";
import type { MessageTakenBy as TakenBy } from "@ujima/shared/browser";
import { AgentFace, agentIndex } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { creditUrl } from "@/features/decisions/decision-model";
import { PROVIDER_SETTINGS_HREF } from "@/features/workspace/run-failure";

const PILL = "flex max-w-full flex-wrap items-center gap-2 rounded-2xl bg-fill py-1 pr-3 pl-1.5 text-small";

/** Under a message: which agents a decision model woke for it, or why it woke all of them. */
export function MessageTakenBy({
  takenBy: { memberIds, problem },
  members,
  others,
  onAskToo,
}: {
  takenBy: TakenBy;
  members: { id: string; name: string; kind: string }[];
  /** The agents in this channel that did not wake. */
  others: { id: string; name: string }[];
  onAskToo?: (name: string) => void;
}) {
  const takers = members.filter(({ id }) => memberIds.includes(id));
  const faces = (
    <span className="flex -space-x-1.5" aria-hidden="true">
      {takers.slice(0, 4).map(({ id, name }) => (
        <AgentFace key={id} name={name} index={agentIndex(members, id)} size={22} state="waiting" />
      ))}
    </span>
  );
  if (problem) {
    const credit = creditUrl(problem);
    return (
      <div className={PILL}>
        {faces}
        <span>
          <strong>Everyone answers this one.</strong> {withSettingsLinks(problem)}
        </span>
        <Button kind="card" size="xs" href={credit ?? PROVIDER_SETTINGS_HREF}>
          {credit ? "Add credit" : "Settings"}
        </Button>
      </div>
    );
  }
  if (takers.length === 0) return null;
  const names = new Intl.ListFormat("en").format(takers.map(({ name }) => name));
  const line = (
    <>
      {faces}
      <span>
        <strong>{names}</strong> <span className="text-mute">{takers.length === 1 ? "takes" : "take"} this</span>
      </span>
    </>
  );
  if (others.length === 0 || !onAskToo) return <div className={PILL}>{line}</div>;
  return (
    <Menu
      label="Ask another agent too"
      panelClassName="w-60"
      // The rows below lie on top of this one.
      side="top"
      trigger={(props) => (
        <button type="button" title="Ask another agent too" className={`${PILL} hover:bg-fill-strong`} {...props}>
          {line}
          <ChevronDown className="size-3.5 text-mute" aria-hidden="true" />
        </button>
      )}
    >
      {others.map(({ id, name }) => (
        <MenuItem
          key={id}
          icon={<AgentFace name={name} index={agentIndex(members, id)} size={26} />}
          onClick={() => onAskToo(name)}
        >
          Ask {name} too
        </MenuItem>
      ))}
    </Menu>
  );
}
