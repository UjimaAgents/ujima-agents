"use client";

import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { IconButton } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { Chip, Group, Loading, Row, Tile, Toggle } from "@/components/ui/parts";
import { useCallback, useEffect, useRef, useState, memo } from "react";
import { Clock, MessageSquare, Trash2, RefreshCw } from "lucide-react";
import { SettingsTabActions } from "@/features/settings/shared/settings-layout";
import { clientFetchJson, clientFetchVoid } from "@/lib/client-api";
import { cronWords, when } from "./heartbeats/words";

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

function State({ schedule }: { schedule: Schedule }) {
  if (schedule.status === "failed") return <Chip tone="bad">Failed</Chip>;
  if (schedule.status === "completed") return <Chip>Completed</Chip>;
  if (schedule.status === "paused") return <span className="text-sub text-mute">Paused</span>;
  return schedule.nextRunAt ? <span className="text-sub text-mute">Next: {when(schedule.nextRunAt)}</span> : null;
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
      setSchedules((prev) => prev.map((s) => (s.id === schedule.id ? { ...s, status: nextStatus } : s)));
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
        <IconButton label="Refresh" onClick={() => void fetchSchedules()}>
          <RefreshCw />
        </IconButton>
      </SettingsTabActions>

      {error ? <Notice kind="bad" title={error} /> : null}

      {schedules.length === 0 ? (
        error ? null : <EmptyState icon={Clock} title="No schedules yet" description="Ujima sends a message for you at the time you choose." />
      ) : (
        <Group label="Schedules">
          {schedules.map((schedule) => (
            <Row
              key={schedule.id}
              leading={<Tile icon={Clock} />}
              primary={schedule.name}
              secondary={
                <>
                  <span className="block">{schedule.prompt}</span>
                  <span className="block text-small" title={schedule.cronExpression}>
                    {cronWords(schedule.cronExpression)}
                    {schedule.runCount > 0 ? ` · ${schedule.runCount} ${schedule.runCount === 1 ? "run" : "runs"}` : null}
                  </span>
                  {schedule.lastError ? <span className="block text-small text-bad-ink">Error: {withSettingsLinks(schedule.lastError)}</span> : null}
                </>
              }
              actions={
                <>
                  <State schedule={schedule} />
                  <IconButton label={`Delete ${schedule.name}`} onClick={() => setDeleteTarget(schedule)}>
                    <Trash2 />
                  </IconButton>
                  <Toggle
                    label={schedule.name}
                    checked={schedule.status === "active"}
                    disabled={schedule.status === "completed"}
                    onChange={() => void toggleStatus(schedule)}
                  />
                </>
              }
            />
          ))}
        </Group>
      )}

      <div className="flex items-center gap-3 rounded-3xl bg-fill px-4.5 py-3.5">
        <MessageSquare className="size-5 shrink-0 text-mute" aria-hidden="true" />
        <p>
          To add one, write <code className="rounded-md bg-tint px-1.5 py-0.5 font-mono text-small text-accent-ink">/schedule</code> in a chat and say when.
        </p>
      </div>

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Delete schedule"
        message={`Delete "${deleteTarget?.name}"?`}
        confirmLabel="Delete"
        danger
        busy={deleting}
        onConfirm={deleteSchedule}
      />
    </>
  );
});
