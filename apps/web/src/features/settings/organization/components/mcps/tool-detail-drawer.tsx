"use client";

import { useState } from "react";
import type { McpCatalogServer, McpCatalogTool } from "@ujima/api-schema";
import type { Member, ToolRiskClass } from "@ujima/shared";
import { MemberFace } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { Chip, Group, Row, Section, Segmented } from "@/components/ui/parts";
import { EFFECT, PermissionSelect, WHY } from "./tool-words";
import type { UseMcpCatalog } from "./use-mcp-catalog";

const RISK_SOURCE: Record<McpCatalogTool["source"], string> = {
  manual: "Set by you.",
  inferred: "Guessed by Ujima.",
  registry: "From the connector catalog.",
  unknown: "Not known.",
};

/** One tool: what it does, whether it needs your OK, and which agents have it. */
export function ToolDetailDrawer({
  tool,
  server,
  agents,
  catalog,
  onClose,
}: {
  tool: McpCatalogTool;
  server: McpCatalogServer;
  agents: Member[];
  catalog: UseMcpCatalog;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const run = async (key: string, action: () => Promise<void>) => {
    setError(null);
    setBusy(key);
    try {
      await action();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  // Only a rule set for everyone can go back to the defaults.
  const platformRule = tool.effective.source.startsWith("platform_");
  // Agents with a grant on any tool of this connector see only their granted tools.
  const limited = new Set(server.allowlistAgents);
  const seeAll = tool.attachedAgents.filter((id) => !limited.has(id)).length;

  return (
    <Modal isOpen onClose={onClose} title={tool.name}>
      <div className="space-y-5">
        <p className="text-mute">
          {server.name}
          {tool.description ? `. ${tool.description}` : ""}
        </p>

        {error ? <Notice kind="bad" title={error} /> : null}

        <Section title="Effect" description={RISK_SOURCE[tool.source]}>
          <fieldset disabled={busy !== null} className="flex flex-wrap items-center gap-2">
            <Segmented
              label="Effect"
              value={tool.risk}
              options={Object.entries(EFFECT).map(([value, label]) => ({ value: value as ToolRiskClass, label }))}
              onChange={(next) => {
                if (next !== tool.risk) void run("risk", () => catalog.setToolClassification(server.id, tool.name, next));
              }}
            />
            {tool.needsReview ? <Chip>Needs review</Chip> : null}
          </fieldset>
        </Section>

        <Section
          title="Permission"
          description={
            platformRule && !tool.effective.exactRule
              ? "A wider rule sets this. Choose a permission to set one for this tool only."
              : WHY[tool.effective.source]
          }
        >
          <div className="flex flex-wrap items-center gap-2">
            <PermissionSelect
              tool={tool}
              onChange={(next) => run("rule", () => catalog.setToolRule(server.id, tool.name, next))}
            />
            {platformRule && tool.effective.exactRule ? (
              <Button
                kind="ghost"
                size="sm"
                busy={busy === "reset"}
                onClick={() => void run("reset", () => catalog.setToolRule(server.id, tool.name, "inherit"))}
              >
                Use the default
              </Button>
            ) : null}
          </div>
        </Section>

        <Section
          title="Agents"
          description="Giving an agent one tool also attaches the connector. The agent then sees only the tools you gave it."
        >
          {agents.length === 0 ? <p className="text-mute">No agents yet.</p> : null}
          <Group label="Agents" className={agents.length === 0 ? "hidden" : ""}>
            {agents.map((agent) => {
              const granted = tool.grantedAgents.includes(agent.id);
              const attached = tool.attachedAgents.includes(agent.id);
              const sees = attached && !limited.has(agent.id);
              return (
                <Row
                  key={agent.id}
                  leading={<MemberFace member={agent} members={agents} size={36} />}
                  primary={agent.name}
                  secondary={
                    granted
                      ? "Has this tool"
                      : sees
                        ? "Has all tools of the connector"
                        : attached
                          ? "Has other tools of the connector"
                          : "No access"
                  }
                  actions={
                    <Button
                      kind="soft"
                      size="sm"
                      busy={busy === agent.id}
                      onClick={() =>
                        void run(agent.id, () =>
                          granted
                            ? catalog.revokeToolFromAgent(agent.id, server.id, tool.name)
                            : catalog.grantToolToAgent(agent.id, server.id, tool.name),
                        )
                      }
                    >
                      {granted ? "Remove" : sees ? "Limit to this tool" : "Give"}
                    </Button>
                  }
                />
              );
            })}
          </Group>
          {seeAll > 0 ? (
            <p className="text-small text-mute">
              {seeAll === 1 ? "1 agent has" : `${seeAll} agents have`} all tools of this connector. Giving one tool limits
              that agent to it and keeps its prompt short.
            </p>
          ) : null}
        </Section>
      </div>
    </Modal>
  );
}
