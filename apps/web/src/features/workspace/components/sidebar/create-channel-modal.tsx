"use client";

import { useState } from "react";
import { Button } from "@/components/ui/button";
import { FieldShell, TextInput } from "@/components/ui/form-fields";
import { Modal } from "@/components/ui/modal";
import type { SelectedConversation } from "../../types";

interface CreateChannelModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCreateChannel: (name: string) => Promise<SelectedConversation | null>;
  onSelect: (created: SelectedConversation) => void;
}

export function CreateChannelModal({
  isOpen,
  onClose,
  onCreateChannel,
  onSelect,
}: CreateChannelModalProps) {
  const [newChannelName, setNewChannelName] = useState("");
  const [isSavingChannel, setIsSavingChannel] = useState(false);
  const [channelError, setChannelError] = useState<string | null>(null);

  const handleClose = () => {
    setNewChannelName("");
    setChannelError(null);
    onClose();
  };

  const create = async () => {
    setChannelError(null);
    setIsSavingChannel(true);
    try {
      const created = await onCreateChannel(newChannelName);
      if (!created) throw new Error("Unable to create channel.");
      handleClose();
      onSelect(created);
    } catch (err) {
      setChannelError(err instanceof Error ? err.message : "Unable to create channel.");
    } finally {
      setIsSavingChannel(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="New channel"
      contentClassName="max-w-135"
      footer={
        <>
          <Button kind="soft" onClick={handleClose}>
            Cancel
          </Button>
          <Button busy={isSavingChannel} disabled={!newChannelName} onClick={() => void create()}>
            Create channel
          </Button>
        </>
      }
    >
      <FieldShell label="Name" htmlFor="channelName" error={channelError ?? undefined}>
        <TextInput
          id="channelName"
          autoFocus
          placeholder="help-pages"
          value={newChannelName}
          onChange={(event) => setNewChannelName(event.target.value.toLowerCase().replace(/\s+/g, "-"))}
        />
      </FieldShell>
    </Modal>
  );
}
