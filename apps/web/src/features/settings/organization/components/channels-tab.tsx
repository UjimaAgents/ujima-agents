"use client";

import { AgentFace, agentIndex } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { MenuItem, MoreMenu } from "@/components/ui/menu";
import { Group, Row } from "@/components/ui/parts";
import { Hash, Plus, Trash2 } from "lucide-react";
import { useState, useCallback, useMemo, memo } from "react";
import type { OrganizationSettingsResponse } from "@ujima/api-schema";
import { settingsFetch, settingsFetchVoid } from "@/features/settings/shared/settings-api";
import { SettingsTabActions } from "@/features/settings/shared/settings-layout";
import { ChannelFormModal } from "./channels/channel-form-modal";

type Channel = NonNullable<OrganizationSettingsResponse["channels"]>[number];

export const ChannelsTab = memo(function ChannelsTab({
  orgId,
  members,
  channels: initialChannels,
  onChannelsChange,
}: {
  orgId: string;
  members: NonNullable<OrganizationSettingsResponse["members"]>;
  channels: Channel[];
  onChannelsChange: (channels: Channel[]) => void;
}) {
  const [channels, setChannels] = useState(initialChannels);
  /** The channel that the dialog edits, or "new". */
  const [form, setForm] = useState<Channel | "new" | null>(null);
  const editingChannel = form === "new" ? null : form;
  const [deleteTarget, setDeleteTarget] = useState<Channel | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const groupChannels = useMemo(
    () => channels.filter((c) => c.kind === "group" || c.kind === "general"),
    [channels],
  );

  const updateChannels = useCallback((next: Channel[]) => {
    setChannels(next);
    onChannelsChange(next);
  }, [onChannelsChange]);

  const createChannel = useCallback(async (name: string, topic: string) => {
    if (!orgId) return;
    const created = await settingsFetch<Channel>(
      `/api/orgs/${encodeURIComponent(orgId)}/channels`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, topic }),
      },
      "Failed to create channel.",
    );
    updateChannels([...channels, created]);
  }, [orgId, channels, updateChannels]);

  const saveEdit = useCallback(async (name: string, topic: string, volunteers: boolean) => {
    if (!editingChannel || !orgId) return;
    await settingsFetch(
      `/api/orgs/${encodeURIComponent(orgId)}/channels/${encodeURIComponent(editingChannel.id)}`,
      {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, topic, volunteers }),
      },
      "Failed to update channel.",
    );
    updateChannels(
      channels.map((c) =>
        c.id === editingChannel.id ? { ...c, name, topic, volunteers } : c,
      ),
    );
  }, [editingChannel, orgId, channels, updateChannels]);

  const deleteChannel = useCallback(async () => {
    if (!deleteTarget || !orgId) return;
    setDeleting(true);
    setError(null);
    try {
      await settingsFetchVoid(
        `/api/orgs/${encodeURIComponent(orgId)}/channels/${encodeURIComponent(deleteTarget.id)}`,
        { method: "DELETE" },
        "Failed to delete channel.",
      );
      updateChannels(channels.filter((c) => c.id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete.");
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, orgId, channels, updateChannels]);

  const addButton = (
    <Button onClick={() => setForm("new")}>
      <Plus />
      New channel
    </Button>
  );

  return (
    <>
      <SettingsTabActions>{addButton}</SettingsTabActions>

      {groupChannels.length === 0 ? (
        <EmptyState
          icon={Hash}
          title="No channels"
          description="Create channels for your team to work together."
          action={addButton}
        />
      ) : (
        <Group>
          {groupChannels.map((channel) => (
            <Row
              key={channel.id}
              className="pl-5"
              primary={`#${channel.name}`}
              secondary={channel.topic}
              actions={
                <>
                  <span className="mr-2.5 flex gap-0.75">
                    {members
                      .filter((m) => m.kind === "agent" && !m.retiredAt && channel.memberIds.includes(m.id))
                      .map((m) => (
                        <AgentFace key={m.id} name={m.name} index={agentIndex(members, m.id)} size={22} />
                      ))}
                  </span>
                  <Button kind="soft" size="sm" aria-label={`Edit ${channel.name}`} onClick={() => setForm(channel)}>
                    Edit
                  </Button>
                  {channel.kind !== "general" ? (
                    <MoreMenu name={channel.name}>
                      <MenuItem danger icon={<Trash2 />} onClick={() => setDeleteTarget(channel)}>
                        Delete channel
                      </MenuItem>
                    </MoreMenu>
                  ) : (
                    <span className="w-10" />
                  )}
                </>
              }
            />
          ))}
        </Group>
      )}

      {form ? (
        <ChannelFormModal
          channel={editingChannel}
          onClose={() => setForm(null)}
          onSubmit={editingChannel ? saveEdit : createChannel}
        />
      ) : null}

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        onClose={() => {
          setDeleteTarget(null);
          setError(null);
        }}
        title={`Delete #${deleteTarget?.name}?`}
        message="The channel and its messages are deleted. You cannot undo this."
        confirmLabel="Delete channel"
        danger
        busy={deleting}
        errorMessage={error ?? undefined}
        onConfirm={deleteChannel}
      />
    </>
  );
});
