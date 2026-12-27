"use client";

import { AgentFace, agentIndex } from "@/components/ui/agent-face";
import { IconButton } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { Loading } from "@/components/ui/parts";
import { useCallback, useEffect, useRef, useState, memo } from "react";
import { Sparkles, RefreshCw } from "lucide-react";
import { SettingsTabActions } from "@/features/settings/shared/settings-layout";
import { useSettingsPage } from "@/features/settings/shared/settings-workspace-context";
import { clientFetchJson } from "@/lib/client-api";
import { when } from "./heartbeats/words";

interface SelfImprovementReview {
  id: string;
  runId: string;
  memberId: string;
  triggerType: "heartbeat" | "post_turn" | "manual";
  summary: string;
  memoryWrites: number;
  procedureWrites: number;
  createdAt: string;
  updatedAt: string;
}

const TRIGGERS = { heartbeat: "after a heartbeat", post_turn: "after a run", manual: "after you asked" } as const;

const saved = (count: number, one: string, many: string) => (count > 0 ? `Saved ${count} ${count === 1 ? one : many}` : null);

export const SelfImprovementTab = memo(function SelfImprovementTab() {
  const { members } = useSettingsPage();
  const [reviews, setReviews] = useState<SelfImprovementReview[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const fetchReviews = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await clientFetchJson<{ reviews?: SelfImprovementReview[] }>(
        "/api/self-improvement/reviews",
        {},
        "Unable to fetch reviews",
      );
      setReviews(data.reviews ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load reviews");
    } finally {
      setLoading(false);
    }
  }, []);

  const fetched = useRef(false);
  useEffect(() => {
    if (fetched.current) return;
    fetched.current = true;
    void fetchReviews();
  }, [fetchReviews]);

  if (loading) return <Loading />;

  return (
    <>
      <SettingsTabActions>
        <IconButton label="Refresh" onClick={() => void fetchReviews()}>
          <RefreshCw />
        </IconButton>
      </SettingsTabActions>

      {error && <Notice kind="bad" title={error} onDismiss={() => setError(null)} />}

      {reviews.length === 0 ? (
        error ? null : (
          <EmptyState
            icon={Sparkles}
            title="No reviews yet"
            description="After a run or a heartbeat, agents write here what they learned and what they saved."
          />
        )
      ) : (
        <ul className="flex flex-col gap-3">
          {reviews.map((review) => {
            const name = members.find((member) => member.id === review.memberId)?.name ?? "An agent";
            const writes = [
              saved(review.memoryWrites, "memory", "memories"),
              saved(review.procedureWrites, "procedure", "procedures"),
            ].filter((text) => text !== null);
            return (
              <li key={review.id} className="flex gap-3.5 rounded-group bg-fill px-4.5 py-3.5">
                <AgentFace name={name} index={agentIndex(members, review.memberId)} />
                <div className="min-w-0 flex-1">
                  <p className="text-sub text-mute">
                    <strong className="text-ink">{name}</strong> {TRIGGERS[review.triggerType]}, {when(review.createdAt)}
                  </p>
                  <p className="break-words">{review.summary || "No summary"}</p>
                  <div className="mt-2.5 flex flex-wrap gap-2">
                    {writes.length > 0 ? (
                      writes.map((text) => (
                        <span key={text} className="rounded-full bg-card px-2.75 py-1 text-label font-bold text-good-ink">
                          {text}
                        </span>
                      ))
                    ) : (
                      <span className="text-small text-mute">Saved nothing</span>
                    )}
                  </div>
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
});
