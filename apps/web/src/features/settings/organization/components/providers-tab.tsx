"use client";

import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { MenuItem, MoreMenu } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { Chip, Group, Row, Tile } from "@/components/ui/parts";
import { KeyRound, Plus, Server, Trash2 } from "lucide-react";
import { useState, useCallback, useMemo, memo } from "react";
import type { ProviderSecretsUpsertResponse, ProviderStatus } from "@ujima/api-schema";
import { settingsFetch } from "@/features/settings/shared/settings-api";
import { SettingsTabActions } from "@/features/settings/shared/settings-layout";
import { useSettingsPage } from "@/features/settings/shared/settings-workspace-context";
import { PROVIDER_OPTIONS, normalizeProviderKey, providerLabelFromToken, resolveUiProviderToken } from "@/features/providers/catalog";
import { credentialStatusLabel } from "@/features/providers/provider-status-copy";
import { agentIndex } from "@/components/ui/agent-face";
import { creditUrl } from "@/features/decisions/decision-model";
import { DeciderRow } from "@/features/decisions/decider-row";
import { useDecisionModels } from "@/features/decisions/use-decision-models";
import { ProviderFormModal } from "./providers/provider-form-modal";

export const ProvidersTab = memo(function ProvidersTab({
  orgId,
  providers,
  onProvidersChange,
}: {
  orgId: string;
  providers: ProviderStatus[];
  onProvidersChange: (providers: ProviderStatus[]) => void;
}) {
  const params = useSearchParams();
  const adding = params.get("add") === "1";
  const requested = normalizeProviderKey(params.get("provider") ?? "");
  const uiToken = resolveUiProviderToken(requested);
  const initial = PROVIDER_OPTIONS.some((option) => option.token === uiToken) ? requested : undefined;
  const existing = adding ? undefined : providers.find((item) => normalizeProviderKey(item.name) === requested);
  const [showAdd, setShowAdd] = useState(adding || Boolean(initial && !existing));
  const [initialName, setInitialName] = useState(initial);
  const [editTarget, setEditTarget] = useState<ProviderStatus | null>(existing ?? null);
  const [testingName, setTestingName] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<{ name: string; ok: boolean; message: string } | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const { members, teamSettings } = useSettingsPage();
  const agents = members.filter((member) => member.kind === "agent" && !member.retiredAt);
  /** The agents that run on a provider, by their own choice or that of their role, and whether it decides who answers. */
  const usedBy = (name: string) => {
    const names = agents
      .filter((member) => {
        const llm = member.llm ?? teamSettings?.roles.find((role) => role.name === member.roleName)?.provider;
        return llm && normalizeProviderKey(llm) === normalizeProviderKey(name);
      })
      .map((member) => member.name);
    const decides = deciding?.decider?.provider === name;
    if (names.length === 0) return decides ? "Decides who answers" : "Not used by an agent";
    return `Used by ${new Intl.ListFormat("en-GB").format(names)}${decides ? ". Also decides who answers" : ""}`;
  };

  const configured = useMemo(() => providers.filter((p) => p.hasKey), [providers]);
  const connected = configured.map(({ name }) => name);
  const [saves, setSaves] = useState(0);
  // One agent answers everything, so there is nothing to decide.
  const deciding = useDecisionModels(agents.length > 1 ? orgId : undefined, undefined, `${saves} ${connected}`);
  const usedNames = useMemo(
    () => new Set(configured.map((p) => normalizeProviderKey(p.name))),
    [configured],
  );

  const saveProvider = useCallback(async (name: string, apiKey: string, authMode: "apikey" | "codex" | "claude-code", baseUrl: string, fallbackModel: string) => {
    if (!orgId) return;
    const normalizedName = normalizeProviderKey(name);
    const backendAuthMode = authMode === "codex" ? "chatgpt" : authMode === "claude-code" ? "claude-code" : "apikey";
    const data = await settingsFetch<ProviderSecretsUpsertResponse>(
      "/api/settings/providers",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          organizationId: orgId,
          providerKeys: apiKey ? { [normalizedName]: apiKey } : {},
          providerAuthModes: { [normalizedName]: backendAuthMode },
          providerBaseUrls: { [normalizedName]: baseUrl },
          providerFallbackModels: { [normalizedName]: fallbackModel },
        }),
      },
      "Failed to save provider.",
    );
    onProvidersChange(data.providers);
  }, [orgId, onProvidersChange]);

  const deleteProvider = useCallback(async () => {
    if (!deleteTarget || !orgId) return;
    setDeleting(true);
    try {
      const data = await settingsFetch<ProviderSecretsUpsertResponse>(
        `/api/settings/providers/${encodeURIComponent(deleteTarget)}?organizationId=${encodeURIComponent(orgId)}`,
        { method: "DELETE" },
        "Failed to delete provider.",
      );
      onProvidersChange(data.providers);
      setDeleteTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete.");
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, orgId, onProvidersChange]);

  const testProvider = useCallback(async (name: string) => {
    if (!orgId) return;
    setTestingName(name);
    setTestResult(null);
    try {
      const result = await settingsFetch<{ ok: boolean; message: string }>(
        `/api/settings/providers/${encodeURIComponent(name)}/test?organizationId=${encodeURIComponent(orgId)}`,
        { method: "POST" },
        "Test failed.",
      );
      setTestResult({ name, ok: result.ok, message: result.message });
    } catch {
      setTestResult({ name, ok: false, message: "Test failed." });
    } finally {
      setTestingName(null);
    }
  }, [orgId]);

  const addButton = (
    <Button onClick={() => setShowAdd(true)}>
      <Plus />
      Add provider
    </Button>
  );

  return (
    <>
      <SettingsTabActions>{addButton}</SettingsTabActions>

      {error ? <Notice kind="bad" title={error} /> : null}

      {configured.length === 0 ? (
        <EmptyState
          icon={Server}
          title="No providers"
          description="Add the service where the models of your agents run."
          action={addButton}
        />
      ) : (
        <>
          <Group label="Providers">
            {configured.map((provider) => {
              const label = providerLabelFromToken(provider.name);
              const result = testResult?.name === provider.name ? testResult : null;
              const credit = result && !result.ok && creditUrl(result.message);
              const status = credentialStatusLabel(provider.name, provider.hasKey, provider.authMode);
              return (
                <Row
                  key={provider.name}
                  leading={<Tile icon={Server} />}
                  primary={label}
                  badge={
                    result && !result.ok ? <Chip tone="bad">Test failed</Chip> : <Chip tone="good">Connected</Chip>
                  }
                  secondary={
                    <>
                      <p>{provider.baseUrl ? `${provider.baseUrl} · ${status}` : status}</p>
                      <p>{usedBy(provider.name)}</p>
                      {provider.fallbackModel ? (
                        <p>Takes over with {provider.fallbackModel} when another provider does not answer</p>
                      ) : null}
                      <p role="status" className={result?.ok ? "text-good-ink" : "text-bad-ink"}>
                        {result ? (result.ok ? "Test passed" : withSettingsLinks(result.message)) : null}
                      </p>
                    </>
                  }
                  actions={
                    <>
                      {credit && <Button kind="card" size="sm" href={credit}>Add credit</Button>}
                      <Button kind="soft" size="sm"
                        busy={testingName === provider.name}
                        onClick={() => void testProvider(provider.name)}
                      >
                        Test
                      </Button>
                      <Button kind="soft" size="sm" onClick={() => setEditTarget(provider)}>
                        Edit
                      </Button>
                      <MoreMenu name={label}>
                        <MenuItem danger icon={<Trash2 />} onClick={() => setDeleteTarget(provider.name)}>
                          Delete provider
                        </MenuItem>
                      </MoreMenu>
                    </>
                  }
                />
              );
            })}
          </Group>
          {deciding ? (
            <DeciderRow
              orgId={orgId}
              agents={agents.map(({ id, name }) => ({ id, name, face: agentIndex(members, id) }))}
              connected={connected}
              deciding={deciding}
              onSaved={() => setSaves((count) => count + 1)}
            />
          ) : null}
          <Notice icon={KeyRound} title="Keys stay with Ujima on this computer." />
        </>
      )}

      <ProviderFormModal
        isOpen={showAdd}
        orgId={orgId}
        initialName={initialName}
        onClose={() => { setShowAdd(false); setInitialName(undefined); }}
        usedProviderNames={usedNames}
        onSave={saveProvider}
        mode="add"
      />

      <ProviderFormModal
        isOpen={Boolean(editTarget)}
        orgId={orgId}
        onClose={() => setEditTarget(null)}
        usedProviderNames={usedNames}
        onSave={saveProvider}
        mode="update"
        initialName={editTarget?.name ?? ""}
        initialBaseUrl={editTarget?.baseUrl ?? ""}
        initialFallbackModel={editTarget?.fallbackModel ?? ""}
      />

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete provider"
        message={`Delete the ${deleteTarget ? providerLabelFromToken(deleteTarget) : ""} key and settings from Ujima.`}
        confirmLabel="Delete"
        danger
        busy={deleting}
        onConfirm={deleteProvider}
      />
    </>
  );
});
