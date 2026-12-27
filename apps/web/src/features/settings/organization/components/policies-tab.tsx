"use client";

import { MemberFace } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { Group, Loading, Row, Section, Tile, Toggle } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { Folder, Pencil, ShieldCheck, SquareTerminal } from "lucide-react";
import { useCallback, useEffect, useState, memo } from "react";
import type { ShellApprovalMode } from "@ujima/shared/browser";
import { normalizeOrgShellApprovalMode } from "@ujima/shared/browser";
import type { PolicyAllowRule } from "@ujima/api-schema";
import { settingsFetch, settingsFetchVoid } from "@/features/settings/shared/settings-api";
import { SettingsTabActions } from "@/features/settings/shared/settings-layout";
import { isAppRule } from "./mcps/allowed-apps";
import { useSettingsPage } from "@/features/settings/shared/settings-workspace-context";

const SHELL_MODES: { value: ShellApprovalMode; label: string; description: string }[] = [
  { value: "always_review", label: "Ask me every time", description: "You can also choose this for one agent" },
  { value: "auto_review", label: "Ask when it is risky", description: "Each agent's model lets safe commands run" },
  { value: "allow_all", label: "Never ask", description: "Full access to the internet and any file on this computer" },
];

/** The stored rule as a sentence, and where it applies. */
function describeRule({ mcpId, toolName }: PolicyAllowRule, connector: string | undefined, root: string) {
  const path = root && mcpId.startsWith(`${root}/`) ? mcpId.slice(root.length + 1) : mcpId === root ? "the project folder" : mcpId;
  const tool = /^(.*) with the same arguments$/.exec(toolName)?.[1];
  if (tool) {
    const name = connector ? `the connector ${connector}` : "a connector";
    return { sentence: `Use ${tool.replaceAll("_", " ")} with ${name}, with the same details`, folder: "" };
  }
  const command = /^any (.+) command$/.exec(toolName)?.[1];
  const file = /^(any|one exact) (read|write)$/.exec(toolName);
  if (file) {
    const verb = file[2] === "write" ? "Edit" : "Read";
    return { sentence: file[1] === "any" ? `${verb} ${path}` : `${verb} one exact part of ${path}`, folder: "" };
  }
  if (!mcpId.startsWith("/")) return { sentence: `Use ${toolName}`, folder: "" };
  return { sentence: command ? `Run any ${command} command` : `Run ${toolName}`, folder: mcpId === root ? "" : path };
}

const sinceDate = (value: string) => new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "long" });

export const PoliciesTab = memo(function PoliciesTab({
  orgId,
  policies,
  onSaved,
}: {
  orgId: string;
  policies: {
    requireApprovalForWrites: boolean;
    requireApprovalForShell?: boolean;
    shellApprovalMode?: ShellApprovalMode;
    workspaceBoundaryMode: string;
  };
  onSaved: (saved: { requireApprovalForWrites: boolean; shellApprovalMode: ShellApprovalMode }) => void;
}) {
  const { members, mcpServers, orgSettings, teamSettings } = useSettingsPage();
  const root = orgSettings?.organization.workspace.root ?? teamSettings?.workspace.root ?? "";
  const initialShellMode = normalizeOrgShellApprovalMode(policies);

  const [requireApprovalForWrites, setRequireApprovalForWrites] = useState(policies.requireApprovalForWrites);
  const [shellApprovalMode, setShellApprovalMode] = useState<ShellApprovalMode>(initialShellMode);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const [rules, setRules] = useState<PolicyAllowRule[]>([]);
  const [rulesLoading, setRulesLoading] = useState(true);
  const [rulesError, setRulesError] = useState<string | null>(null);
  const [revokeTarget, setRevokeTarget] = useState<PolicyAllowRule | null>(null);
  const [revoking, setRevoking] = useState(false);

  const dirty =
    requireApprovalForWrites !== policies.requireApprovalForWrites || shellApprovalMode !== initialShellMode;

  const handleSave = useCallback(async () => {
    if (!orgId) return;
    setError(null);
    setSuccess(false);
    setSaving(true);
    try {
      await settingsFetchVoid(
        `/api/orgs/${encodeURIComponent(orgId)}/policies`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId: orgId, requireApprovalForWrites, shellApprovalMode }),
        },
        "Failed to update policies.",
      );
      onSaved({ requireApprovalForWrites, shellApprovalMode });
      setSuccess(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save.");
    } finally {
      setSaving(false);
    }
  }, [orgId, requireApprovalForWrites, shellApprovalMode, onSaved]);

  const loadRules = useCallback(
    () =>
      settingsFetch<{ rules: PolicyAllowRule[] }>(
        `/api/orgs/${encodeURIComponent(orgId)}/policies/rules`,
        { method: "GET" },
        "Failed to load standing approvals.",
      )
        .then(
          (data) => {
            // Allowed apps have their own list, in Settings, Tools.
            setRules((data.rules ?? []).filter((rule) => !isAppRule(rule)));
            setRulesError(null);
          },
          (err) => {
            setRules([]);
            setRulesError(err instanceof Error ? err.message : "Failed to load.");
          },
        )
        .finally(() => setRulesLoading(false)),
    [orgId],
  );

  useEffect(() => {
    if (orgId) void loadRules();
  }, [orgId, loadRules]);

  const handleRevoke = useCallback(async () => {
    if (!orgId || !revokeTarget) return;
    setRevoking(true);
    setRulesError(null);
    const target = revokeTarget;
    const { agentId, mcpId, toolName } = target;
    // Optimistic removal
    setRules((prev) => prev.filter((r) => !(r.agentId === agentId && r.mcpId === mcpId && r.toolName === toolName)));
    setRevokeTarget(null);
    try {
      await settingsFetchVoid(
        `/api/orgs/${encodeURIComponent(orgId)}/policies/rules`,
        {
          method: "DELETE",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ agentId, mcpId, toolName }),
        },
        "Failed to revoke the approval.",
      );
    } catch (err) {
      setRules((prev) => [...prev, target]);
      setRulesError(err instanceof Error ? err.message : "Failed to revoke.");
    } finally {
      setRevoking(false);
    }
  }, [orgId, revokeTarget]);

  const describe = (rule: PolicyAllowRule) =>
    describeRule(rule, mcpServers.find((server) => server.id === rule.mcpId)?.name, root);
  const shell = SHELL_MODES.find((mode) => mode.value === shellApprovalMode);

  return (
    <>
      {dirty ? (
        <SettingsTabActions>
          <Button busy={saving} onClick={() => void handleSave()}>
            Save
          </Button>
        </SettingsTabActions>
      ) : null}

      <Group>
        <Row
          leading={<Tile icon={Pencil} />}
          primary="Ask before a file changes"
          secondary="Agents show you the change first"
          actions={
            <Toggle
              label="Ask before a file changes"
              checked={requireApprovalForWrites}
              onChange={(value) => {
                setRequireApprovalForWrites(value);
                setSuccess(false);
              }}
            />
          }
        />
        <Row
          leading={<Tile icon={SquareTerminal} />}
          primary="Run a command"
          secondary={shell?.description}
          actions={
            <Select
              ariaLabel="Run a command"
              className="w-60 max-md:w-[calc(100vw-4rem)]"
              value={shellApprovalMode}
              onChange={(event) => {
                setShellApprovalMode(event.target.value as ShellApprovalMode);
                setSuccess(false);
              }}
              options={SHELL_MODES}
            />
          }
        />
        <Row
          className="max-md:flex-nowrap"
          leading={<Tile icon={Folder} />}
          primary="Leave the project folder"
          secondary={root ? <span className="font-mono text-label break-all">{root}</span> : null}
          actions={<strong className="px-2.5">{policies.workspaceBoundaryMode === "hard" ? "Never" : "Allowed"}</strong>}
        />
      </Group>

      {success && !dirty ? (
        <p role="status" className="-mt-2 text-sub text-mute">
          Saved
        </p>
      ) : null}
      {error ? <Notice kind="bad" title={error} /> : null}

      <Section title="Standing approvals" description="Agents do these without a question. Revoke one to be asked again.">
        {rulesLoading ? (
          <Loading />
        ) : rulesError ? (
          <Notice
            kind="bad"
            title={rulesError}
            actions={
              <Button
                kind="soft"
                size="sm"
                onClick={() => {
                  setRulesLoading(true);
                  void loadRules();
                }}
              >
                Retry
              </Button>
            }
          />
        ) : rules.length === 0 ? (
          <EmptyState
            icon={ShieldCheck}
            title="No standing approvals"
            description="When you choose to always allow something, it shows here."
          />
        ) : (
          <Group>
            {rules.map((rule) => {
              const agent = members.find((member) => member.id === rule.agentId);
              const { sentence, folder } = describe(rule);
              const since = rule.updatedAt ? `Since ${sinceDate(rule.updatedAt)}` : "";
              return (
                <Row
                  key={`${rule.agentId}-${rule.mcpId}-${rule.toolName}`}
                  className="max-md:flex-nowrap"
                  leading={agent ? <MemberFace member={agent} members={members} size={36} /> : <Tile icon={ShieldCheck} />}
                  primary={<span className="min-w-0 break-words">{sentence}</span>}
                  secondary={[agent?.name, since && (folder ? `${since}, in ${folder}` : since), rule.reason]
                    .filter(Boolean)
                    .join(". ")}
                  actions={
                    <Button kind="soft" size="sm" onClick={() => setRevokeTarget(rule)}>
                      Revoke
                    </Button>
                  }
                />
              );
            })}
          </Group>
        )}
      </Section>

      <ConfirmDialog
        isOpen={!!revokeTarget}
        onClose={() => setRevokeTarget(null)}
        title="Revoke this approval?"
        message={revokeTarget ? `${describe(revokeTarget).sentence}. Agents will ask you before they do this again.` : ""}
        confirmLabel="Revoke"
        busy={revoking}
        onConfirm={() => void handleRevoke()}
      />
    </>
  );
});
