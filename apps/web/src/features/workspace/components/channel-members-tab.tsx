"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Plus, X } from "lucide-react";
import type { BootstrapResponse } from "@ujima/api-schema";
import type { ChannelMemberMode } from "@ujima/shared";
import { MemberFace } from "@/components/ui/agent-face";
import { Button, IconButton } from "@/components/ui/button";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { roleTitle } from "@/features/team/role-title";
import { clientFetchJson, clientFetchVoid } from "@/lib/client-api";
import { useFaceState } from "../hooks/use-face-state";

type Channel = BootstrapResponse["channels"][number];
type Member = BootstrapResponse["members"][number];

interface MemberMode {
  channelId: string;
  memberId: string;
  mode: ChannelMemberMode;
}

const MODES: Record<ChannelMemberMode, { label: string; description: string }> = {
  active: { label: "Always", description: "Answers every message." },
  passive: { label: "If named", description: "Reads along and answers when you @mention it." },
  muted: { label: "Never", description: "Stays out of this channel." },
  temp_disable: { label: "Paused", description: "Switched off for now." },
};

function normalizeMemberIds(memberIds: string[]): string[] {
  return [...new Set(memberIds)].sort();
}

function sameMemberIds(left: string[], right: string[]): boolean {
  return left.length === right.length && left.every((memberId, index) => memberId === right[index]);
}

function sortMembers(left: Member, right: Member): number {
  if (left.kind === right.kind) {
    return left.name.localeCompare(right.name);
  }
  return left.kind === "agent" ? -1 : 1;
}

export function ChannelMembersTab({
  organizationId,
  channel,
  members,
  agentsDecide,
  onSaved,
}: {
  organizationId?: string;
  channel: Channel;
  members: Member[];
  /** Decisions are on. */
  agentsDecide: boolean;
  onSaved: (memberIds: string[]) => void;
}) {
  const modes = agentsDecide
    ? { ...MODES, active: { label: "When it helps", description: "Answers when a message fits it." } }
    : MODES;
  const knownMemberIds = useMemo(() => new Set(members.map((member) => member.id)), [members]);
  const savedMemberIds = useMemo(
    () => normalizeMemberIds(channel.memberIds.filter((memberId) => knownMemberIds.has(memberId))),
    [channel.memberIds, knownMemberIds],
  );
  const [draftMemberIds, setDraftMemberIds] = useState(savedMemberIds);
  // Resync the draft during render when the saved members change, so it lands before the next paint.
  const [lastSyncedSavedIds, setLastSyncedSavedIds] = useState(savedMemberIds);
  if (savedMemberIds !== lastSyncedSavedIds) {
    setLastSyncedSavedIds(savedMemberIds);
    setDraftMemberIds(savedMemberIds);
  }
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [memberModes, setMemberModes] = useState<Map<string, ChannelMemberMode>>(new Map());
  const [loadingModes, setLoadingModes] = useState(true);
  const [savingMode, setSavingMode] = useState<string | undefined>();
  const modesFetched = useRef(false);
  const faceState = useFaceState();

  const selectedMemberIds = useMemo(() => new Set(draftMemberIds), [draftMemberIds]);
  const selectedMembers = useMemo(
    () => members.filter((member) => selectedMemberIds.has(member.id)).sort(sortMembers),
    [members, selectedMemberIds],
  );
  const availableMembers = useMemo(
    () => members.filter((member) => !selectedMemberIds.has(member.id)).sort(sortMembers),
    [members, selectedMemberIds],
  );
  const dirty = !sameMemberIds(savedMemberIds, draftMemberIds);

  // Fetch member modes on mount
  useEffect(() => {
    if (!organizationId || modesFetched.current) return;
    modesFetched.current = true;
    setLoadingModes(true);
    void (async () => {
      try {
        const modes = await clientFetchJson<MemberMode[]>(
          `/api/orgs/${encodeURIComponent(organizationId)}/channels/${encodeURIComponent(channel.id)}/modes`,
          {},
          "Unable to load channel member modes.",
        );
        setMemberModes(new Map(modes.map((m) => [m.memberId, m.mode])));
      } finally {
        setLoadingModes(false);
      }
    })();
  }, [organizationId, channel.id]);

  const setMode = useCallback(async (memberId: string, mode: ChannelMemberMode) => {
    if (!organizationId) return;
    setSavingMode(memberId);
    try {
      await clientFetchVoid(
        `/api/orgs/${encodeURIComponent(organizationId)}/channels/${encodeURIComponent(channel.id)}/modes`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ memberId, mode }),
        },
        "Unable to update channel member mode.",
      );
      setMemberModes((prev) => {
        const next = new Map(prev);
        next.set(memberId, mode);
        return next;
      });
    } finally {
      setSavingMode(undefined);
    }
  }, [organizationId, channel.id]);

  const toggleMember = useCallback((memberId: string) => {
    setDraftMemberIds((current) => {
      const next = new Set(current);
      if (next.has(memberId)) {
        next.delete(memberId);
      } else {
        next.add(memberId);
      }
      return normalizeMemberIds([...next]);
    });
  }, []);

  const save = useCallback(async () => {
    if (!organizationId || !dirty || saving) return;
    setSaving(true);
    setError(undefined);
    const nextMemberIds = normalizeMemberIds(draftMemberIds);
    try {
      const body = await clientFetchJson<Channel>(
        `/api/orgs/${encodeURIComponent(organizationId)}/channels/${encodeURIComponent(channel.id)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ memberIds: nextMemberIds }),
        },
        "Unable to update channel members.",
      );
      const nextSavedMemberIds = normalizeMemberIds(body.memberIds);
      setDraftMemberIds(nextSavedMemberIds);
      onSaved(nextSavedMemberIds);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to update channel members.");
    } finally {
      setSaving(false);
    }
  }, [channel.id, dirty, draftMemberIds, organizationId, onSaved, saving]);

  const addLabel = availableMembers.every((member) => member.kind === "agent") ? "Add agent" : "Add member";

  return (
    <div className="flex flex-col gap-2 px-4">
      <h3 className="text-small font-medium text-faint">Members, and when they answer</h3>
      {error ? <Notice kind="bad" title={error} /> : null}
      {selectedMembers.length === 0 ? <p className="text-sub text-mute">No members yet.</p> : null}
      <ul className="-mx-2 flex flex-col gap-0.5">
        {selectedMembers.map((member) => {
          const mode = memberModes.get(member.id) ?? "active";
          return (
            <li key={member.id} className="flex items-center gap-2.5 py-1.75 pl-2">
              <MemberFace member={member} members={members} state={faceState(member.id)} size={38} />
              <span className="min-w-0 flex-1 leading-5">
                <strong className="block truncate">{member.name}</strong>
                <span className="block truncate text-sub text-mute">{roleTitle(member.roleName, [])}</span>
              </span>
              {member.kind === "agent" ? (
                <Menu
                  label={`When ${member.name} answers`}
                  trigger={(props) => (
                    <Button kind="soft" size="sm" busy={savingMode === member.id} disabled={loadingModes} {...props}>
                      <span className="sr-only">{member.name} answers: </span>
                      {modes[mode].label}
                      <ChevronDown aria-hidden="true" />
                    </Button>
                  )}
                >
                  {(Object.keys(modes) as ChannelMemberMode[]).map((option) => (
                    <MenuItem
                      key={option}
                      description={modes[option].description}
                      selected={option === mode}
                      onClick={() => void setMode(member.id, option)}
                    >
                      {modes[option].label}
                    </MenuItem>
                  ))}
                </Menu>
              ) : null}
              <IconButton label={`Remove ${member.name} from ${channel.name}`} disabled={saving} onClick={() => toggleMember(member.id)}>
                <X />
              </IconButton>
            </li>
          );
        })}
      </ul>
      <div className="flex gap-2">
        {availableMembers.length > 0 ? (
          <Menu
            label={addLabel}
            align="start"
            className="flex-1"
            panelClassName="w-full"
            trigger={(props) => (
              <Button kind="soft" className="w-full" disabled={saving} {...props}>
                <Plus aria-hidden="true" />
                {addLabel}
              </Button>
            )}
          >
            {availableMembers.map((member) => (
              <MenuItem
                key={member.id}
                icon={
                  <span className="flex [&_svg]:size-7!">
                    <MemberFace member={member} members={members} size={28} />
                  </span>
                }
                description={roleTitle(member.roleName, [])}
                onClick={() => toggleMember(member.id)}
              >
                {member.name}
              </MenuItem>
            ))}
          </Menu>
        ) : null}
        {dirty ? (
          <Button busy={saving} disabled={!organizationId} onClick={() => void save()}>
            Save
          </Button>
        ) : null}
      </div>
    </div>
  );
}
