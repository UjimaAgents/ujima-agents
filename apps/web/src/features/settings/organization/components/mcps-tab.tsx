"use client";

import { Button, IconButton } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { MenuItem, MoreMenu } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { Chip, Group, Row, Section, Segmented, Tile } from "@/components/ui/parts";
import { LogOut, Plug, Plus, Trash2, Upload, Wrench } from "lucide-react";
import { useSearchParams } from "next/navigation";
import { useCallback, useEffect, useMemo, useState, memo } from "react";
import type { McpServerListResponse, StartConnectorSignInResponse, TestMcpResponse } from "@ujima/api-schema";
import type { McpServerPublic, Member } from "@ujima/shared";
import { settingsFetch, settingsFetchVoid } from "@/features/settings/shared/settings-api";
import { useSettingsPage } from "@/features/settings/shared/settings-workspace-context";
import { SettingsTabActions } from "@/features/settings/shared/settings-layout";
import { AllowedApps, MacAccess } from "./mcps/allowed-apps";
import { AccessSubtab } from "./mcps/access-subtab";
import { GovernanceDefaultsPanel } from "./mcps/governance-defaults-panel";
import { McpImportModal } from "./mcps/mcp-import-modal";
import { McpServerFormModal } from "./mcps/mcp-server-form-modal";
import { ToolsSubtab } from "./mcps/tools-subtab";
import { useMcpCatalog } from "./mcps/use-mcp-catalog";
import { useWorkspaceSuggestions } from "../hooks/useWorkspaceSuggestions";

const SUBTABS = [
  { value: "connectors", label: "Connectors" },
  { value: "tools", label: "Tools" },
  { value: "access", label: "Access" },
  { value: "defaults", label: "Defaults" },
] as const;

type Importable = { name: string; command?: string | null; args?: string[]; url?: string | null };

/** The text that the import dialog starts with for suggested connectors. */
function buildImportJson(list: Importable[]): string {
  const configs = Object.fromEntries(
    list.map((server) => [
      server.name,
      {
        ...(server.command ? { command: server.command, args: server.args ?? [] } : {}),
        ...(server.url ? { url: server.url } : {}),
      },
    ]),
  );
  return JSON.stringify({ mcpServers: configs }, null, 2);
}

/** The one word about a connector. */
function stateChip(server: McpServerPublic, toolCount: number) {
  if (server.status === "disabled") return <Chip>Off</Chip>;
  if (server.signIn === "needed") return <Chip tone="bad">Needs sign-in</Chip>;
  if (server.status === "error") return <Chip tone="bad">Not working</Chip>;
  return toolCount > 0 ? <Chip tone="good">Works</Chip> : <Chip>Not tested</Chip>;
}

export const McpsTab = memo(function McpsTab({
  orgId,
  createdBy,
  members,
}: {
  orgId: string;
  createdBy: string;
  members: Member[];
}) {
  const { mcpServers: servers, setMcpServers } = useSettingsPage();
  const agents = useMemo(
    () => members.filter((m) => m.kind === "agent" && !m.retiredAt),
    [members],
  );
  const catalog = useMcpCatalog(orgId);
  // Set when the owner comes back from the sign-in page of a connector.
  const signInOutcome = useSearchParams().get("signIn");
  const [subtab, setSubtab] = useState<(typeof SUBTABS)[number]["value"]>("connectors");
  const [error, setError] = useState<string | null>(
    signInOutcome === "failed" ? "Sign-in did not finish. Start it again from the connector." : null,
  );
  useEffect(() => {
    // Shown once, not again on a reload.
    if (signInOutcome) window.history.replaceState(null, "", "?tab=mcps");
  }, [signInOutcome]);

  const [formServer, setFormServer] = useState<McpServerPublic | null | "new">(null);
  // The text that the import dialog opens with. Null while it is closed.
  const [importJson, setImportJson] = useState<string | null>(null);
  const [importResult, setImportResult] = useState<string | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(null);
  const [toolCounts, setToolCounts] = useState<Record<string, number>>({});
  const [toolsByServer, setToolsByServer] = useState<Record<string, TestMcpResponse["tools"]>>({});
  const [expandedToolsId, setExpandedToolsId] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);

  const { workspaces: suggestionWorkspaces, fetching: fetchingSuggestions } = useWorkspaceSuggestions(orgId);

  const currentServerNames = useMemo(() => new Set(servers.map((s) => s.name)), [servers]);

  const suggestedMcpWorkspaces = useMemo(
    () => suggestionWorkspaces
      .map((ws) => ({
        ...ws,
        mcps: ws.mcps.filter((mcp) => !currentServerNames.has(mcp.name)),
      }))
      .filter((ws) => ws.mcps.length > 0),
    [suggestionWorkspaces, currentServerNames],
  );

  const refreshServers = useCallback(async () => {
    const data = await settingsFetch<McpServerListResponse>(
      `/api/settings/mcps?organizationId=${encodeURIComponent(orgId)}`,
      undefined,
      "Failed to load the connectors.",
    );
    setMcpServers(data.servers);
  }, [orgId, setMcpServers]);

  const deleteServer = useCallback(async (serverId: string) => {
    setError(null);
    setBusy(`delete:${serverId}`);
    try {
      await settingsFetchVoid(
        `/api/settings/mcps/${encodeURIComponent(serverId)}?organizationId=${encodeURIComponent(orgId)}`,
        { method: "DELETE" },
        "Failed to delete the connector.",
      );
      setMcpServers(servers.filter((s) => s.id !== serverId));
      await catalog.refresh();
      setDeleteTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete the connector.");
    } finally {
      setBusy(null);
    }
  }, [orgId, servers, setMcpServers, catalog]);

  const testServer = useCallback(async (serverId: string) => {
    setError(null);
    setBusy(`test:${serverId}`);
    try {
      const result = await settingsFetch<TestMcpResponse>(
        `/api/settings/mcps/${encodeURIComponent(serverId)}/test?organizationId=${encodeURIComponent(orgId)}`,
        { method: "POST" },
        "The test failed.",
      );
      if (!result.ok) throw new Error(result.error ?? "The test failed.");
      setToolCounts((prev) => ({ ...prev, [serverId]: result.tools.length }));
      setToolsByServer((prev) => ({ ...prev, [serverId]: result.tools }));
      setExpandedToolsId(serverId);
      setRecoveryNotice(
        result.recovery
          ? `The test worked with a separate npm cache in ${result.recovery.cacheDir}. The npm cache of this computer looks broken. Run "npm cache verify" or "npm cache clean --force" to repair it.`
          : null,
      );
      await refreshServers();
      await catalog.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The test failed.");
      // The test may have found that the connector needs sign-in.
      await refreshServers().catch(() => undefined);
    } finally {
      setBusy(null);
    }
  }, [orgId, refreshServers, catalog]);

  const signIn = async (serverId: string) => {
    setError(null);
    setBusy(`sign-in:${serverId}`);
    try {
      const { authorizationUrl } = await settingsFetch<StartConnectorSignInResponse>(
        `/api/settings/mcps/${encodeURIComponent(serverId)}/sign-in`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ organizationId: orgId, origin: window.location.origin }),
        },
        "Failed to start sign-in.",
      );
      window.location.assign(authorizationUrl);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to start sign-in.");
      setBusy(null);
    }
  };

  const signOut = async (serverId: string) => {
    setError(null);
    setBusy(`sign-in:${serverId}`);
    try {
      await settingsFetchVoid(
        `/api/settings/mcps/${encodeURIComponent(serverId)}/sign-in?organizationId=${encodeURIComponent(orgId)}`,
        { method: "DELETE" },
        "Failed to sign out.",
      );
      await refreshServers();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to sign out.");
    } finally {
      setBusy(null);
    }
  };

  const turnOn = async (serverId: string) => {
    setError(null);
    setBusy(`on:${serverId}`);
    try {
      const data = await settingsFetch<{ server: McpServerPublic }>(
        `/api/settings/mcps/${encodeURIComponent(serverId)}`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId: orgId, status: "active" }),
        },
        "Failed to turn the connector on.",
      );
      setMcpServers(servers.map((s) => (s.id === serverId ? data.server : s)));
      await catalog.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to turn the connector on.");
    } finally {
      setBusy(null);
    }
  };

  /** "12 tools. Kofi uses it." */
  const usage = (serverId: string, toolCount: number) => {
    if (!toolCount) return null;
    const ids = new Set(catalog.catalogByServer[serverId]?.tools.flatMap((tool) => tool.attachedAgents));
    const names = agents.filter((agent) => ids.has(agent.id)).map((agent) => agent.name);
    const tools = toolCount === 1 ? "1 tool" : `${toolCount} tools`;
    const users = names.length ? new Intl.ListFormat("en-GB").format(names) : "No agent";
    return `${tools}. ${users} ${names.length > 1 ? "use" : "uses"} it.`;
  };

  const onImported = (message: string) => {
    setImportResult(message);
    void refreshServers().catch((err) => setError(err instanceof Error ? err.message : "Refresh failed."));
    void catalog.refresh();
  };

  const addButton = (
    <Button onClick={() => setFormServer("new")}>
      <Plus />
      <span>
        Add<span className="max-sm:sr-only"> connector</span>
      </span>
    </Button>
  );

  return (
    <>
      <SettingsTabActions>
        {/* A phone has no room for the word beside the page title. */}
        <IconButton label="Import" kind="soft" className="sm:hidden" onClick={() => setImportJson("")}>
          <Upload />
        </IconButton>
        <Button kind="soft" className="max-sm:hidden" onClick={() => setImportJson("")}>
          Import
        </Button>
        {addButton}
      </SettingsTabActions>

      {servers.length > 0 ? (
        <Segmented label="Connector views" value={subtab} options={SUBTABS} onChange={setSubtab} className="self-start" />
      ) : null}

      {error || catalog.error ? <Notice kind="bad" title={error ?? catalog.error ?? ""} /> : null}
      {recoveryNotice ? <Notice title={recoveryNotice} onDismiss={() => setRecoveryNotice(null)} /> : null}
      {importResult ? <Notice title={importResult} onDismiss={() => setImportResult(null)} /> : null}

      {subtab === "tools" ? <ToolsSubtab agents={agents} catalog={catalog} /> : null}
      {subtab === "access" ? <AccessSubtab orgId={orgId} agents={agents} servers={servers} catalog={catalog} /> : null}
      {subtab === "defaults" ? (
        <GovernanceDefaultsPanel value={catalog.riskDefaults} onSave={catalog.saveRiskDefaults} />
      ) : null}

      {subtab === "connectors" ? (
        <>
          {servers.length === 0 ? (
            <EmptyState
              icon={Plug}
              title="No connectors"
              description="Add a connector to give your agents more tools."
              action={addButton}
            />
          ) : (
            <Group label="Connectors">
              {servers.map((server) => {
                const tools = toolsByServer[server.id];
                const expanded = expandedToolsId === server.id;
                const toolCount = catalog.catalogByServer[server.id]?.toolCount ?? toolCounts[server.id] ?? 0;
                return (
                  <Row
                    key={server.id}
                    leading={<Tile icon={Plug} />}
                    primary={server.name}
                    badge={stateChip(server, toolCount)}
                    secondary={
                      <>
                        <p>{server.description || server.url || [server.command, ...server.args].join(" ")}</p>
                        <p>{usage(server.id, toolCount)}</p>
                        {server.signIn === "signed_in" ? <p>Signed in</p> : null}
                        {server.signIn === "needed" ? <p>{server.lastTestError}</p> : null}
                        {expanded && tools?.length ? (
                          <ul className="mt-1.5">
                            {tools.map((tool) => (
                              <li key={tool.name}>
                                <strong>{tool.name}</strong> {tool.description}
                              </li>
                            ))}
                          </ul>
                        ) : null}
                      </>
                    }
                    actions={
                      <>
                        {server.signIn === "needed" ? (
                          <Button kind="soft" size="sm"
                            busy={busy === `sign-in:${server.id}`}
                            onClick={() => void signIn(server.id)}
                          >
                            Sign in
                          </Button>
                        ) : null}
                        {server.status === "disabled" ? (
                          <Button kind="soft" size="sm" busy={busy === `on:${server.id}`} onClick={() => void turnOn(server.id)}>
                            Turn on
                          </Button>
                        ) : null}
                        <Button kind="soft" size="sm"
                          busy={busy === `test:${server.id}`}
                          onClick={() => void testServer(server.id)}
                        >
                          Test
                        </Button>
                        <Button kind="soft" size="sm" onClick={() => setFormServer(server)}>
                          Edit
                        </Button>
                        <MoreMenu name={server.name}>
                          {tools?.length ? (
                            <MenuItem icon={<Wrench />} onClick={() => setExpandedToolsId(expanded ? null : server.id)}>
                              {expanded ? "Hide tools" : "Show tools"}
                            </MenuItem>
                          ) : null}
                          {server.signIn === "signed_in" ? (
                            <MenuItem
                              icon={<LogOut />}
                              disabled={busy === `sign-in:${server.id}`}
                              onClick={() => void signOut(server.id)}
                            >
                              Sign out
                            </MenuItem>
                          ) : null}
                          <MenuItem
                            danger
                            icon={<Trash2 />}
                            disabled={busy === `delete:${server.id}`}
                            onClick={() => setDeleteTarget(server.id)}
                          >
                            Delete connector
                          </MenuItem>
                        </MoreMenu>
                      </>
                    }
                  />
                );
              })}
            </Group>
          )}

          {!fetchingSuggestions && suggestedMcpWorkspaces.length > 0 ? (
            <Section title="Suggested from other workspaces">
              {suggestedMcpWorkspaces.map((ws) => (
                <div key={ws.id} className="flex flex-col items-start gap-2">
                  <Group label={`Connectors in ${ws.name}`} className="self-stretch">
                    {ws.mcps.map((mcp) => (
                      <Row
                        key={mcp.id}
                        leading={<Tile icon={Plug} />}
                        primary={mcp.name}
                        secondary={`In ${ws.name}`}
                        actions={
                          <Button kind="soft" size="sm" onClick={() => setImportJson(buildImportJson([mcp]))}>
                            Add
                          </Button>
                        }
                      />
                    ))}
                  </Group>
                  {ws.mcps.length > 1 ? (
                    <Button kind="ghost" size="sm" onClick={() => setImportJson(buildImportJson(ws.mcps))}>
                      Add all from {ws.name}
                    </Button>
                  ) : null}
                </div>
              ))}
            </Section>
          ) : null}
          <MacAccess orgId={orgId} />
          <AllowedApps orgId={orgId} members={members} />
        </>
      ) : null}

      <McpServerFormModal
        isOpen={formServer !== null}
        onClose={() => setFormServer(null)}
        editingServer={formServer === "new" || formServer === null ? null : formServer}
        orgId={orgId}
        createdBy={createdBy}
        onSave={(server) => {
          if (formServer === "new") {
            setMcpServers([...servers, server]);
          } else {
            setMcpServers(servers.map((s) => (s.id === server.id ? server : s)));
          }
          void catalog.refresh();
        }}
      />

      <McpImportModal
        key={importJson ?? "closed"}
        isOpen={importJson !== null}
        onClose={() => setImportJson(null)}
        orgId={orgId}
        createdBy={createdBy}
        prefillJson={importJson ?? undefined}
        onImported={onImported}
      />

      <ConfirmDialog
        isOpen={deleteTarget !== null}
        onClose={() => setDeleteTarget(null)}
        title="Delete connector"
        message={`Delete ${servers.find((s) => s.id === deleteTarget)?.name ?? "this connector"}. You cannot undo this.`}
        confirmLabel="Delete"
        danger
        busy={deleteTarget ? busy === `delete:${deleteTarget}` : false}
        onConfirm={() => {
          if (deleteTarget) void deleteServer(deleteTarget);
        }}
      />
    </>
  );
});
