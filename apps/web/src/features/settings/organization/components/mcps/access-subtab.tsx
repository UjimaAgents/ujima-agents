"use client";

import { useEffect, useState } from "react";
import type { ChannelMcpAttachmentsResponse } from "@ujima/api-schema";
import type { McpServerPublic, Member } from "@ujima/shared";
import { MemberFace } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Group, Row, Section } from "@/components/ui/parts";
import { settingsFetch } from "@/features/settings/shared/settings-api";
import { useSettingsPage } from "@/features/settings/shared/settings-workspace-context";
import { AccessModal, type AccessTarget } from "./access-modal";
import type { UseMcpCatalog } from "./use-mcp-catalog";

/** Who may use which connector: whole channels, or single agents. */
export function AccessSubtab({
  orgId,
  agents,
  servers,
  catalog,
}: {
  orgId: string;
  agents: Member[];
  servers: McpServerPublic[];
  catalog: UseMcpCatalog;
}) {
  const { channels } = useSettingsPage();
  const [target, setTarget] = useState<AccessTarget | null>(null);
  const [connected, setConnected] = useState<Record<string, string[]>>({});
  const [error, setError] = useState<string | null>(null);

  // Read the channels again when the dialog closes, because it may have changed one.
  useEffect(() => {
    if (target) return;
    let ignore = false;
    for (const channel of channels) {
      void settingsFetch<ChannelMcpAttachmentsResponse>(
        `/api/settings/channels/${encodeURIComponent(channel.id)}/mcps?organizationId=${encodeURIComponent(orgId)}`,
        undefined,
        `Failed to load the connectors of #${channel.name}.`,
      ).then(
        (data) => {
          if (!ignore) setConnected((all) => ({ ...all, [channel.id]: data.attachments.map((a) => a.mcpServerId) }));
        },
        (err) => {
          if (!ignore) setError(err instanceof Error ? err.message : String(err));
        },
      );
    }
    return () => {
      ignore = true;
    };
  }, [orgId, channels, target]);

  const serverName = (id: string) => servers.find((s) => s.id === id)?.name ?? "Deleted connector";
  const change = (next: AccessTarget) => (
    <Button kind="soft" size="sm" aria-label={`Change access of ${next.name}`} onClick={() => setTarget(next)}>
      Change
    </Button>
  );

  const agentSummary = (agentId: string) => {
    const used = Object.values(catalog.catalogByServer).flatMap((server) => {
      if (!server) return [];
      const granted = server.tools.filter((tool) => tool.grantedAgents.includes(agentId)).length;
      const attached = server.tools.filter((tool) => tool.attachedAgents.includes(agentId)).length;
      const usable = server.allowlistAgents.includes(agentId) ? granted : attached;
      return usable || attached ? [{ name: server.name, usable, total: server.tools.length }] : [];
    });
    if (used.length === 0) return "No connector";
    const usable = used.reduce((sum, s) => sum + s.usable, 0);
    const total = used.reduce((sum, s) => sum + s.total, 0);
    return `${used.map((s) => s.name).join(", ")}. ${usable} of ${total} tools`;
  };

  return (
    <>
      {error ? <Notice kind="bad" title={error} /> : null}

      <Section title="Channels" description="Every agent in the channel can use the connector there.">
        {channels.length === 0 ? <p className="text-mute">No channels yet.</p> : null}
        <Group label="Channels" className={channels.length === 0 ? "hidden" : ""}>
          {channels.map((channel) => (
            <Row
              key={channel.id}
              primary={`#${channel.name}`}
              secondary={connected[channel.id]?.map(serverName).join(", ") || (connected[channel.id] ? "No connector" : "…")}
              actions={change({ kind: "channels", id: channel.id, name: `#${channel.name}` })}
            />
          ))}
        </Group>
      </Section>

      <Section title="Agents" description="The setting of an agent is stronger than the setting of a channel.">
        {agents.length === 0 ? <p className="text-mute">No agents yet.</p> : null}
        <Group label="Agents" className={agents.length === 0 ? "hidden" : ""}>
          {agents.map((agent) => (
            <Row
              key={agent.id}
              leading={<MemberFace member={agent} members={agents} size={36} />}
              primary={agent.name}
              secondary={agentSummary(agent.id)}
              actions={change({ kind: "agents", id: agent.id, name: agent.name })}
            />
          ))}
        </Group>
      </Section>

      {target ? (
        <AccessModal
          key={target.id}
          orgId={orgId}
          target={target}
          servers={servers}
          catalog={catalog}
          onClose={() => setTarget(null)}
        />
      ) : null}
    </>
  );
}
