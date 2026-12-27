"use client";

import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Notice } from "@/components/ui/notice";
import { Button } from "@/components/ui/button";
import { MenuItem, MoreMenu } from "@/components/ui/menu";
import { Chip, Group, Loading, Row, Tile } from "@/components/ui/parts";
import { useCallback, useEffect, useRef, useState, useMemo, memo } from "react";
import { useRouter } from "next/navigation";
import { Copy, Folder, Plus, RefreshCw, Trash2 } from "lucide-react";
import { switchToWorkspace } from "@/features/workspace/switch-workspace";
import { SettingsTabActions } from "@/features/settings/shared/settings-layout";
import {
  WorkspaceCreateModal,
  type WorkspaceCreateSubmitInput,
} from "./workspaces/workspace-create-modal";
import { createWorkspaceApi } from "@/features/workspace/workspace-api";
import type { ProviderStatus } from "@ujima/api-schema";
import { clientFetchJson, clientFetchVoid } from "@/lib/client-api";

interface Workspace {
  id: string;
  root_path: string | null;
  label: string | null;
  created_at: number;
  updated_at: number;
  is_current?: boolean;
}

interface WorkspacesTabProps {
  currentWorkspaceRoot?: string;
  configuredProviders?: ProviderStatus[];
}

function normalizePath(value: string): string {
  return value.replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function isCurrentWorkspace(
  rootPath: string | null,
  currentWorkspaceRoot: string | undefined,
  isCurrentFlag?: boolean,
): boolean {
  if (isCurrentFlag) return true;
  if (!rootPath || !currentWorkspaceRoot?.trim()) return false;
  return normalizePath(rootPath) === normalizePath(currentWorkspaceRoot);
}

export const WorkspacesTab = memo(function WorkspacesTab({
  currentWorkspaceRoot,
  configuredProviders = [],
}: WorkspacesTabProps) {
  const router = useRouter();
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<Workspace | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [duplicateTarget, setDuplicateTarget] = useState<Workspace | null>(null);

  const fetchWorkspaces = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await clientFetchJson<{ workspaces?: Workspace[] }>(
        "/api/workspaces",
        {},
        "Unable to fetch workspaces",
      );
      setWorkspaces(data.workspaces ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load workspaces");
    } finally {
      setLoading(false);
    }
  }, []);

  const fetched = useRef(false);
  useEffect(() => {
    if (fetched.current) return;
    fetched.current = true;
    void fetchWorkspaces();
  }, [fetchWorkspaces]);

  const createWorkspace = useCallback(async (input: WorkspaceCreateSubmitInput) => {
    const created = await createWorkspaceApi(input);
    setWorkspaces((prev) => {
      if (prev.some((ws) => ws.id === created.id)) return prev;
      return [...prev, created];
    });
    setDuplicateTarget(null);
    await fetchWorkspaces();
  }, [fetchWorkspaces]);

  const handleSwitch = useCallback(async (workspaceId: string) => {
    setSwitchingId(workspaceId);
    setError(null);
    try {
      await switchToWorkspace(router, workspaceId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Unable to switch workspace");
      setSwitchingId(null);
    }
  }, [router]);

  const handleDelete = useCallback(async (workspaceId: string) => {
    setDeletingId(workspaceId);
    setError(null);
    try {
      await clientFetchVoid(`/api/workspaces/${encodeURIComponent(workspaceId)}`, {
        method: "DELETE",
      }, "Failed to delete workspace");
      setWorkspaces((prev) => prev.filter((ws) => ws.id !== workspaceId));
      setDeleteTarget(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete workspace");
    } finally {
      setDeletingId(null);
    }
  }, []);

  const sortedWorkspaces = useMemo(() => {
    return [...workspaces].sort((a, b) => {
      const aCurrent = isCurrentWorkspace(a.root_path, currentWorkspaceRoot, a.is_current);
      const bCurrent = isCurrentWorkspace(b.root_path, currentWorkspaceRoot, b.is_current);
      if (aCurrent === bCurrent) return 0;
      return aCurrent ? -1 : 1;
    });
  }, [workspaces, currentWorkspaceRoot]);

  if (loading) {
    return <Loading label="Loading workspaces…" />;
  }

  return (
    <>
      <SettingsTabActions>
        <Button onClick={() => setCreateOpen(true)}>
          <Plus />
          <span>
            New<span className="max-md:sr-only"> workspace</span>
          </span>
        </Button>
      </SettingsTabActions>

      {error ? (
        <Notice
          kind="bad"
          title={error}
          actions={
            <Button kind="soft" size="sm" onClick={() => void fetchWorkspaces()}>
              Retry
            </Button>
          }
        />
      ) : null}

      {sortedWorkspaces.length === 0 && !error ? (
        <EmptyState
          icon={Folder}
          title="No workspaces yet"
          action={
            <Button onClick={() => setCreateOpen(true)}>
              <Plus />
              New workspace
            </Button>
          }
        />
      ) : (
        <Group>
          {sortedWorkspaces.map((ws) => {
            const current = isCurrentWorkspace(ws.root_path, currentWorkspaceRoot, ws.is_current);
            const locked = Boolean(switchingId) || Boolean(deletingId);
            const label = ws.label || ws.id;

            return (
              <Row
                key={ws.id}
                leading={<Tile icon={Folder} />}
                primary={label}
                secondary={ws.root_path ? <span className="font-mono text-label break-all">{ws.root_path}</span> : null}
                badge={current ? <Chip tone="you">Active</Chip> : null}
                actions={
                  <>
                    {!current ? (
                      <Button
                        kind="soft"
                        size="sm"
                        busy={switchingId === ws.id}
                        disabled={locked}
                        onClick={() => void handleSwitch(ws.id)}
                      >
                        Open
                      </Button>
                    ) : null}
                    <Button kind="soft" size="sm" disabled={locked} onClick={() => setDuplicateTarget(ws)}>
                      <Copy />
                      Duplicate
                    </Button>
                    <MoreMenu name={label} disabled={locked}>
                      <MenuItem icon={<RefreshCw />} onClick={() => void fetchWorkspaces()}>
                        Refresh list
                      </MenuItem>
                      {!current ? (
                        <MenuItem danger icon={<Trash2 />} onClick={() => setDeleteTarget(ws)}>
                          Delete workspace
                        </MenuItem>
                      ) : null}
                    </MoreMenu>
                  </>
                }
              />
            );
          })}
        </Group>
      )}

      <WorkspaceCreateModal
        isOpen={createOpen || !!duplicateTarget}
        onClose={() => {
          setCreateOpen(false);
          setDuplicateTarget(null);
        }}
        configuredProviders={configuredProviders}
        sourceWorkspace={duplicateTarget}
        workspaces={sortedWorkspaces}
        onSubmit={createWorkspace}
      />

      <ConfirmDialog
        isOpen={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title={`Delete ${deleteTarget?.label ?? deleteTarget?.id}?`}
        message="Its messages, uploaded files and stored keys are deleted too. Your project folder stays. You cannot undo this."
        confirmLabel="Delete workspace"
        danger
        busy={Boolean(deletingId)}
        onConfirm={() => {
          if (!deleteTarget) return;
          void handleDelete(deleteTarget.id);
        }}
      />
    </>
  );
});
