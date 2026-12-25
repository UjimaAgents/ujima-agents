"use client";

import { Check } from "lucide-react";
import { useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { FieldShell, TextInput } from "@/components/ui/form-fields";
import { Select } from "@/components/ui/select";
import { normalizeProviderKey, providerLabelFromToken } from "@/features/providers/catalog";
import { FolderField } from "@/features/settings/shared/folder-field";

export interface DuplicateCopyOptions {
  providerKeys: string[];
  providerConfigs: boolean;
  agents: boolean;
  roles: boolean;
  channels: boolean;
  tools: boolean;
  policies: boolean;
  orgChart: boolean;
}

export interface WorkspaceCreateSubmitInput {
  name: string;
  rootPath: string;
  sourceWorkspaceId?: string;
  copyProviders?: string[];
  copyOptions?: DuplicateCopyOptions;
}

interface SourceWorkspace {
  id: string;
  label: string | null;
  root_path: string | null;
}

interface WorkspaceRow {
  id: string;
  root_path: string | null;
  label: string | null;
  created_at?: number;
  updated_at?: number;
  is_current?: boolean;
}

const COPY_OPTIONS_LIST = [
  ["agents", "Agents"],
  ["roles", "Roles"],
  ["channels", "Channels"],
  ["tools", "Tools"],
  ["policies", "Policies"],
  ["providerConfigs", "Providers"],
  ["orgChart", "Org chart"],
] as const;

type ModalProps = {
  isOpen: boolean;
  onClose: () => void;
  configuredProviders: { name: string; hasKey: boolean }[];
  sourceWorkspace?: SourceWorkspace | null;
  workspaces?: WorkspaceRow[];
  onSubmit: (input: WorkspaceCreateSubmitInput) => Promise<void>;
};

export function WorkspaceCreateModal(props: ModalProps) {
  if (!props.isOpen) return null;
  return <WorkspaceCreateModalActive {...props} />;
}

const nameOf = (ws: SourceWorkspace) => ws.label ?? ws.id;
const copyName = (ws: SourceWorkspace) => `Copy of ${nameOf(ws)}`;
const copyPath = (ws: SourceWorkspace) => (ws.root_path ? `${ws.root_path.replace(/\/+$/, "")}-copy` : "");

function WorkspaceCreateModalActive({
  onClose,
  configuredProviders,
  sourceWorkspace,
  workspaces = [],
  onSubmit,
}: ModalProps) {
  const [selectedSourceId, setSelectedSourceId] = useState("");
  const [name, setName] = useState(sourceWorkspace ? copyName(sourceWorkspace) : "");
  const [rootPath, setRootPath] = useState(sourceWorkspace ? copyPath(sourceWorkspace) : "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedProviders, setSelectedProviders] = useState<Record<string, boolean>>({});
  const [copyOptions, setCopyOptions] = useState<Omit<DuplicateCopyOptions, "providerKeys">>({
    providerConfigs: true,
    agents: true,
    roles: true,
    channels: false,
    tools: false,
    policies: false,
    orgChart: false,
  });

  const providersWithKeys = useMemo(
    () =>
      configuredProviders
        .filter((provider) => provider.hasKey)
        .map((provider) => normalizeProviderKey(provider.name)),
    [configuredProviders],
  );

  const source = sourceWorkspace ?? workspaces.find((ws) => ws.id === selectedSourceId) ?? null;
  // A copy takes every key unless you untick it; a new workspace takes none unless you tick it.
  const takesKey = (provider: string) => selectedProviders[provider] ?? Boolean(source);
  const ready = Boolean(name.trim() && rootPath.trim());

  const handleSubmit = async () => {
    if (!ready) return;
    const input = { name: name.trim(), rootPath: rootPath.trim() };
    const copyProviders = providersWithKeys.filter(takesKey);

    setSaving(true);
    setError(null);
    try {
      await onSubmit(
        source
          ? { ...input, sourceWorkspaceId: source.id, copyOptions: { ...copyOptions, providerKeys: copyProviders } }
          : { ...input, copyProviders },
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to create workspace.");
    } finally {
      setSaving(false);
    }
  };

  const toggleCopy = (key: (typeof COPY_OPTIONS_LIST)[number][0], checked: boolean) =>
    setCopyOptions((prev) => {
      const next = { ...prev, [key]: checked };
      if (key === "agents" && checked) next.roles = true;
      if (key === "roles" && !checked) {
        next.agents = false;
        next.orgChart = false;
      }
      if (key === "orgChart" && checked) {
        next.agents = true;
        next.roles = true;
      }
      return next;
    });

  const submitLabel = source ? "Duplicate workspace" : "Create workspace";

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={sourceWorkspace ? "Duplicate workspace" : "New workspace"}
      contentClassName="max-w-135"
      footer={
        <>
          <Button kind="soft" onClick={onClose}>
            Cancel
          </Button>
          <Button busy={saving} disabled={!ready} onClick={() => void handleSubmit()}>
            {submitLabel}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-4.5">
        <FieldShell label="Name" htmlFor="workspaceName">
          <TextInput
            id="workspaceName"
            placeholder="Acme Product Team"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
        </FieldShell>

        <FolderField id="newWorkspaceRoot" value={rootPath} onChange={setRootPath} />

        {!sourceWorkspace && workspaces.length > 0 ? (
          <FieldShell label="Copy from" htmlFor="copyFrom">
            <Select
              id="copyFrom"
              ariaLabel="Copy from"
              value={selectedSourceId}
              onChange={(e) => {
                setSelectedSourceId(e.target.value);
                const ws = workspaces.find((w) => w.id === e.target.value);
                if (ws && !name.trim()) setName(copyName(ws));
                if (ws && !rootPath.trim()) setRootPath(copyPath(ws));
              }}
              options={[
                { value: "", label: "Nothing, start empty" },
                ...workspaces.map((ws) => ({ value: ws.id, label: nameOf(ws) })),
              ]}
            />
          </FieldShell>
        ) : null}

        {source ? (
          <Choices title={`Copy from ${nameOf(source)}`}>
            {COPY_OPTIONS_LIST.map(([key, label]) => (
              <Choice key={key} label={label} checked={copyOptions[key]} onChange={(on) => toggleCopy(key, on)} />
            ))}
          </Choices>
        ) : null}

        {providersWithKeys.length > 0 ? (
          <Choices title="Copy API keys">
            {providersWithKeys.map((provider) => (
              <Choice
                key={provider}
                label={providerLabelFromToken(provider)}
                checked={takesKey(provider)}
                onChange={(on) => setSelectedProviders((prev) => ({ ...prev, [provider]: on }))}
              />
            ))}
          </Choices>
        ) : null}

        {error ? <Notice kind="bad" title={error} /> : null}
      </div>
    </Modal>
  );
}

function Choices({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <fieldset>
      <legend className="mb-1.5 ml-1 font-bold">{title}</legend>
      <div className="flex flex-wrap gap-2">{children}</div>
    </fieldset>
  );
}

/** A check box that looks like a chip. */
function Choice({ label, checked, onChange }: { label: string; checked: boolean; onChange: (checked: boolean) => void }) {
  return (
    <label className="inline-flex h-9 items-center gap-1.5 rounded-full bg-fill px-3.5 text-sub font-semibold has-checked:bg-tint-strong has-checked:text-accent-ink has-focus-visible:outline-3 has-focus-visible:outline-accent-ink">
      <input type="checkbox" className="sr-only" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      {checked ? <Check className="size-4" aria-hidden="true" /> : null}
      {label}
    </label>
  );
}
