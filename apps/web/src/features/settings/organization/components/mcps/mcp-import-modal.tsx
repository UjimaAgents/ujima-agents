"use client";

import { Button } from "@/components/ui/button";
import { useState } from "react";
import type { ImportMcpServersResponse } from "@ujima/api-schema";
import { Modal } from "@/components/ui/modal";
import { FieldShell, TextArea } from "@/components/ui/form-fields";
import { Notice } from "@/components/ui/notice";
import { settingsFetch } from "@/features/settings/shared/settings-api";

export function McpImportModal({
  isOpen,
  onClose,
  orgId,
  createdBy,
  onImported,
  prefillJson,
}: {
  isOpen: boolean;
  onClose: () => void;
  orgId: string;
  createdBy: string;
  onImported: (message: string) => void;
  prefillJson?: string;
}) {
  const [importJson, setImportJson] = useState(prefillJson ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClose = () => {
    setImportJson("");
    setError(null);
    onClose();
  };

  const importServers = async () => {
    if (!orgId || !importJson.trim()) return;
    if (!createdBy) {
      setError("Sign in again to import connectors.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const data = await settingsFetch<ImportMcpServersResponse>(
        "/api/settings/mcps/import",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            organizationId: orgId,
            createdBy,
            json: importJson,
          }),
        },
        "Import failed.",
      );
      const count = data.imported.length;
      const parts = [count === 1 ? "Imported 1 connector." : `Imported ${count} connectors.`];
      if (data.warnings.length) parts.push(`Warnings: ${data.warnings.join("; ")}`);
      if (data.skipped.length) {
        parts.push(
          `Skipped: ${data.skipped.map((entry) => `${entry.name} (${entry.reason})`).join(", ")}`,
        );
      }
      onImported(parts.join(" "));
      handleClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Import failed.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal
      isOpen={isOpen}
      onClose={handleClose}
      title="Import connectors"
      footer={
        <>
          <Button kind="soft" onClick={handleClose}>
            Cancel
          </Button>
          <Button busy={busy} disabled={!importJson.trim()} onClick={() => void importServers()}>
            Import
          </Button>
        </>
      }
    >
      <FieldShell label="Configuration" htmlFor="import-json" hint="JSON, for example from Claude Desktop.">
        <TextArea
          id="import-json"
          rows={8}
          className="font-mono text-small"
          value={importJson}
          onChange={(e) => setImportJson(e.target.value)}
          placeholder='{ "mcpServers": { "filesystem": { "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/path"] } } }'
        />
      </FieldShell>
      {error ? <Notice kind="bad" title={error} className="mt-4" /> : null}
    </Modal>
  );
}
