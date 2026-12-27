"use client";

import { MemberFace } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Group, Row } from "@/components/ui/parts";
import { Select } from "@/components/ui/select";
import { useState, useCallback, memo } from "react";
import type { OrganizationSettingsResponse } from "@ujima/api-schema";
import { SettingsTabActions } from "@/features/settings/shared/settings-layout";
import { roleTitle } from "@/features/team/role-title";
import { clientFetchJson } from "@/lib/client-api";

type Member = NonNullable<OrganizationSettingsResponse["members"]>[number];

export const OrgChartTab = memo(function OrgChartTab({
  orgId,
  members,
  organizationChart,
  rolePresets,
  onSaved,
}: {
  orgId: string;
  members: Member[];
  organizationChart: { reportsTo: Record<string, string> };
  rolePresets: { name: string; title: string }[];
  onSaved: (chart: { reportsTo: Record<string, string> }) => void;
}) {
  const agents = members.filter((m) => m.kind === "agent" && !m.retiredAt);
  const people = members.filter((m) => m.kind === "human" && !m.retiredAt);
  const owner = people.find((m) => m.roleName === "owner");

  const [reportsTo, setReportsTo] = useState<Record<string, string>>(() =>
    Object.fromEntries(agents.map((agent) => [agent.id, organizationChart.reportsTo[agent.id] ?? owner?.id ?? ""])),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  const handleSave = useCallback(async () => {
    if (!orgId) return;
    setError(null);
    setSuccess(false);
    setSaving(true);
    try {
      await clientFetchJson<unknown>("/api/settings/organization", {
        method: "PATCH",
        body: JSON.stringify({
          organizationId: orgId,
          organizationChart: { reportsTo },
        }),
      }, "Failed to update org chart.");
      onSaved({ reportsTo });
      setSuccess(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to save.");
    } finally {
      setSaving(false);
    }
  }, [orgId, reportsTo, onSaved]);

  const reportsOf = (id: string) => agents.filter((agent) => reportsTo[agent.id] === id);

  // An agent has one manager, so a circle of agents is never reached from a person and cannot loop here.
  const branch = (member: Member) => {
    const reports = reportsOf(member.id);
    return (
      <div className="flex flex-col items-center max-md:items-stretch">
        <div className="flex w-47 items-center gap-2.5 rounded-group border border-line bg-card px-3 py-3 max-md:w-full">
          <MemberFace member={member} members={members} size={36} />
          <div className="min-w-0">
            <p className="truncate font-extrabold">{member.name}</p>
            <p className="truncate text-small text-mute">{roleTitle(member.roleName, rolePresets)}</p>
          </div>
        </div>
        {reports.length > 0 ? (
          <>
            <span className="h-6 w-0.5 bg-line max-md:hidden" />
            <ul className="flex max-md:mt-2 max-md:ml-5 max-md:flex-col max-md:gap-2 max-md:border-l-2 max-md:border-line max-md:pl-3">
              {reports.map((report) => (
                <li
                  key={report.id}
                  className="relative px-1.5 pt-6 before:absolute before:inset-x-0 before:top-0 before:h-0.5 before:bg-line after:absolute after:top-0 after:left-1/2 after:h-6 after:w-0.5 after:-translate-x-1/2 after:bg-line first:before:left-1/2 last:before:right-1/2 only:before:hidden max-md:p-0 max-md:before:hidden max-md:after:hidden"
                >
                  {branch(report)}
                </li>
              ))}
            </ul>
          </>
        ) : null}
      </div>
    );
  };

  return (
    <>
      <SettingsTabActions>
        <Button busy={saving} onClick={() => void handleSave()}>
          Save
        </Button>
      </SettingsTabActions>

      {success ? (
        <p role="status" className="text-sub text-mute">
          Saved
        </p>
      ) : null}
      {error ? <Notice kind="bad" title={error} /> : null}

      <div className="shrink-0 overflow-x-auto rounded-bubble bg-soft px-4 py-7 max-md:py-4">
        <div className="mx-auto flex w-max gap-6 max-md:w-full max-md:flex-col">
          {people
            .filter((person) => person === owner || reportsOf(person.id).length > 0)
            .map((person) => (
              <div key={person.id}>{branch(person)}</div>
            ))}
        </div>
      </div>

      <Group>
        {agents.map((agent) => (
          <Row
            key={agent.id}
            leading={<MemberFace member={agent} members={members} size={32} />}
            primary={agent.name}
            secondary={roleTitle(agent.roleName, rolePresets)}
            actions={
              <>
                <span className="text-sub text-mute">reports to</span>
                <Select
                  ariaLabel={`${agent.name} reports to`}
                  className="w-50"
                  value={reportsTo[agent.id] ?? ""}
                  onChange={(event) => {
                    setReportsTo((prev) => ({ ...prev, [agent.id]: event.target.value }));
                    setSuccess(false);
                  }}
                  options={[...people, ...agents]
                    .filter((m) => m.id !== agent.id)
                    .map((m) => ({
                      value: m.id,
                      label: m.name,
                      leading: <MemberFace member={m} members={members} size={22} />,
                    }))}
                />
              </>
            }
          />
        ))}
      </Group>
    </>
  );
});
