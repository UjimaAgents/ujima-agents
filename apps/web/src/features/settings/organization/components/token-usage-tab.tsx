"use client";

import { useEffect, useMemo, useState } from "react";
import { ChartColumn } from "lucide-react";
import { TokenUsageResponseSchema, type TokenUsageResponse } from "@ujima/api-schema";
import { SettingsErrorAlert, SettingsLoading } from "@/features/settings/shared/settings-alert";
import { SettingsEmptyState } from "@/features/settings/shared/settings-empty-state";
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
    return [agents, sumBy(usage, "day")];
  }, [members, report]);

  if (error) return <SettingsErrorAlert message={error} />;
  if (!report) return <SettingsLoading />;

  return (
    <div className="space-y-6">
      <p className="text-sm text-zinc-600 dark:text-zinc-400">
        Tokens recorded on agent replies since {report.since}, in UTC days. As under each reply, input is the size of the
        last model call and output is the whole reply, so a provider bill can be higher. Ujima has no model prices, so
        this page cannot show costs.
      </p>
      {report.usage.length === 0 ? (
        <SettingsEmptyState
          icon={ChartColumn}
          title="No token use yet"
          description="Totals appear here after an agent replies with a provider that reports tokens."
        />
      ) : (
        <>
          <TokenTable caption="Tokens per agent" heading="Agent" rows={byAgent} />
          <TokenTable caption="Tokens per day" heading="Day" rows={byDay} />
        </>
      )}
    </div>
  );
}

function TokenTable({ caption, heading, rows }: { caption: string; heading: string; rows: TokenTotal[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-zinc-200 dark:border-zinc-800">
      <table className="min-w-full text-left text-sm">
        <caption className="px-4 py-3 text-left text-sm font-semibold text-zinc-900 dark:text-zinc-100">
          {caption}
        </caption>
        <thead className="border-y border-zinc-200 bg-zinc-50 text-xs font-semibold uppercase tracking-wider text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
          <tr>
            <th scope="col" className="px-4 py-3">{heading}</th>
            <th scope="col" className="px-4 py-3 text-right">Input</th>
            <th scope="col" className="px-4 py-3 text-right">Output</th>
            <th scope="col" className="px-4 py-3 text-right">Total</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-zinc-200 text-zinc-700 dark:divide-zinc-800 dark:text-zinc-300">
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row" className="px-4 py-3 font-medium text-zinc-900 dark:text-zinc-100">{row.label}</th>
              {[row.inputTokens, row.outputTokens, row.inputTokens + row.outputTokens].map((value, index) => (
                <td key={index} className="px-4 py-3 text-right tabular-nums">{value.toLocaleString()}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
