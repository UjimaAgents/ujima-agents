"use client";

import { useState } from "react";
import type { McpServerPublic } from "@ujima/shared";
import { Modal } from "@/components/ui/modal";
import { Select } from "@/components/ui/select";
import { SettingsPrimaryButton } from "@/features/settings/shared/settings-buttons";
import { attachServerToAgent } from "./agent-attachments";
import { serverLabel } from "./mcp-form-types";

export function McpAttachModal({
  isOpen,
  onClose,
  orgId,
  agentId,
  servers,
  onAttached,
}: {
  isOpen: boolean;
  onClose: () => void;
  orgId: string;
  agentId: string;
  servers: McpServerPublic[];
  onAttached: () => void | Promise<void>;
}) {
  const [serverId, setServerId] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClose = () => {
    setServerId("");
    setError(null);
    onClose();
  };

  const attach = async () => {
    if (!orgId || !agentId || !serverId) return;
    setBusy(true);
    setError(null);
    try {
      await attachServerToAgent(orgId, agentId, serverId);
      await onAttached();
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to attach.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal isOpen={isOpen} onClose={handleClose} title="Attach MCP server" contentClassName="max-w-md">
      <div className="space-y-4">
        <div>
          <label className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">MCP server</label>
          <div className="mt-2">
            <Select
              value={serverId}
              onChange={(e) => setServerId(e.target.value)}
              placeholder="Select server"
              options={servers.map((server) => ({
                value: server.id,
                label: serverLabel(server),
              }))}
            />
          </div>
        </div>
        {error ? <p className="text-xs text-red-600 dark:text-red-400">{error}</p> : null}
        <div className="flex justify-end gap-3 pt-2">
          <button
            type="button"
            onClick={handleClose}
            className="rounded-xl px-4 py-2 text-sm font-semibold text-zinc-600 transition hover:bg-zinc-100 dark:text-zinc-400 dark:hover:bg-zinc-900"
          >
            Cancel
          </button>
          <SettingsPrimaryButton disabled={busy || !serverId} onClick={() => void attach()}>
            {busy ? "Attaching…" : "Attach"}
          </SettingsPrimaryButton>
        </div>
      </div>
    </Modal>
  );
}
