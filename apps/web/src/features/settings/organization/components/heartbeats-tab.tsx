"use client";

import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { AgentFace, agentIndex } from "@/components/ui/agent-face";
import { Button, IconButton } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { MenuItem, MoreMenu } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { Chip, Group, Loading, Row, Toggle } from "@/components/ui/parts";
import { useCallback, useEffect, useMemo, useRef, useState, memo } from "react";
import { ArrowUpRight, Plus, RefreshCw, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { SettingsTabActions } from "@/features/settings/shared/settings-layout";
import { useSettingsPage } from "@/features/settings/shared/settings-workspace-context";
import { visibleWorkspaceChannels } from "@/features/workspace/workspace-channels";
import {
  HeartbeatFormModal,
  type HeartbeatFormValues,
} from "./heartbeats/heartbeat-form-modal";
import { cronWords, when } from "./heartbeats/words";
import { clientFetchJson, clientFetchVoid } from "@/lib/client-api";

interface Heartbeat {
  id: string;
  name: string;
  cronExpression: string;
  prompt: string;
  channelId?: string;
  memberId: string;
  status: "active" | "paused" | "completed" | "failed";
  lastRunAt?: string;
  nextRunAt?: string;
  runCount: number;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
}

type HeartbeatFormState =
  | { mode: "create" }
  | { mode: "edit"; heartbeat: Heartbeat }
  | null;

export const HeartbeatsTab = memo(function HeartbeatsTab() {
  const router = useRouter();
  const { channels, members } = useSettingsPage();
  const [heartbeats, setHeartbeats] = useState<Heartbeat[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Heartbeat | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [formState, setFormState] = useState<HeartbeatFormState>(null);

  const availableChannels = useMemo(
    () => visibleWorkspaceChannels(channels).map((channel) => ({ id: channel.id, name: channel.name })),
    [channels],
  );
  const agents = useMemo(
    () => members.filter((m) => m.kind === "agent" && !m.retiredAt).map((m) => ({ id: m.id, name: m.name, face: agentIndex(members, m.id) })),
    [members],
  );
  const channelNameById = useMemo(
    () => new Map(availableChannels.map((channel) => [channel.id, channel.name])),
    [availableChannels],
  );

  const fetchHeartbeats = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await clientFetchJson<{ jobs?: Heartbeat[] }>(
        "/api/heartbeats",
        {},
        "Unable to fetch heartbeats",
      );
      setHeartbeats(data.jobs ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load heartbeats");
    } finally {
      setLoading(false);
    }
  }, []);

  const fetched = useRef(false);
  useEffect(() => {
    if (fetched.current) return;
    fetched.current = true;
    void fetchHeartbeats();
  }, [fetchHeartbeats]);

  const saveHeartbeat = useCallback(
    async (values: HeartbeatFormValues) => {
      const active = formState;
      const endpoint = active?.mode === "edit" ? `/api/heartbeats/${active.heartbeat.id}` : "/api/heartbeats";
      const method = active?.mode === "edit" ? "PATCH" : "POST";
      await clientFetchJson<unknown>(endpoint, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(values),
      }, `Failed to ${active?.mode === "edit" ? "update" : "create"} heartbeat`);
      await fetchHeartbeats();
    },
    [fetchHeartbeats, formState],
  );

  const toggleStatus = useCallback(async (heartbeat: Heartbeat) => {
    const nextStatus = heartbeat.status === "active" ? "paused" : "active";
    try {
      await clientFetchJson<unknown>(`/api/heartbeats/${heartbeat.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status: nextStatus }),
      }, "Failed to update heartbeat");
      await fetchHeartbeats();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  }, [fetchHeartbeats]);

  const deleteHeartbeat = useCallback(async () => {
    if (!deleteTarget) return;
    setDeleting(true);
    try {
      await clientFetchVoid(`/api/heartbeats/${deleteTarget.id}`, { method: "DELETE" }, "Failed to delete heartbeat");
      setDeleteTarget(null);
      await fetchHeartbeats();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Delete failed");
    } finally {
      setDeleting(false);
    }
  }, [deleteTarget, fetchHeartbeats]);

  if (loading) return <Loading />;

  const addButton = (
    <Button disabled={availableChannels.length === 0} onClick={() => setFormState({ mode: "create" })}>
      <Plus aria-hidden="true" />
      <span>
        New<span className="max-sm:sr-only"> heartbeat</span>
      </span>
    </Button>
  );

  return (
    <>
      <SettingsTabActions>
        <IconButton label="Refresh" onClick={() => void fetchHeartbeats()}>
          <RefreshCw />
        </IconButton>
        {heartbeats.length > 0 ? addButton : null}
      </SettingsTabActions>

      {error && <Notice kind="bad" title={error} onDismiss={() => setError(null)} />}

      {heartbeats.length === 0 ? (
        error ? null : (
          <EmptyState
            picture={<AgentFace name="Agent" index={1} size={80} />}
            title="No heartbeats yet"
            description="Let an agent check a channel every hour, every day or every Monday."
            action={addButton}
          />
        )
      ) : (
        <Group label="Heartbeats">
          {heartbeats.map((heartbeat) => {
            const agent = agents.find((item) => item.id === heartbeat.memberId);
            const channelName = heartbeat.channelId ? channelNameById.get(heartbeat.channelId) ?? heartbeat.channelId : "";
            const runs = [
              heartbeat.runCount > 0 ? `${heartbeat.runCount} ${heartbeat.runCount === 1 ? "run" : "runs"}` : "",
              heartbeat.status === "active" && heartbeat.nextRunAt ? `next ${when(heartbeat.nextRunAt)}` : "",
            ].filter(Boolean);

            return (
              <Row
                key={heartbeat.id}
                leading={<AgentFace name={agent?.name ?? "No agent"} index={agentIndex(members, heartbeat.memberId)} size={42} />}
                primary={heartbeat.name}
                badge={heartbeat.status === "failed" || heartbeat.status === "completed" ? (
                  <Chip tone={heartbeat.status === "failed" ? "bad" : "neutral"}>{heartbeat.status === "failed" ? "Failed" : "Completed"}</Chip>
                ) : null}
                secondary={
                  <>
                    <span className="block" title={heartbeat.cronExpression}>
                      {agent?.name ?? "No agent"}, {cronWords(heartbeat.cronExpression).replace(/^E/, "e")}
                      {channelName ? `, in #${channelName}` : null}
                    </span>
                    {heartbeat.lastError ? <span className="block text-small text-bad-ink">Error: {withSettingsLinks(heartbeat.lastError)}</span> : null}
                  </>
                }
                actions={
                  <>
                    {runs.length > 0 ? <span className="text-sub text-mute">{runs.join(", ")}</span> : null}
                    <Button kind="soft" size="sm" onClick={() => setFormState({ mode: "edit", heartbeat })}>
                      Edit
                    </Button>
                    <MoreMenu name={heartbeat.name}>
                      <MenuItem
                        icon={<ArrowUpRight aria-hidden="true" />}
                        disabled={!heartbeat.channelId}
                        description={heartbeat.lastRunAt ? `Last run ${when(heartbeat.lastRunAt)}` : undefined}
                        onClick={() => router.push(`/workspace?channelId=${encodeURIComponent(heartbeat.channelId ?? "")}`)}
                      >
                        Open channel
                      </MenuItem>
                      <MenuItem icon={<Trash2 aria-hidden="true" />} danger onClick={() => setDeleteTarget(heartbeat)}>
                        Delete
                      </MenuItem>
                    </MoreMenu>
                    <Toggle label={heartbeat.name} checked={heartbeat.status === "active"} onChange={() => void toggleStatus(heartbeat)} />
                  </>
                }
              />
            );
          })}
        </Group>
      )}

      {formState ? (
        <HeartbeatFormModal
          onClose={() => setFormState(null)}
          mode={formState.mode}
          agents={agents}
          channels={availableChannels}
          initialValues={
            formState.mode === "edit"
              ? {
                  name: formState.heartbeat.name,
                  cronExpression: formState.heartbeat.cronExpression,
                  prompt: formState.heartbeat.prompt,
                  channelId: formState.heartbeat.channelId ?? "",
                  memberId: formState.heartbeat.memberId,
                }
              : { name: "", cronExpression: "", prompt: "", channelId: "", memberId: "" }
          }
          onSubmit={saveHeartbeat}
        />
      ) : null}

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        title="Delete heartbeat"
        message={`Delete "${deleteTarget?.name}"?`}
        confirmLabel="Delete"
        danger
        busy={deleting}
        onConfirm={() => void deleteHeartbeat()}
        onClose={() => setDeleteTarget(null)}
      />
    </>
  );
});
