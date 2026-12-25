"use client";

import { CircleHelp, Pencil, Search, Trash2 } from "lucide-react";
import { useState } from "react";
import type { RiskDefaults, ToolPolicyState } from "@ujima/shared";
import { Button } from "@/components/ui/button";
import { MenuItem, MoreMenu } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { Chip, Group, Row, Segmented, Tile } from "@/components/ui/parts";
import { PERMISSIONS } from "./tool-words";

const CLASSES = [
  { key: "read", icon: Search, title: "Tools that read", detail: "They look things up and change nothing." },
  { key: "write", icon: Pencil, title: "Tools that change data", detail: "The change can be undone." },
  { key: "destructive", icon: Trash2, title: "Tools that delete data", detail: "Or run code. This cannot be undone." },
  { key: "unknown", icon: CircleHelp, title: "Other tools", detail: "Ujima does not know yet what they do." },
] as const;

/** The two settings that the three buttons cannot say. */
const MORE: { value: ToolPolicyState; label: string }[] = [
  { value: "require_input", label: "Ask me to confirm" },
  { value: "inherit", label: "No default" },
];

export function GovernanceDefaultsPanel({
  value,
  onSave,
}: {
  value: RiskDefaults;
  onSave: (next: Partial<RiskDefaults>) => Promise<void>;
}) {
  // Only the edits of the user, so a refresh of `value` does not undo them.
  const [edits, setEdits] = useState<Partial<RiskDefaults>>({});
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const draft: RiskDefaults = { ...value, ...edits };
  const dirty = Object.keys(edits).length > 0;

  const choose = (cls: keyof RiskDefaults, next: ToolPolicyState) =>
    setEdits((previous) => {
      const rest = { ...previous };
      delete rest[cls];
      return next === value[cls] ? rest : { ...rest, [cls]: next };
    });

  const handleSave = async () => {
    if (!dirty) return;
    setError(null);
    setSaving(true);
    try {
      await onSave(edits);
      setEdits({});
      setSaved(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <p className="text-mute">These apply when a tool has no setting of its own.</p>
      <Group label="Defaults">
        {CLASSES.map(({ key, icon, title, detail }) => (
          <Row
            key={key}
            leading={<Tile icon={icon} />}
            primary={title}
            secondary={detail}
            actions={
              <>
                {MORE.map((option) =>
                  option.value === draft[key] ? <Chip key={option.value}>{option.label}</Chip> : null,
                )}
                <Segmented<ToolPolicyState>
                  label={title}
                  value={draft[key]}
                  options={PERMISSIONS}
                  onChange={(next) => choose(key, next)}
                />
                <MoreMenu name={title}>
                  {MORE.map((option) => (
                    <MenuItem key={option.value} selected={draft[key] === option.value} onClick={() => choose(key, option.value)}>
                      {option.label}
                    </MenuItem>
                  ))}
                </MoreMenu>
              </>
            }
          />
        ))}
      </Group>
      {error ? <Notice kind="bad" title={error} /> : null}
      <div className="flex items-center justify-end gap-3">
        <span role="status" className="text-small text-mute">
          {saved && !dirty ? "Saved" : ""}
        </span>
        {dirty ? (
          <Button busy={saving} onClick={() => void handleSave()}>
            Save defaults
          </Button>
        ) : null}
      </div>
    </>
  );
}
