"use client";

import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { Group, Loading, Row, Tile } from "@/components/ui/parts";
import { useCallback, useEffect, useRef, useState, memo } from "react";
import { Sparkles, RefreshCw } from "lucide-react";
import { SettingsTabActions } from "@/features/settings/shared/settings-layout";
import { clientFetchJson } from "@/lib/client-api";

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

function formatDate(iso?: string) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString();
}

function triggerLabel(type: SelfImprovementReview["triggerType"]): string {
  switch (type) {
    case "heartbeat": return "Heartbeat";
    case "post_turn": return "Post-Turn";
    case "manual": return "Manual";
  }
}

export const SelfImprovementTab = memo(function SelfImprovementTab() {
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
    <div>
      <SettingsTabActions>
        <Button kind="soft" size="sm" onClick={() => void fetchReviews()} disabled={loading}>
          <RefreshCw className="w-4 h-4" />
          Refresh
        </Button>
      </SettingsTabActions>

      {error && <Notice kind="bad" title={error} onDismiss={() => setError(null)} />}

      {reviews.length === 0 && !error ? (
        <EmptyState
          icon={Sparkles}
          title="No self-improvement reviews yet"
          description="Self-improvement reviews are automatically created after heartbeat or post-turn runs. They record what your agents learned and changed."
        />
      ) : (
        <Group>
          {reviews.map((review) => (
            <Row
              key={review.id}
              leading={<Tile icon={Sparkles} />}
              primary={
                <div>
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium uppercase text-muted-foreground">
                      {triggerLabel(review.triggerType)}
                    </span>
                    <span className="text-xs text-muted-foreground">{formatDate(review.createdAt)}</span>
                  </div>
                  <div className="text-sm mt-1 line-clamp-2">{review.summary || "No summary"}</div>
                  <div className="flex gap-4 text-xs text-muted-foreground mt-1">
                    <span>Memory writes: {review.memoryWrites}</span>
                    <span>Procedure writes: {review.procedureWrites}</span>
                  </div>
                </div>
              }
            />
          ))}
        </Group>
      )}
    </div>
  );
});
