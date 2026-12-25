"use client";

import { Wrench } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import type { McpCatalogServer } from "@ujima/api-schema";
import type { Member } from "@ujima/shared";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { Chip, SearchField } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { ToolDetailDrawer } from "./tool-detail-drawer";
import { EFFECT, PermissionSelect } from "./tool-words";
import type { UseMcpCatalog } from "./use-mcp-catalog";

const COLUMNS = ["Tool", "Connector", "Effect", "Permission", "Agents"];

export function ToolsSubtab({ agents, catalog }: { agents: Member[]; catalog: UseMcpCatalog }) {
  const { catalogByServer } = catalog;
  // This list covers every agent, so drop the one-agent view that the access dialog may have left behind.
  useEffect(() => {
    if (catalog.agentViewId !== undefined) void catalog.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const servers = useMemo(
    () => Object.values(catalogByServer).filter((s): s is McpCatalogServer => s !== undefined),
    [catalogByServer],
  );
  const allRows = useMemo(
    () => servers.flatMap((server) => server.tools.map((tool) => ({ tool, server }))),
    [servers],
  );

  const [query, setQuery] = useState("");
  const [riskFilter, setRiskFilter] = useState("all");
  const [serverFilter, setServerFilter] = useState("all");
  const [agentFilter, setAgentFilter] = useState("all");
  const [selected, setSelected] = useState<{ serverId: string; name: string } | null>(null);

  const needsReview = allRows.filter((row) => row.tool.needsReview).length;
  const search = query.trim().toLowerCase();
  const filtered = allRows.filter(({ tool, server }) => {
    if (riskFilter === "needs_review" ? !tool.needsReview : riskFilter !== "all" && tool.risk !== riskFilter) {
      return false;
    }
    if (serverFilter !== "all" && server.id !== serverFilter) return false;
    if (agentFilter !== "all") {
      // An agent with a grant on this server sees only granted tools there. Otherwise attaching shows all of them.
      const agentsOfTool = server.allowlistAgents.includes(agentFilter) ? tool.grantedAgents : tool.attachedAgents;
      if (!agentsOfTool.includes(agentFilter)) return false;
    }
    return !search || `${tool.name} ${tool.description ?? ""} ${server.name}`.toLowerCase().includes(search);
  });

  const selectedServer = selected ? catalogByServer[selected.serverId] : undefined;
  const selectedTool = selectedServer?.tools.find((t) => t.name === selected?.name);
  const agentNames = (ids: string[]) =>
    ids.map((id) => agents.find((agent) => agent.id === id)?.name).filter(Boolean).join(", ");

  if (allRows.length === 0) {
    return <EmptyState icon={Wrench} title="No tools" description="Add a connector and test it to see its tools." />;
  }

  return (
    <>
      {needsReview > 0 && riskFilter !== "needs_review" ? (
        <Notice
          title={needsReview === 1 ? "1 tool needs a review" : `${needsReview} tools need a review`}
          body="Ujima is not sure what they do."
          actions={
            <Button kind="card" size="sm" onClick={() => setRiskFilter("needs_review")}>
              Show
            </Button>
          }
        />
      ) : null}

      <div className="flex flex-wrap items-center gap-2.5">
        <SearchField value={query} onChange={setQuery} placeholder="Find a tool" className="flex-[1_1_240px]" />
        <Select
          ariaLabel="Connector"
          value={serverFilter}
          onChange={(e) => setServerFilter(e.target.value)}
          options={[{ value: "all", label: "All connectors" }, ...servers.map((s) => ({ value: s.id, label: s.name }))]}
          className="w-48 max-sm:w-full"
        />
        <Select
          ariaLabel="Effect"
          value={riskFilter}
          onChange={(e) => setRiskFilter(e.target.value)}
          options={[
            { value: "all", label: "All effects" },
            ...Object.entries(EFFECT).map(([value, label]) => ({ value, label })),
            { value: "needs_review", label: "Needs review" },
          ]}
          className="w-40 max-sm:w-full"
        />
        {agents.length > 0 ? (
          <Select
            ariaLabel="Agent"
            value={agentFilter}
            onChange={(e) => setAgentFilter(e.target.value)}
            options={[{ value: "all", label: "Any agent" }, ...agents.map((a) => ({ value: a.id, label: a.name }))]}
            className="w-40 max-sm:w-full"
          />
        ) : null}
      </div>

      <div className="overflow-x-auto rounded-group border border-line">
        <table className="w-full min-w-140 border-separate border-spacing-0 text-left text-sub">
          <thead>
            <tr>
              {COLUMNS.map((column) => (
                <th key={column} scope="col" className="bg-soft px-4 py-2.25 text-small font-medium text-faint">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody className="[&_td]:border-t [&_td]:border-line [&_td]:px-4 [&_td]:py-2.75 [&_th]:border-t [&_th]:border-line [&_th]:px-4 [&_th]:py-2.75">
            {filtered.map(({ tool, server }) => {
              const open = () => setSelected({ serverId: server.id, name: tool.name });
              const names = agentNames(tool.grantedAgents.length > 0 ? tool.grantedAgents : tool.attachedAgents);
              return (
                <tr key={`${server.id}:${tool.name}`} onClick={open} className="cursor-pointer hover:bg-soft">
                  <th scope="row" className="font-bold">
                    <button type="button" className="text-left break-all">
                      {tool.name}
                    </button>
                    {tool.needsReview ? (
                      <span className="ml-2">
                        <Chip>Needs review</Chip>
                      </span>
                    ) : null}
                  </th>
                  <td>{server.name}</td>
                  <td className="whitespace-nowrap">{EFFECT[tool.risk]}</td>
                  <td>
                    <PermissionSelect tool={tool} onChange={(next) => catalog.setToolRule(server.id, tool.name, next)} />
                  </td>
                  <td className="font-bold text-accent-ink">{names || <span className="text-mute">Nobody</span>}</td>
                </tr>
              );
            })}
            {filtered.length === 0 ? (
              <tr>
                <td colSpan={COLUMNS.length} className="text-center text-mute">
                  No tools match.
                </td>
              </tr>
            ) : null}
          </tbody>
        </table>
      </div>

      {selectedServer && selectedTool ? (
        <ToolDetailDrawer
          tool={selectedTool}
          server={selectedServer}
          agents={agents}
          catalog={catalog}
          onClose={() => setSelected(null)}
        />
      ) : null}
    </>
  );
}
