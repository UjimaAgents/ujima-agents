"use client";

import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Segmented } from "@/components/ui/parts";
import { useState } from "react";
import type { CreateMcpServerRequest, UpdateMcpServerRequest } from "@ujima/api-schema";
import type { McpServerPublic, McpServerStatus, McpTransport } from "@ujima/shared";
import { Modal } from "@/components/ui/modal";
import { FieldShell, TextArea, TextInput } from "@/components/ui/form-fields";
import { Select } from "@/components/ui/select";
import { settingsFetch } from "@/features/settings/shared/settings-api";
import {
  formatSecretKeysHint,
  parseArgsInput,
  parseSecretMapInput,
} from "../mcps-form-helpers";
import {
  emptyForm,
  formFromServer,
  type ServerFormState,
} from "./mcp-form-types";

type Props = {
  isOpen: boolean;
  onClose: () => void;
  editingServer: McpServerPublic | null;
  orgId: string;
  createdBy: string;
  onSave: (server: McpServerPublic) => void;
};

export function McpServerFormModal(props: Props) {
  if (!props.isOpen) return null;
  return <McpServerFormModalActive {...props} />;
}

function McpServerFormModalActive({ onClose, editingServer, orgId, createdBy, onSave }: Props) {
  const [form, setForm] = useState<ServerFormState>(
    () => (editingServer ? formFromServer(editingServer) : emptyForm()),
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const local = form.transport === "stdio";
  const set = (patch: Partial<ServerFormState>) => setForm((previous) => ({ ...previous, ...patch }));

  const problem = () => {
    if (!form.name.trim()) return "Give the connector a name.";
    if (local && !form.command.trim()) return "A connector on this computer needs a command.";
    if (!local && !form.url.trim()) return "A remote connector needs an address.";
    if (!editingServer && !createdBy) return "Sign in again to add a connector.";
    return null;
  };

  const createPayload = (): CreateMcpServerRequest => {
    const payload: CreateMcpServerRequest = {
      organizationId: orgId,
      createdBy,
      name: form.name.trim(),
      description: form.description.trim() || undefined,
      category: form.category.trim() || undefined,
      transport: form.transport,
      isolation: form.isolation,
    };
    if (local) {
      payload.command = form.command.trim();
      const args = parseArgsInput(form.argsText);
      if (args.length) payload.args = args;
      const env = parseSecretMapInput(form.envText);
      if (env) payload.env = env;
    } else {
      payload.url = form.url.trim();
      const headers = parseSecretMapInput(form.headersText);
      if (headers) payload.headers = headers;
    }
    return payload;
  };

  const updatePayload = (): UpdateMcpServerRequest => {
    const payload: UpdateMcpServerRequest = {
      organizationId: orgId,
      name: form.name.trim(),
      description: form.description.trim(),
      category: form.category.trim() || undefined,
      isolation: form.isolation,
    };
    if (form.status === "active" || form.status === "disabled") payload.status = form.status;
    if (local) {
      payload.command = form.command.trim();
      payload.args = parseArgsInput(form.argsText);
      if (form.clearEnv) payload.env = null;
      else if (form.envTouched) payload.env = parseSecretMapInput(form.envText);
    } else {
      payload.url = form.url.trim();
      if (form.clearHeaders) payload.headers = null;
      else if (form.headersTouched) payload.headers = parseSecretMapInput(form.headersText);
    }
    return payload;
  };

  const handleSave = async () => {
    if (!orgId) return;
    const invalid = problem();
    setError(invalid);
    if (invalid) return;
    setBusy(true);
    try {
      const data = await settingsFetch<{ server: McpServerPublic }>(
        editingServer ? `/api/settings/mcps/${encodeURIComponent(editingServer.id)}` : "/api/settings/mcps",
        {
          method: editingServer ? "PATCH" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(editingServer ? updatePayload() : createPayload()),
        },
        "Failed to save the connector.",
      );
      onSave(data.server);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save the connector.");
    } finally {
      setBusy(false);
    }
  };

  /** Environment variables or headers. The stored values are never shown. */
  const secretField = () => {
    const [id, label, clearLabel, stored, keys, value, clear] = local
      ? ([
          "mcp-env",
          "Environment variables",
          "Delete the stored variables",
          editingServer?.hasEnv,
          editingServer?.envKeys ?? [],
          form.envText,
          form.clearEnv,
        ] as const)
      : ([
          "mcp-headers",
          "Headers",
          "Delete the stored headers",
          editingServer?.hasHeaders,
          editingServer?.headerKeys ?? [],
          form.headersText,
          form.clearHeaders,
        ] as const);
    return (
      <FieldShell
        label={label}
        htmlFor={id}
        hint={`One on each line, as NAME=value.${stored ? " Leave empty to keep the stored values." : ""}`}
      >
        <TextArea
          id={id}
          rows={3}
          value={value}
          placeholder={(stored && formatSecretKeysHint(keys)) || (local ? "NAME=value" : "Authorization=Bearer …")}
          onChange={(event) =>
            set(
              local
                ? { envText: event.target.value, envTouched: true, clearEnv: false }
                : { headersText: event.target.value, headersTouched: true, clearHeaders: false },
            )
          }
        />
        {stored ? (
          <label className="mt-2 ml-1 flex items-center gap-2 text-sub text-mute">
            <input
              type="checkbox"
              checked={clear}
              className="size-4.5 accent-accent"
              onChange={(event) => {
                const checked = event.target.checked;
                set(
                  local
                    ? { clearEnv: checked, envTouched: checked ? false : form.envTouched }
                    : { clearHeaders: checked, headersTouched: checked ? false : form.headersTouched },
                );
              }}
            />
            {clearLabel}
          </label>
        ) : null}
      </FieldShell>
    );
  };

  return (
    <Modal
      isOpen
      onClose={onClose}
      title={editingServer ? "Edit connector" : "Add connector"}
      footer={
        <>
          <Button kind="soft" onClick={onClose}>
            Cancel
          </Button>
          <Button busy={busy} onClick={() => void handleSave()}>
            {editingServer ? "Save connector" : "Add connector"}
          </Button>
        </>
      }
    >
      <div className="space-y-4">
        <FieldShell label="Name" htmlFor="mcp-name">
          <TextInput id="mcp-name" value={form.name} onChange={(e) => set({ name: e.target.value })} />
        </FieldShell>

        {/* How a connector connects is fixed once it exists. */}
        <fieldset disabled={Boolean(editingServer)} className="disabled:opacity-60">
          <legend className="mb-1.5 ml-1 font-bold">Runs on</legend>
          <Segmented
            label="Runs on"
            value={local ? "local" : "remote"}
            options={[
              { value: "local", label: "This computer" },
              { value: "remote", label: "Remote server" },
            ]}
            onChange={(next) => set({ transport: next === "local" ? "stdio" : "http-streamable" })}
          />
        </fieldset>

        {local ? (
          <>
            <FieldShell label="Command" htmlFor="mcp-command">
              <TextInput
                id="mcp-command"
                className="font-mono text-small"
                value={form.command}
                onChange={(e) => set({ command: e.target.value })}
              />
            </FieldShell>
            <FieldShell label="Arguments" htmlFor="mcp-args" hint="One on each line, or separated by commas.">
              <TextArea
                id="mcp-args"
                rows={2}
                className="font-mono text-small"
                value={form.argsText}
                onChange={(e) => set({ argsText: e.target.value })}
              />
            </FieldShell>
          </>
        ) : (
          <>
            <FieldShell label="Address" htmlFor="mcp-url">
              <TextInput id="mcp-url" value={form.url} onChange={(e) => set({ url: e.target.value })} />
            </FieldShell>
            <FieldShell label="Connection type" htmlFor="mcp-transport">
              <Select
                id="mcp-transport"
                disabled={Boolean(editingServer)}
                value={form.transport}
                onChange={(e) => set({ transport: e.target.value as McpTransport })}
                options={[
                  { value: "http-streamable", label: "Streaming HTTP" },
                  { value: "sse", label: "Server-sent events" },
                ]}
              />
            </FieldShell>
          </>
        )}

        {secretField()}

        <details>
          <summary className="ml-1 font-bold text-accent-ink">Advanced</summary>
          <div className="mt-3 space-y-4">
            <FieldShell label="Description" htmlFor="mcp-description">
              <TextArea
                id="mcp-description"
                rows={2}
                value={form.description}
                onChange={(e) => set({ description: e.target.value })}
              />
            </FieldShell>
            <FieldShell label="Category" htmlFor="mcp-category">
              <TextInput id="mcp-category" value={form.category} onChange={(e) => set({ category: e.target.value })} />
            </FieldShell>
            <FieldShell label="Isolation" htmlFor="mcp-isolation">
              <Select
                id="mcp-isolation"
                value={form.isolation}
                onChange={(e) => set({ isolation: e.target.value as ServerFormState["isolation"] })}
                options={[
                  { value: "shared", label: "One for all agents" },
                  { value: "per-agent", label: "One for each agent" },
                ]}
              />
            </FieldShell>
            {editingServer ? (
              <FieldShell label="State" htmlFor="mcp-status">
                <Select
                  id="mcp-status"
                  value={form.status}
                  onChange={(e) => set({ status: e.target.value as McpServerStatus })}
                  options={[
                    { value: "active", label: "On" },
                    { value: "disabled", label: "Off" },
                    ...(form.status === "error" ? [{ value: "error", label: "Not working" }] : []),
                  ]}
                />
              </FieldShell>
            ) : null}
          </div>
        </details>

        {error ? <Notice kind="bad" title={error} /> : null}
      </div>
    </Modal>
  );
}
