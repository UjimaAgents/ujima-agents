"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldShell, TextInput } from "@/components/ui/form-fields";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";

/** A new channel, or the name and description of an existing one. */
export function ChannelFormModal({
  channel,
  onClose,
  onSubmit,
}: {
  channel: { name: string; topic?: string; volunteers?: boolean } | null;
  onClose: () => void;
  onSubmit: (name: string, topic: string, volunteers: boolean) => Promise<void>;
}) {
  const [name, setName] = useState(channel?.name ?? "");
  const [topic, setTopic] = useState(channel?.topic ?? "");
  const [volunteers, setVolunteers] = useState(channel?.volunteers ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // A new name is written the way a channel is spelled; an existing one is only trimmed.
  const normalize = (value: string) => (channel ? value : value.trimStart().toLowerCase().replace(/\s+/g, "-"));

  const handleSubmit = async () => {
    const trimmedName = normalize(name).trim();
    if (!trimmedName) return;
    setSaving(true);
    setError(null);
    try {
      await onSubmit(trimmedName, topic.trim(), volunteers);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save.");
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={channel ? "Edit channel" : "New channel"}
      contentClassName="max-w-110"
      footer={
        <>
          <Button kind="soft" onClick={onClose}>
            Cancel
          </Button>
          <Button busy={saving} disabled={!name.trim()} onClick={() => void handleSubmit()}>
            {channel ? "Save" : "Create channel"}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4.5">
        <FieldShell label="Name" htmlFor="channel-name">
          <TextInput
            id="channel-name"
            value={name}
            onChange={(e) => setName(normalize(e.target.value))}
            placeholder="marketing-plan"
          />
        </FieldShell>
        <FieldShell label="Description" htmlFor="channel-topic">
          <TextInput
            id="channel-topic"
            value={topic}
            onChange={(e) => setTopic(e.target.value)}
            placeholder="What is this channel for?"
          />
        </FieldShell>
        {channel ? (
        <label className="ml-1 flex items-start gap-2 text-sub text-mute">
          <input
            type="checkbox"
            checked={volunteers}
            className="mt-0.5 size-4.5 accent-accent"
            onChange={(e) => setVolunteers(e.target.checked)}
          />
          When a message starts larger work, like a sprint or a launch, let every idle agent read it and start its own part.
          Each agent that reads it is an extra run.
        </label>
        ) : null}
        {error ? <Notice kind="bad" title={error} /> : null}
      </div>
    </Modal>
  );
}
