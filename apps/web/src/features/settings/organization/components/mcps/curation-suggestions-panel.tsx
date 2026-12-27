"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronRight, RefreshCw } from "lucide-react";
import type {
  TierCurationSuggestionsResponse,
  RefreshTierCurationResponse,
} from "@ujima/api-schema";
import type { TierCurationSuggestion } from "@ujima/shared";
import { Button } from "@/components/ui/button";
import { Notice } from "@/components/ui/notice";
import { Group, Loading, Row } from "@/components/ui/parts";
import { settingsFetch } from "@/features/settings/shared/settings-api";

/**
 * Suggestions to load the tools of a connector only when needed, or always, for one agent.
 * Applying one uses the same endpoint as the switch, so the audit trail looks the same.
 */
export function CurationSuggestionsPanel({
  orgId,
  agentId,
  serverNameById,
  onApply,
}: {
  orgId: string;
  agentId: string;
  serverNameById: Record<string, string>;
  onApply: (suggestion: TierCurationSuggestion) => Promise<void>;
}) {
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<TierCurationSuggestionsResponse | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const loading = data === null && error === null;
  const fetchedFor = useRef<string | null>(null);

  const fetchData = useCallback(async () => {
    try {
      const res = await settingsFetch<TierCurationSuggestionsResponse>(
        `/api/settings/mcps/tier-curation-suggestions?organizationId=${encodeURIComponent(orgId)}`,
        { method: "GET" },
        "Failed to load the suggestions.",
      );
      setData(res);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [orgId]);

  useEffect(() => {
    if (!expanded) return;
    if (fetchedFor.current === orgId) return;
    fetchedFor.current = orgId;
    void fetchData();
  }, [expanded, orgId, fetchData]);

  const allSuggestions = data?.suggestions ?? [];
  const agentSuggestions = allSuggestions.filter((s) => s.memberId === agentId);

  const handleApply = useCallback(
    async (suggestion: TierCurationSuggestion) => {
      setBusyId(suggestion.id);
      // The row goes only when both calls worked. Applying again is safe.
      try {
        await onApply(suggestion);
        await settingsFetch(
          `/api/settings/mcps/tier-curation-suggestions/${encodeURIComponent(suggestion.id)}`,
          {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({
              organizationId: orgId,
              status: "applied",
            }),
          },
          "The change is saved, but the suggestion is still open. Apply it again.",
        );
        setData((current) =>
          current
            ? {
                ...current,
                suggestions: current.suggestions.filter((s) => s.id !== suggestion.id),
                summary: {
                  ...current.summary,
                  pending: Math.max(0, current.summary.pending - 1),
                  demoteCount:
                    suggestion.direction === "demote"
                      ? Math.max(0, current.summary.demoteCount - 1)
                      : current.summary.demoteCount,
                  promoteCount:
                    suggestion.direction === "promote"
                      ? Math.max(0, current.summary.promoteCount - 1)
                      : current.summary.promoteCount,
                },
              }
            : current,
        );
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setBusyId(null);
      }
    },
    [onApply, orgId],
  );

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    setError(null);
    try {
      await settingsFetch<RefreshTierCurationResponse>(
        `/api/settings/mcps/tier-curation-suggestions/refresh`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ organizationId: orgId }),
        },
        "Failed to refresh the suggestions.",
      );
      await fetchData();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setRefreshing(false);
    }
  }, [orgId, fetchData]);

  return (
    <div className="rounded-group border border-line">
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        aria-expanded={expanded}
        className="flex w-full items-center gap-2 px-4 py-3 text-left"
      >
        {expanded ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
        <span className="font-bold">Suggestions</span>
        {agentSuggestions.length > 0 ? <span className="text-small text-mute">{agentSuggestions.length}</span> : null}
      </button>
      {expanded ? (
        <div className="space-y-2 border-t border-line px-2 py-2">
          <div className="flex items-center justify-between gap-2 px-2">
            <p className="text-small text-mute">From the last 30 runs.</p>
            <Button kind="ghost" size="xs" busy={refreshing} onClick={() => void handleRefresh()}>
              <RefreshCw />
              Refresh
            </Button>
          </div>

          {error ? <Notice kind="bad" title={error} /> : null}

          {loading ? (
            <Loading />
          ) : agentSuggestions.length === 0 ? (
            <p className="px-2 pb-1 text-small text-mute">No suggestions for this agent.</p>
          ) : (
            <Group label="Suggestions">
            {agentSuggestions.map((s) => (
              <Row
                key={s.id}
                primary={`${serverNameById[s.mcpServerId] ?? s.mcpServerId}: ${
                  s.direction === "demote" ? "load only when needed" : "always load"
                }`}
                secondary={s.rationale}
                actions={
                  <Button kind="soft" size="sm" busy={busyId === s.id} onClick={() => void handleApply(s)}>
                    Apply
                  </Button>
                }
              />
            ))}
            </Group>
          )}
        </div>
      ) : null}
    </div>
  );
}
