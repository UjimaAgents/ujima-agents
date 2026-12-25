"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { MoreHorizontal, Plus } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { FieldShell, TextArea, TextInput } from "@/components/ui/form-fields";
import { Menu, MenuItem } from "@/components/ui/menu";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Chip, Group, Loading, Row, Toggle } from "@/components/ui/parts";
import { SettingsTabActions } from "@/features/settings/shared/settings-layout";
import { settingsFetch, settingsFetchVoid } from "@/features/settings/shared/settings-api";

interface ProcedureSummary {
  scope: "org" | "channel" | "agent";
  scopeId: string;
  name: string;
  description: string;
  version: number;
  enforced: boolean;
  createdAt: string;
  updatedAt: string;
  updatedBy: string;
}

interface ProcedureDetail extends ProcedureSummary {
  body: string;
  createdBy: string;
}

interface ListResponse {
  procedures: ProcedureSummary[];
}

interface DetailResponse {
  procedure: ProcedureDetail;
}

export interface CultureTabProps {
  organizationId: string;
  channelId: string | null;
  members?: readonly { id: string; name: string }[];
}

function endpointBase(channelId: string | null): string {
  return channelId
    ? `/api/channels/${encodeURIComponent(channelId)}/culture`
    : `/api/settings/culture`;
}

function formatProcedureName(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 64);
}

/** The stored name is a file name; people read it as a title. */
function ruleTitle(name: string): string {
  const words = name.replaceAll("-", " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function formatDate(value: string): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString("en-GB", { day: "numeric", month: "long", year: sameYear ? undefined : "numeric" });
}

export const CultureTab = memo(function CultureTab({ organizationId, channelId, members }: CultureTabProps) {
  const [items, setItems] = useState<ProcedureSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<{
    name: string;
    body: string;
    description: string;
    enforced: boolean;
    existing: boolean;
  } | null>(null);
  const [busy, setBusy] = useState(false);
  const [pendingRemove, setPendingRemove] = useState<string | null>(null);
  const inflightRef = useRef<AbortController | null>(null);

  const isOrg = channelId === null;
  const base = useMemo(() => endpointBase(channelId), [channelId]);
  const memberNames = useMemo(
    () => new Map((members ?? []).map((member) => [member.id, member.name])),
    [members],
  );

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    inflightRef.current?.abort();
    const ac = new AbortController();
    inflightRef.current = ac;
    setLoading(true);
    try {
      const body = await settingsFetch<ListResponse>(
        `${base}?organizationId=${encodeURIComponent(organizationId)}`,
        { signal: ac.signal },
        "Failed to load",
      );
      setItems(body.procedures ?? []);
      setError(null);
    } catch (err) {
      if ((err as { name?: string }).name === "AbortError") return;
      setError(err instanceof Error ? err.message : "Failed to load.");
    } finally {
      setLoading(false);
    }
  }, [base, organizationId]);

  useEffect(() => {
    const initial = setTimeout(() => void refresh(), 0);
    return () => {
      clearTimeout(initial);
      inflightRef.current?.abort();
    };
  }, [refresh]);

  const beginAdd = useCallback(() => {
    setError(null);
    setEditing({
      name: "",
      body: "",
      description: "",
      enforced: false,
      existing: false,
    });
  }, []);

  const beginEdit = useCallback(async (name: string) => {
    setError(null);
    try {
      const body = await settingsFetch<DetailResponse>(
        `${base}/${encodeURIComponent(name)}?organizationId=${encodeURIComponent(organizationId)}`,
        {},
        "Failed to load the rule",
      );
      setEditing({
        name: body.procedure.name,
        description: body.procedure.description,
        body: body.procedure.body,
        enforced: body.procedure.enforced,
        existing: true,
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load the rule.",
      );
    }
  }, [base, organizationId]);

  const cancelEdit = useCallback(() => {
    setEditing(null);
    setError(null);
  }, []);
  const cancelRemove = useCallback(() => {
    setPendingRemove(null);
    setError(null);
  }, []);

  const submit = useCallback(async () => {
    if (!editing) return;
    const name = formatProcedureName(editing.name);
    if (!name) {
      setError("Name is required.");
      return;
    }
    if (editing.description.trim().length < 1) {
      setError("Description is required.");
      return;
    }
    if (editing.body.trim().length < 1) {
      setError("Rule is required.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await settingsFetch<unknown>(base, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId,
          name,
          description: editing.description.trim(),
          body: editing.body,
          enforced: isOrg ? editing.enforced : false,
        }),
      }, "Save failed");
      setEditing(null);
      void refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setBusy(false);
    }
  }, [editing, base, organizationId, isOrg, refresh]);

  const remove = useCallback(async () => {
    if (!pendingRemove) return;
    const name = pendingRemove;
    setBusy(true);
    setError(null);
    try {
      await settingsFetchVoid(
        `${base}/${encodeURIComponent(name)}?organizationId=${encodeURIComponent(organizationId)}`,
        { method: "DELETE" },
        "Remove failed",
      );
      setPendingRemove(null);
      void refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Remove failed.");
    } finally {
      setBusy(false);
    }
  }, [pendingRemove, base, organizationId, refresh]);

  const sortedItems = useMemo(
    () => [...items].sort((a, b) => a.name.localeCompare(b.name)),
    [items],
  );
  const changed = (item: ProcedureSummary) =>
    `Changed by ${memberNames.get(item.updatedBy) ?? "Unknown member"}, ${formatDate(item.updatedAt)}, version ${item.version}`;
  const enforcedChip = (item: ProcedureSummary) => (item.enforced ? <Chip tone="you">Enforced</Chip> : null);
  const moreMenu = (item: ProcedureSummary, withEdit: boolean) => (
    <Menu
      label={`More for ${ruleTitle(item.name)}`}
      panelClassName="w-44"
      trigger={(props) => (
        <IconButton label={`More for ${ruleTitle(item.name)}`} {...props}>
          <MoreHorizontal />
        </IconButton>
      )}
    >
      {withEdit ? <MenuItem onClick={() => void beginEdit(item.name)}>Edit</MenuItem> : null}
      <MenuItem danger onClick={() => setPendingRemove(item.name)}>
        Delete
      </MenuItem>
    </Menu>
  );
  const addButton = (
    <Button kind={isOrg ? "main" : "soft"} onClick={beginAdd}>
      <Plus aria-hidden="true" />
      {isOrg ? "New rule" : "Add rule"}
    </Button>
  );

  return (
    <div className="flex flex-col gap-2">
      {isOrg ? <SettingsTabActions>{addButton}</SettingsTabActions> : (
        <h3 className="text-small font-medium text-faint">Channel rules</h3>
      )}

      {error && !editing && !pendingRemove ? <Notice kind="bad" title={error} onDismiss={() => setError(null)} /> : null}

      {loading ? (
        <Loading />
      ) : sortedItems.length === 0 ? (
        isOrg ? (
          <EmptyState title="No rules yet" description="Write down what every agent must keep to." />
        ) : (
          <p className="text-sub text-mute">No rules for this channel yet.</p>
        )
      ) : isOrg ? (
        <Group label="Rules">
          {sortedItems.map((item) => (
            <Row
              key={item.name}
              primary={ruleTitle(item.name)}
              badge={enforcedChip(item)}
              secondary={
                <>
                  <p>{item.description}</p>
                  <p className="text-small">{changed(item)}</p>
                </>
              }
              actions={
                <>
                  <Button kind="soft" size="sm" onClick={() => void beginEdit(item.name)}>
                    Edit
                  </Button>
                  {moreMenu(item, false)}
                </>
              }
            />
          ))}
        </Group>
      ) : (
        <ul className="flex flex-col gap-2">
          {sortedItems.map((item) => (
            <li key={item.name} className="flex items-start gap-1 rounded-[20px] bg-fill py-3 pr-2 pl-4">
              <div className="min-w-0 flex-1 leading-[21px] break-words">
                <p className="font-bold">
                  {ruleTitle(item.name)} {enforcedChip(item)}
                </p>
                <p className="text-sub text-mute">{item.description}</p>
                <p className="mt-1 text-label text-mute">{changed(item)}</p>
              </div>
              {moreMenu(item, true)}
            </li>
          ))}
        </ul>
      )}
      {!isOrg ? addButton : null}

      <Modal
        isOpen={Boolean(editing)}
        onClose={cancelEdit}
        title={editing?.existing ? "Edit rule" : "New rule"}
        footer={
          <>
            <Button kind="soft" onClick={cancelEdit}>
              Cancel
            </Button>
            <Button busy={busy} onClick={() => void submit()}>
              {editing?.existing ? "Save" : "Create rule"}
            </Button>
          </>
        }
      >
        {editing ? (
          <div className="flex flex-col gap-4.5">
            <FieldShell label="Name" htmlFor="culture-name">
              <TextInput
                id="culture-name"
                value={editing.existing ? ruleTitle(editing.name) : editing.name}
                disabled={editing.existing}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
              />
            </FieldShell>
            <FieldShell label="Description" htmlFor="culture-description">
              <TextInput
                id="culture-description"
                value={editing.description}
                maxLength={200}
                onChange={(e) => setEditing({ ...editing, description: e.target.value })}
              />
            </FieldShell>
            <FieldShell label="Rule" htmlFor="culture-body">
              <TextArea
                id="culture-body"
                rows={6}
                value={editing.body}
                onChange={(e) => setEditing({ ...editing, body: e.target.value })}
              />
            </FieldShell>
            {isOrg ? (
              <div className="flex items-center gap-3">
                <div className="min-w-0 flex-1">
                  <p className="font-bold">Enforced</p>
                  <p className="text-small text-mute">At most 3 rules in a workspace.</p>
                </div>
                <Toggle
                  label="Enforced"
                  checked={editing.enforced}
                  onChange={(enforced) => setEditing({ ...editing, enforced })}
                />
              </div>
            ) : null}
            {error ? <Notice kind="bad" title={error} /> : null}
          </div>
        ) : null}
      </Modal>

      <ConfirmDialog
        isOpen={Boolean(pendingRemove)}
        onClose={cancelRemove}
        title="Delete rule"
        message={`Delete "${ruleTitle(pendingRemove ?? "")}"? Agents stop reading it.`}
        confirmLabel="Delete rule"
        danger
        busy={busy}
        errorMessage={error ?? undefined}
        onConfirm={remove}
      />
    </div>
  );
});
