"use client";

import { PersonFace } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Group, Row, Section } from "@/components/ui/parts";
import { useState, useCallback, memo } from "react";
import { FieldShell, TextInput } from "@/components/ui/form-fields";
import { FolderField } from "@/features/settings/shared/folder-field";
import type { BootstrapResponse } from "@ujima/api-schema";
import { settingsFetchVoid } from "@/features/settings/shared/settings-api";

export const GeneralTab = memo(function GeneralTab({
  orgId,
  auth,
  organizationName,
  workspaceRoot,
  onUpdate,
}: {
  orgId: string;
  auth: BootstrapResponse["auth"];
  organizationName: string;
  workspaceRoot: string;
  onUpdate: (patch: { name?: string; workspaceRoot?: string }) => void;
}) {
  const [name, setName] = useState(organizationName);
  const [root, setRoot] = useState(workspaceRoot);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const isDirty = name.trim() !== organizationName || root.trim() !== workspaceRoot;

  const handleSave = useCallback(async () => {
    if (!name.trim() || !root.trim() || !orgId || !isDirty) return;
    const nextName = name.trim();
    const nextRoot = root.trim();
    const patch = {
      ...(nextName !== organizationName ? { organizationName: nextName } : {}),
      ...(nextRoot !== workspaceRoot ? { workspaceRoot: nextRoot } : {}),
    };
    setError(null);
    setSuccess(false);
    setSaving(true);
    try {
      await settingsFetchVoid(
        "/api/settings/organization",
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            organizationId: orgId,
            ...patch,
          }),
        },
        "Failed to update workspace settings.",
      );
      onUpdate({
        ...(patch.organizationName ? { name: patch.organizationName } : {}),
        ...(patch.workspaceRoot ? { workspaceRoot: patch.workspaceRoot } : {}),
      });
      setSuccess(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save.");
    } finally {
      setSaving(false);
    }
  }, [name, root, orgId, isDirty, onUpdate, organizationName, workspaceRoot]);

  const person = auth.member?.name ?? "";

  return (
    <div className="flex w-full max-w-160 flex-col gap-5.5">
      <FieldShell label="Organization name" htmlFor="orgName">
        <TextInput
          id="orgName"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setSuccess(false);
          }}
          placeholder="Acme Product Team"
        />
      </FieldShell>

      <FolderField
        id="workspaceRoot"
        hint="Agents stay inside this folder"
        value={root}
        onChange={(value) => {
          setRoot(value);
          setSuccess(false);
        }}
      />

      <div className="flex items-center gap-3">
        <Button busy={saving} disabled={!name.trim() || !root.trim() || !isDirty} onClick={() => void handleSave()}>
          Save
        </Button>
        <span role="status" className="text-sub text-mute">
          {success ? "Saved" : isDirty ? "" : "Nothing to save"}
        </span>
      </div>
      {error ? <Notice kind="bad" title={error} /> : null}

      <Section title={auth.member?.roleName === "owner" ? "Owner" : "You"}>
        <Group>
          <Row
            leading={<PersonFace name={person} size={44} />}
            primary={person}
            secondary={auth.user?.email}
            actions={
              <Button kind="soft" size="sm" href="/profile">
                Open profile
              </Button>
            }
          />
        </Group>
      </Section>
    </div>
  );
});
