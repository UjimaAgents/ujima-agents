import { useEffect, useState } from "react";
import { AppWindow, Lock, X } from "lucide-react";
import type { PolicyAllowRule } from "@ujima/api-schema";
import type { Member } from "@ujima/shared";
import { MemberFace } from "@/components/ui/agent-face";
import { Notice } from "@/components/ui/notice";
import { Group, Row, Section } from "@/components/ui/parts";
import { settingsFetch, settingsFetchVoid } from "@/features/settings/shared/settings-api";
import { ComputerAccessRows, useComputerAccess } from "@/features/workspace/components/chat/computer-access-dialog";

export const isAppRule = (rule: PolicyAllowRule) => rule.mcpId.startsWith("computer:");

/** What macOS must allow before agents can use apps. Not shown where agents cannot use any. */
export function MacAccess({ orgId }: { orgId: string }) {
  const access = useComputerAccess(orgId);
  if (!access?.available) return null;
  const ready = access.granted && access.pictures;
  return (
    <Section
      title="Apps on this Mac"
      description={ready ? "Your agents can use your apps. They ask before they use a new one" : "Switch on Ujima in both lists, and your agents can use your apps"}
    >
      <ComputerAccessRows organizationId={orgId} access={access} />
    </Section>
  );
}

/** The apps that agents use without a question. There is nothing to set up, so without such an app there is nothing to see. */
export function AllowedApps({ orgId, members }: { orgId: string; members: Member[] }) {
  const [rules, setRules] = useState<PolicyAllowRule[]>([]);
  const [error, setError] = useState("");
  const url = `/api/orgs/${encodeURIComponent(orgId)}/policies/rules`;

  useEffect(() => {
    settingsFetch<{ rules: PolicyAllowRule[] }>(url, { method: "GET" }, "Failed to load the allowed apps.").then(
      (data) => setRules(data.rules.filter(isAppRule)),
      (reason: Error) => setError(reason.message),
    );
  }, [url]);

  const takeBack = async (rule: PolicyAllowRule) => {
    setError("");
    try {
      const { agentId, mcpId, toolName } = rule;
      await settingsFetchVoid(
        url,
        { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ agentId, mcpId, toolName }) },
        "Failed to take the app away.",
      );
      setRules((all) => all.filter((item) => item !== rule));
    } catch (reason) {
      setError((reason as Error).message);
    }
  };

  if (rules.length === 0) return error ? <Notice kind="bad" title={error} /> : null;
  return (
    <Section title="Apps you always allow" description="Take one away, and the agent asks you again">
      {error ? <Notice kind="bad" title={error} /> : null}
      <Group label="Apps you always allow">
        {[...new Set(rules.map((rule) => rule.agentId))].map((agentId) => {
          const agent = members.find((member) => member.id === agentId);
          return (
            <Row
              key={agentId}
              leading={agent ? <MemberFace member={agent} members={members} size={36} /> : null}
              primary={agent?.name ?? agentId}
              actions={rules
                .filter((rule) => rule.agentId === agentId)
                .map((rule) => (
                  <span key={rule.mcpId} className="flex items-center gap-2 rounded-full bg-fill py-1 pr-1 pl-3.5">
                    <AppWindow className="size-4 text-mute" aria-hidden="true" />
                    {rule.toolName}
                    <button
                      type="button"
                      aria-label={`Take ${rule.toolName} away from ${agent?.name ?? agentId}`}
                      onClick={() => void takeBack(rule)}
                      className="flex size-8 items-center justify-center rounded-full text-mute hover:bg-line hover:text-ink"
                    >
                      <X className="size-4" />
                    </button>
                  </span>
                ))}
            />
          );
        })}
      </Group>
      <p className="flex gap-3 px-1.5 text-mute">
        <Lock className="mt-1 size-4 shrink-0" aria-hidden="true" />
        No agent can use password managers or Ujima itself.
      </p>
    </Section>
  );
}
