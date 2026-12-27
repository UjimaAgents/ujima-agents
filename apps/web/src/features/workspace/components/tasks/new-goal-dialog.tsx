"use client";

import { useState } from "react";
import type { BootstrapResponse } from "@ujima/api-schema";
import { Button } from "@/components/ui/button";
import { FieldShell, TextArea } from "@/components/ui/form-fields";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Select } from "@/components/ui/select";
import { clientFetchJson } from "@/lib/client-api";
import { jsonRequest } from "@/lib/json-request";
import { buildConversationMessagePayload, resolveConversationTransport } from "../../conversation-transport";
import type { SelectedConversation } from "../../types";
import { visibleWorkspaceChannels } from "../../workspace-channels";

/** Sends a goal to an agent or a channel, and opens that chat. */
export function NewGoalDialog({
  bootstrap,
  channels,
  members,
  onSent,
  onClose,
}: {
  bootstrap: BootstrapResponse;
  channels: BootstrapResponse["channels"];
  members: BootstrapResponse["members"];
  onSent: (conversation: SelectedConversation) => void;
  onClose: () => void;
}) {
  const selfId = bootstrap.auth.member?.id ?? "";
  const targets: SelectedConversation[] = [
    ...members.filter((member) => member.kind === "agent").map(({ id, name }) => ({ type: "agent" as const, id, name })),
    ...visibleWorkspaceChannels(channels)
      .filter((channel) => !channel.memberIds || channel.memberIds.includes(selfId))
      .map(({ id, name }) => ({ type: "channel" as const, id, name })),
  ];
  const [goal, setGoal] = useState("");
  const [targetId, setTargetId] = useState(targets[0]?.id ?? "");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const target = targets.find((item) => item.id === targetId);

  const send = async () => {
    const transport = target && resolveConversationTransport(bootstrap, target);
    if (!transport || !goal.trim() || sending) return;
    setSending(true);
    setError(undefined);
    try {
      await clientFetchJson(
        "/api/messages",
        jsonRequest(
          "POST",
          buildConversationMessagePayload(transport, target.type, target.id, selfId, goal.trim(), undefined, undefined, { goalMode: true }),
        ),
        "Unable to send the goal.",
      );
      onSent(target);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to send the goal.");
      setSending(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="New goal"
      footer={
        <Button busy={sending} disabled={!goal.trim() || !target} onClick={() => void send()}>
          Give goal
        </Button>
      }
    >
      <div className="flex flex-col gap-4.5">
        {error ? <Notice kind="bad" title={error} /> : null}
        <FieldShell label="What do you want done?" htmlFor="goal-text">
          <TextArea
            id="goal-text"
            rows={4}
            autoFocus
            value={goal}
            placeholder="Add a dark theme to the website and test it"
            onChange={(event) => setGoal(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) void send();
            }}
          />
        </FieldShell>
        <FieldShell label="Who leads it?" htmlFor="goal-target">
          <Select
            id="goal-target"
            ariaLabel="Who leads it?"
            value={targetId}
            onChange={(event) => setTargetId(event.target.value)}
            options={targets.map((item) => ({ value: item.id, label: item.type === "channel" ? `#${item.name}` : item.name }))}
          />
        </FieldShell>
      </div>
    </Modal>
  );
}
