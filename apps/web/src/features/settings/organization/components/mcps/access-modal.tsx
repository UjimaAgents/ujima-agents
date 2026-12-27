"use client";

import { useCallback, useEffect, useState } from "react";
import type { CatalogAgentView, McpCatalogServer } from "@ujima/api-schema";
import type { AgentMcpAttachment, ChannelMcpAttachment, McpServerPublic } from "@ujima/shared";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Chip, Group, Loading, Row, Toggle } from "@/components/ui/parts";
import { settingsFetch, settingsFetchVoid } from "@/features/settings/shared/settings-api";
import { INACTIVE_ATTACHMENT_NOTE, isInactiveAttachment } from "./agent-attachments";
import { CurationSuggestionsPanel } from "./curation-suggestions-panel";
import { permissionLabel, WHY } from "./tool-words";
import type { UseMcpCatalog } from "./use-mcp-catalog";

export type AccessTarget = { kind: "agents" | "channels"; id: string; name: string };

type Attachment = AgentMcpAttachment | ChannelMcpAttachment;

/** The connectors of one agent or channel. An agent can also get single tools. */
export function AccessModal({
  orgId,
  target: { kind, id, name },
  servers,
  catalog,
  onClose,
}: {
  orgId: string;
  target: AccessTarget;
  servers: McpServerPublic[];
  catalog: UseMcpCatalog;
  onClose: () => void;
}) {
  const isAgent = kind === "agents";
  const base = isAgent
    ? `/api/settings/agents/${encodeURIComponent(id)}/mcps`
    : `/api/settings/channels/${encodeURIComponent(id)}/mcps`;
  const org = `?organizationId=${encodeURIComponent(orgId)}`;
  const [attachments, setAttachments] = useState<Attachment[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  // A deleted connector can leave its attachment behind. It stays listed, so that it can be removed.
  const rows = [
    ...servers,
    ...(attachments ?? [])
      .filter((a) => !servers.some((server) => server.id === a.mcpServerId))
      .map((a) => ({ id: a.mcpServerId, name: "Deleted connector" })),
  ];

  const load = useCallback(async () => {
    const data = await settingsFetch<{ attachments: Attachment[] }>(
      `${base}${org}`,
      undefined,
      "Failed to load the connectors.",
    );
    setAttachments(data.attachments);
  }, [base, org]);

  useEffect(() => {
    queueMicrotask(() => {
      void load().catch((err) => setError(err instanceof Error ? err.message : String(err)));
      // The catalog of one agent says which tools that agent sees.
      if (isAgent) void catalog.refresh(id);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [load]);

  const close = () => {
    void catalog.refresh();
    onClose();
  };

  const run = async (key: string, action: () => Promise<void>) => {
    setError(null);
    setBusy(key);
    try {
      await action();
      await load();
      await catalog.refresh(isAgent ? id : undefined);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const json = (method: string, body: Record<string, unknown>) => ({
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ organizationId: orgId, ...body }),
  });
  const attach = (serverId: string) =>
    run(serverId, () =>
      settingsFetchVoid(base, json("POST", { mcpServerId: serverId, scope: "worker" }), "Failed to attach the connector."),
    );
  const detach = (serverId: string) =>
    run(serverId, () =>
      settingsFetchVoid(`${base}/${encodeURIComponent(serverId)}${org}`, { method: "DELETE" }, "Failed to remove the connector."),
    );
  const setTier = (serverId: string, onDemand: boolean) =>
    run(serverId, () =>
      settingsFetchVoid(
        `${base}/${encodeURIComponent(serverId)}/tier`,
        json("PATCH", { tier: onDemand ? "dispatch" : "native" }),
        "Failed to change how the tools load.",
      ),
    );

  const toolRows = (server: McpCatalogServer, limited: boolean) => (
    <ul className="w-full divide-y divide-line rounded-field bg-soft px-3">
      {server.tools.map((tool) => {
        const view: CatalogAgentView | undefined = catalog.agentView?.[`${server.id}::${tool.name}`];
        const effective = view ?? tool.effective;
        const granted = tool.grantedAgents.includes(id);
        return (
          <li key={tool.name} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <div className="min-w-0 flex-[1_1_180px]">
              <p className="font-bold break-all">{tool.name}</p>
              <p className="text-small text-mute" title={WHY[effective.source]}>
                {/* Wait for the view of this agent before saying what it can use. */}
                {catalog.agentViewId !== id ? "" : view?.exposed ? "Can use it. " : "Cannot use it. "}
                {permissionLabel(effective.state)}
              </p>
            </div>
            <Button
              kind="card"
              size="xs"
              busy={busy === `${server.id}:${tool.name}`}
              onClick={() =>
                void run(`${server.id}:${tool.name}`, () =>
                  granted
                    ? catalog.revokeToolFromAgent(id, server.id, tool.name)
                    : catalog.grantToolToAgent(id, server.id, tool.name),
                )
              }
            >
              {granted ? "Remove" : limited ? "Give" : "Limit to this tool"}
            </Button>
          </li>
        );
      })}
    </ul>
  );

  return (
    <Modal isOpen onClose={close} title={`Connectors of ${name}`}>
      <div className="space-y-4">
        {error ? <Notice kind="bad" title={error} /> : null}
        {isAgent ? (
          <CurationSuggestionsPanel
            orgId={orgId}
            agentId={id}
            serverNameById={Object.fromEntries(servers.map((s) => [s.id, s.name]))}
            onApply={async (suggestion) => {
              const tier = suggestion.direction === "demote" ? "dispatch" : "native";
              await catalog.updateAttachmentTier(id, suggestion.mcpServerId, tier);
              await load();
            }}
          />
        ) : null}
        {attachments && rows.length === 0 ? <p className="text-mute">No connectors yet.</p> : null}
        {!attachments ? (
          error ? null : <Loading />
        ) : rows.length === 0 ? null : (
          <Group label="Connectors">
            {rows.map((server) => {
              const tools = catalog.catalogByServer[server.id];
              const attachment = attachments.find((a) => a.mcpServerId === server.id);
              const granted = tools?.tools.filter((t) => t.grantedAgents.includes(id)).length ?? 0;
              const usable = tools?.tools.filter((t) => catalog.agentView?.[`${server.id}::${t.name}`]?.exposed).length ?? 0;
              const total = tools?.tools.length ?? 0;
              const tier = (isAgent ? tools?.agentTier : undefined) ?? attachment?.tier;
              // Attached, yet a worker sees none of its tools.
              const inactive = attachment
                ? isInactiveAttachment(attachment.scope, isAgent && tools?.allowlistAgents.includes(id))
                : isAgent && Boolean(tools?.agentTier) && !granted && !usable && total > 0;
              return (
                <Row
                  key={server.id}
                  primary={server.name}
                  badge={inactive ? <Chip>Inactive</Chip> : undefined}
                  secondary={
                    inactive
                      ? INACTIVE_ATTACHMENT_NOTE
                      : !total
                        ? undefined
                        : granted
                          ? `${granted} of ${total} tools given`
                          : total === 1
                            ? "1 tool"
                            : `${total} tools`
                  }
                  actions={
                    <>
                      {isAgent && total > 0 ? (
                        <Button
                          kind="ghost"
                          size="sm"
                          aria-expanded={expanded === server.id}
                          aria-label={`Tools of ${server.name}`}
                          onClick={() => setExpanded(expanded === server.id ? null : server.id)}
                        >
                          Tools
                        </Button>
                      ) : null}
                      {inactive ? (
                        <Button kind="soft" size="sm" disabled={busy === server.id} onClick={() => void attach(server.id)}>
                          Attach again
                        </Button>
                      ) : null}
                      <Button
                        kind="soft"
                        size="sm"
                        disabled={busy === server.id}
                        onClick={() => void (attachment ? detach(server.id) : attach(server.id))}
                      >
                        {attachment ? "Remove" : "Attach"}
                      </Button>
                      {tier ? (
                        <div className="flex w-full items-center justify-end gap-2.5 text-small text-mute">
                          Load tools only when needed
                          <Toggle
                            label={`Load the tools of ${server.name} only when needed`}
                            checked={tier === "dispatch"}
                            disabled={busy === server.id}
                            onChange={(next) => void setTier(server.id, next)}
                          />
                        </div>
                      ) : null}
                      {expanded === server.id && tools ? toolRows(tools, granted > 0) : null}
                    </>
                  }
                  className="[&>div:last-child]:justify-end"
                />
              );
            })}
          </Group>
        )}
      </div>
    </Modal>
  );
}
