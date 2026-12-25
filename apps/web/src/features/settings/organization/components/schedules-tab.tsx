"use client";

import { Button, IconButton } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { Chip, Group, Loading, Row, Tile } from "@/components/ui/parts";
import { useCallback, useEffect, useRef, useState, memo } from "react";
import { Clock, Play, Pause, Trash2, RefreshCw } from "lucide-react";
import { SettingsTabActions } from "@/features/settings/shared/settings-layout";
import { clientFetchJson, clientFetchVoid } from "@/lib/client-api";

interface Schedule {
  id: string;
  name: string;
  cronExpression: string;
  prompt: string;
  channelId?: string;
  status: "active" | "paused" | "completed" | "failed";
  lastRunAt?: string;
  nextRunAt?: string;
  runCount: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

function formatDate(iso?: string) {
  if (!iso) return "—";
  return new Date(iso).toLocaleString();
}

function statusVariant(status: Schedule["status"]) {
  if (status === "active") return "good" as const;
  if (status === "paused") return "neutral" as const;
  if (status === "failed") return "bad" as const;
  return "neutral" as const;
}

export const SchedulesTab = memo(function SchedulesTab() {
  const [schedules, setSchedules] = useState<Schedule[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Schedule | null>(null);
  const [deleting, setDeleting] = useState(false);

  const fetchSchedules = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await clientFetchJson<{ jobs?: Schedule[] }>(
        "/api/schedules",
        {},
        "Unable to fetch schedules",
      );
      setSchedules(data.jobs ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load schedules");
    } finally {
      setLoading(false);
    }
  }, []);

  const fetched = useRef(false);
  useEffect(() => {
    if (fetched.current) return;
    fetched.current = true;
    void fetchSchedules();
  }, [fetchSchedules]);

  const toggleStatus = useCallback(async (schedule: Schedule) => {
    const nextStatus = schedule.status === "active" ? "paused" : "active";
    try {
      await clientFetchJson<unknown>(`/api/schedules/${schedule.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      }, "Failed to update schedule");
      setSchedules((prev) =>
        prev.map((s) => (s.id === schedule.id ? { ...s, status: nextStatus as Schedule["status"] } : s)),
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  }, []);

  const deleteSchedule = useCallback(async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await clientFetchVoid(`/api/schedules/${deleteTarget.id}`, { method: "DELETE" }, "Failed to delete schedule");
      setSchedules((prev) => prev.filter((s) => s.id !== deleteTarget.id));
      setDeleteTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget]);

  if (loading) return <Loading label="Loading schedules…" />;

  return (
    <>
      <SettingsTabActions>
        <Button kind="soft" size="sm" onClick={() => void fetchSchedules()}>
          <RefreshCw className="h-3.5 w-3.5" />
          Refresh
        </Button>
      </SettingsTabActions>

      <p className="mb-4 text-sm text-zinc-500 dark:text-zinc-400">
        Create schedules with <code className="rounded bg-zinc-100 px-1 font-mono text-xs dark:bg-zinc-800">/schedule</code> in chat.
      </p>

      {error ? <Notice kind="bad" title={error} /> : null}

      {schedules.length === 0 && !error ? (
          <EmptyState
            icon={Clock}
            title="No schedules"
            description="Type /schedule in a channel to create one."
          />
        ) : (
          <Group>
            {schedules.map((schedule) => (
              <Row
                key={schedule.id}
                leading={<Tile icon={Clock} />}
                primary={schedule.name}
                secondary={
                  <span className="flex flex-col gap-0.5">
                    <span className="truncate">{schedule.prompt}</span>
                    <span className="font-mono text-[11px]">
                      {schedule.cronExpression} · runs {schedule.runCount} · next {formatDate(schedule.nextRunAt)}
                    </span>
                    {schedule.lastError ? (
                      <span className="block text-xs text-destructive">Error: {schedule.lastError}</span>
                    ) : null}
                  </span>
                }
                badge={<Chip tone={statusVariant(schedule.status)}>{schedule.status}</Chip>}
                actions={
                  <>
                    <button
                      type="button"
                      onClick={() => void toggleStatus(schedule)}
                      disabled={schedule.status === "completed"}
                      title={schedule.status === "active" ? "Pause" : "Resume"}
                      className="rounded-lg p-2 text-zinc-400 transition hover:bg-zinc-100 disabled:opacity-40 dark:hover:bg-zinc-800"
                    >
                      {schedule.status === "active" ? (
                        <Pause className="h-4 w-4" />
                      ) : (
                        <Play className="h-4 w-4" />
                      )}
                    </button>
                    <IconButton
                      label="Delete schedule"
                      onClick={() => setDeleteTarget(schedule)}
                    >
                      <Trash2 className="h-4 w-4" />
                    </IconButton>
                  </>
                }
              />
            ))}
          </Group>
        )}

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete schedule"
        message={`Delete "${deleteTarget?.name}"?`}
        confirmLabel="Delete"
        busy={deleting}
        onConfirm={deleteSchedule}
      />
    </>
  );
});
