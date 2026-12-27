"use client";

import { MemberFace } from "@/components/ui/agent-face";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { Loading } from "@/components/ui/parts";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChartColumn } from "lucide-react";
import { TokenUsageResponseSchema, type TokenUsageResponse } from "@ujima/api-schema";
import { useSettingsPage } from "@/features/settings/shared/settings-workspace-context";
import { clientFetchJson } from "@/lib/client-api";

interface TokenTotal {
  id: string;
  label: string;
  inputTokens: number;
  outputTokens: number;
}

function sumBy(usage: TokenUsageResponse["usage"], key: "memberId" | "day"): TokenTotal[] {
  const totals = new Map<string, TokenTotal>();
  for (const row of usage) {
    const id = row[key];
    const total = totals.get(id) ?? { id, label: id, inputTokens: 0, outputTokens: 0 };
    total.inputTokens += row.inputTokens;
    total.outputTokens += row.outputTokens;
    totals.set(id, total);
  }
  return [...totals.values()];
}

export function TokenUsageTab({ orgId }: { orgId: string }) {
  const { members } = useSettingsPage();
  const [report, setReport] = useState<TokenUsageResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    clientFetchJson<unknown>(
      `/api/settings/token-usage?${new URLSearchParams({ organizationId: orgId })}`,
      { signal: controller.signal },
      "Unable to load token use.",
    )
      .then((body) => setReport(TokenUsageResponseSchema.parse(body)))
      .catch((err) => {
        if (!controller.signal.aborted) setError(err instanceof Error ? err.message : "Unable to load token use.");
      });
    return () => controller.abort();
  }, [orgId]);

  const [byAgent, byDay] = useMemo(() => {
    const usage = report?.usage ?? [];
    const names = new Map(members.map((member) => [member.id, member.name]));
    const agents = sumBy(usage, "memberId")
      .map((total) => ({ ...total, label: names.get(total.id) ?? total.id }))
      .sort((a, b) => b.inputTokens + b.outputTokens - (a.inputTokens + a.outputTokens));
    const days = sumBy(usage, "day").map((total) => ({ ...total, label: utcDay(total.id, { weekday: "long", day: "numeric" }) }));
    return [agents, days];
  }, [members, report]);

  if (error) return <Notice kind="bad" title={error} />;
  if (!report) return <Loading />;

  return (
    <>
      <p className="-mt-3 text-mute">Since {utcDay(report.since, { day: "numeric", month: "long" })}. Days are in UTC.</p>
      {report.usage.length === 0 ? (
        <EmptyState
          icon={ChartColumn}
          title="No token use yet"
          description="The tokens of an agent appear here after its next turn, if its provider reports them."
        />
      ) : (
        <>
          <TokenTable
            caption="Usage by agent"
            heading="Agent"
            rows={byAgent}
            leading={(row) => {
              const member = members.find((item) => item.id === row.id);
              return member ? <MemberFace member={member} members={members} size={26} /> : null;
            }}
          />
          <TokenTable caption="Usage by day" heading="Day" rows={byDay} />
          <p className="text-small text-mute">
            Input is the size of the last model call of an answer. Output is the whole answer. The bill of your provider can be higher. Ujima
            has no model prices, so this page cannot show costs.
          </p>
        </>
      )}
    </>
  );
}

/** A day such as "2026-12-24", which the report counts in UTC. */
function utcDay(day: string, format: Intl.DateTimeFormatOptions): string {
  const date = new Date(day);
  return Number.isNaN(date.getTime()) ? day : date.toLocaleDateString("en-GB", { ...format, timeZone: "UTC" });
}

const CELL = "border-t border-line px-2.5 py-2.5 md:px-4";

function TokenTable({
  caption,
  heading,
  rows,
  leading,
}: {
  caption: string;
  heading: string;
  rows: TokenTotal[];
  leading?: (row: TokenTotal) => ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2.5">
      <h2 className="text-section" aria-hidden="true">{caption}</h2>
      <div className="overflow-x-auto rounded-group border border-line">
        <table className="min-w-full text-left text-sub">
          <caption className="sr-only">{caption}</caption>
          <thead className="bg-soft text-label text-faint">
            <tr>
              {[heading, "Input", "Output", "Total"].map((title, index) => (
                <th key={title} scope="col" className={`px-2.5 py-2 font-medium md:px-4 ${index > 0 ? "text-right" : ""}`}>
                  {title}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={row.id}>
                <th scope="row" className={`${CELL} font-bold`}>
                  <span className="flex items-center gap-2.5">
                    {leading?.(row)}
                    {row.label}
                  </span>
                </th>
                {[row.inputTokens, row.outputTokens, row.inputTokens + row.outputTokens].map((value, index) => (
                  <td key={index} className={`${CELL} text-right tabular-nums`}>{value.toLocaleString()}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
