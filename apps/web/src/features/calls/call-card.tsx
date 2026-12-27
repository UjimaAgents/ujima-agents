"use client";

import { useState } from "react";
import { Phone } from "lucide-react";
import type { CallRecord } from "@ujima/shared/browser";
import { AgentFace, PersonFace, agentIndex } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Tile } from "@/components/ui/parts";
import { useWorkspaceStore } from "@/features/workspace/workspace-store";
import { callSummary } from "./words";

/** What stays in the chat after a call, on the side of the person who called. */
export function CallCard({ call, called, selfId }: { call: CallRecord; /** The name of the agent or channel. */ called: string; selfId?: string }) {
  const [reading, setReading] = useState(false);
  const members = useWorkspaceStore((state) => state.members);
  const caller = call.personId === selfId ? "You" : (members.find(({ id }) => id === call.personId)?.name ?? "Somebody");
  const title = `${caller} called ${called}`;
  return (
    <div className={`${call.personId === selfId ? "ml-auto" : "mr-auto"} flex w-full max-w-115 items-center gap-3 rounded-group bg-fill px-4 py-3 [&>span:first-child]:bg-card`}>
      <Tile icon={Phone} />
      <p className="min-w-0 flex-1 leading-[21px]">
        <strong className="block truncate font-extrabold">{title}</strong>
        <span className="text-sub text-mute">{callSummary(call)}</span>
      </p>
      {call.lines.length ? (
        <Button kind="card" size="sm" onClick={() => setReading(true)}>
          Read the call
        </Button>
      ) : null}
      <Modal isOpen={reading} onClose={() => setReading(false)} title={title}>
        <ul className="flex flex-col gap-4">
          {call.lines.map(({ memberId, text }, index) => {
            const member = members.find(({ id }) => id === memberId);
            const name = member?.name ?? "Somebody";
            return (
              <li key={index} className="flex gap-3">
                {member?.kind === "agent" ? (
                  <AgentFace name={name} index={agentIndex(members, memberId)} size={34} state="waiting" />
                ) : (
                  <PersonFace name={name} size={34} />
                )}
                <p className="min-w-0 flex-1 leading-[23px]">
                  <strong className="block">{name}</strong>
                  {text}
                </p>
              </li>
            );
          })}
        </ul>
      </Modal>
    </div>
  );
}
