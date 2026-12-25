"use client";

import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { TextInput } from "@/components/ui/form-fields";
import { MenuItem, MoreMenu } from "@/components/ui/menu";
import { Notice } from "@/components/ui/notice";
import { Group, Row, SearchField, Section, Tile } from "@/components/ui/parts";
import { useMemo, useState, useCallback, memo } from "react";
import { ChevronLeft, ChevronRight, Package, Search, Trash2 } from "lucide-react";
import type { BootstrapResponse } from "@ujima/api-schema";
import { settingsFetch, settingsFetchVoid } from "@/features/settings/shared/settings-api";
import { useWorkspaceSuggestions } from "../hooks/useWorkspaceSuggestions";

const SKILLS_PAGE_SIZE = 20;

function matchesSkillSearch(
  skill: BootstrapResponse["skills"][number],
  query: string,
): boolean {
  const normalized = query.trim().toLowerCase();
  if (!normalized) return true;
  const haystack = [
    skill.commandName,
    skill.description,
    skill.skillName,
    skill.pluginName,
    skill.pluginId,
  ]
    .join(" ")
    .toLowerCase();
  return haystack.includes(normalized);
}

export const PluginsTab = memo(function PluginsTab({ bootstrap, createdBy }: { bootstrap: BootstrapResponse; createdBy: string }) {
  const orgId = bootstrap.organization?.id ?? "";
  const [removedSkillIds, setRemovedSkillIds] = useState<string[]>([]);
  const installedSkills = useMemo(
    () => (bootstrap.skills ?? []).filter((skill) => !removedSkillIds.includes(skill.id)),
    [bootstrap.skills, removedSkillIds],
  );
  const [error, setError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [sourceUrl, setSourceUrl] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [page, setPage] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [pendingDelete, setPendingDelete] = useState<{ id: string; commandName: string } | null>(null);

  const [selectedSkillIds, setSelectedSkillIds] = useState<string[]>([]);
  const [pendingBulkDelete, setPendingBulkDelete] = useState(false);
  const [selecting, setSelecting] = useState(false);

  const filteredSkills = useMemo(
    () => installedSkills.filter((skill) => matchesSkillSearch(skill, searchQuery)),
    [installedSkills, searchQuery],
  );

  const pageCount = Math.max(1, Math.ceil(filteredSkills.length / SKILLS_PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);

  const visibleSkills = useMemo(
    () => filteredSkills.slice(safePage * SKILLS_PAGE_SIZE, safePage * SKILLS_PAGE_SIZE + SKILLS_PAGE_SIZE),
    [filteredSkills, safePage],
  );

  const rangeStart = filteredSkills.length === 0 ? 0 : safePage * SKILLS_PAGE_SIZE + 1;
  const rangeEnd = Math.min((safePage + 1) * SKILLS_PAGE_SIZE, filteredSkills.length);

  const selectedOnPage = visibleSkills.filter((skill) => selectedSkillIds.includes(skill.id)).length;
  const isAllPageSelected = visibleSkills.length > 0 && selectedOnPage === visibleSkills.length;
  const isAllMatchingSelected = filteredSkills.length > 0 && selectedSkillIds.length === filteredSkills.length;

  const setSelected = (ids: string[], selected: boolean) =>
    setSelectedSkillIds((current) => {
      const others = current.filter((id) => !ids.includes(id));
      return selected ? [...others, ...ids] : others;
    });

  const postInstall = useCallback(
    (url: string) =>
      settingsFetch(
        "/api/settings/plugins/install",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ organizationId: orgId, createdBy, sourceUrl: url.trim() }),
        },
        "Failed to add the skill.",
      ),
    [orgId, createdBy],
  );

  const install = async () => {
    if (!sourceUrl.trim()) return;
    if (!orgId) {
      setError("Organization not loaded. Refresh the page and try again.");
      return;
    }
    setError(null);
    setInstalling(true);
    try {
      await postInstall(sourceUrl);
      setSourceUrl("");
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add the skill.");
    } finally {
      setInstalling(false);
    }
  };

  const deleteSkill = useCallback(async (skillId: string) => {
    setError(null);
    setBusy(`delete:${skillId}`);
    try {
      await settingsFetchVoid(
        `/api/settings/skills/${encodeURIComponent(skillId)}?organizationId=${encodeURIComponent(orgId)}`,
        { method: "DELETE" },
        "Failed to delete skill.",
      );
      setRemovedSkillIds((current) => [...current, skillId]);
      setSelectedSkillIds((current) => current.filter((id) => id !== skillId));
      setPendingDelete(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete skill.");
    } finally {
      setBusy(null);
    }
  }, [orgId]);

  const deleteMultipleSkills = useCallback(async (ids: string[]) => {
    setError(null);
    setBusy("bulk-delete");
    try {
      for (const id of ids) {
        await settingsFetchVoid(
          `/api/settings/skills/${encodeURIComponent(id)}?organizationId=${encodeURIComponent(orgId)}`,
          { method: "DELETE" },
          "Failed to delete skill.",
        );
      }
      setRemovedSkillIds((current) => [...current, ...ids]);
      setSelectedSkillIds([]);
      setSelecting(false);
      setPendingBulkDelete(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to delete the selected skills.");
    } finally {
      setBusy(null);
    }
  }, [orgId]);

  const { workspaces: suggestionWorkspaces, fetching: fetchingSuggestions, refresh: refreshSuggestions } = useWorkspaceSuggestions(orgId);

  const installedPluginIds = useMemo(
    () => new Set(installedSkills.map((s) => s.pluginId)),
    [installedSkills],
  );
  const installedSkillKeys = useMemo(
    () => new Set(installedSkills.map((s) => `${s.pluginId}::${s.skillName}`)),
    [installedSkills],
  );

  const suggestedPluginWorkspaces = useMemo(
    () => suggestionWorkspaces
      .map((ws) => ({
        ...ws,
        pluginInstalls: ws.pluginInstalls.filter((p) => !installedPluginIds.has(p.pluginId)),
        skillInstalls: ws.skillInstalls.filter((s) => !installedSkillKeys.has(`${s.pluginId}::${s.skillName}`)),
      }))
      .filter((ws) => ws.pluginInstalls.length > 0 || ws.skillInstalls.length > 0),
    [suggestionWorkspaces, installedPluginIds, installedSkillKeys],
  );

  const [expandedPluginWorkspace, setExpandedPluginWorkspace] = useState<string | null>(null);
  const [suggestionInstalling, setSuggestionInstalling] = useState<string | null>(null);

  const installFromSuggestion = useCallback(async (sourceUrl: string) => {
    if (!orgId) return;
    setSuggestionInstalling(sourceUrl);
    setError(null);
    try {
      await postInstall(sourceUrl);
      await refreshSuggestions();
      window.location.reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to add the skill.");
    } finally {
      setSuggestionInstalling(null);
    }
  }, [orgId, postInstall, refreshSuggestions]);

  return (
    <>
      {error ? <Notice kind="bad" title={error} /> : null}

      <Section title="Add from a Git repository">
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void install();
          }}
        >
          <TextInput
            aria-label="Git repository"
            value={sourceUrl}
            onChange={(event) => setSourceUrl(event.target.value)}
            placeholder="owner/repo, marketplace URL or plugin folder URL"
            className="min-w-0 flex-1"
          />
          <Button type="submit" busy={installing} disabled={!sourceUrl.trim()}>
            Add
          </Button>
        </form>
      </Section>

      <Section
        title="Installed"
        actions={
          installedSkills.length > 0 ? (
            <Button
              kind="ghost"
              size="sm"
              aria-pressed={selecting}
              onClick={() => {
                setSelecting(!selecting);
                setSelectedSkillIds([]);
              }}
            >
              {selecting ? "Done" : "Select"}
            </Button>
          ) : null
        }
      >
        {installedSkills.length === 0 ? (
          <EmptyState icon={Package} title="No skills" description="Add a Git repository to get its skills." />
        ) : (
          <>
            <SearchField
              value={searchQuery}
              onChange={(value) => {
                setSearchQuery(value);
                setPage(0);
              }}
              placeholder="Find a skill"
            />

            {filteredSkills.length === 0 ? (
              <EmptyState icon={Search} title="No matching skills" description={`Nothing matched "${searchQuery.trim()}".`} />
            ) : (
              <>
                {selecting ? (
                  <div className="flex min-h-9.5 flex-wrap items-center gap-3 px-4">
                    <label className="flex items-center gap-2.5 font-semibold">
                      <input
                        type="checkbox"
                        checked={isAllPageSelected}
                        ref={(el) => {
                          if (el) el.indeterminate = selectedOnPage > 0 && !isAllPageSelected;
                        }}
                        onChange={() => setSelected(visibleSkills.map((skill) => skill.id), !isAllPageSelected)}
                        className="size-4.5 accent-accent"
                      />
                      {selectedSkillIds.length > 0 ? `${selectedSkillIds.length} selected` : "Select page"}
                    </label>
                    {isAllMatchingSelected ? (
                      <Button kind="ghost" size="sm" onClick={() => setSelectedSkillIds([])}>
                        Clear selection
                      </Button>
                    ) : isAllPageSelected && filteredSkills.length > visibleSkills.length ? (
                      <Button kind="ghost" size="sm" onClick={() => setSelectedSkillIds(filteredSkills.map((s) => s.id))}>
                        Select all {filteredSkills.length}
                      </Button>
                    ) : null}
                    {selectedSkillIds.length > 0 ? (
                      <Button kind="soft" size="sm" className="ml-auto" onClick={() => setPendingBulkDelete(true)}>
                        <Trash2 />
                        Delete selected
                      </Button>
                    ) : null}
                  </div>
                ) : null}

                <Group label="Installed skills">
                  {visibleSkills.map((skill) => (
                    <Row
                      key={skill.id}
                      leading={
                        <>
                          {selecting ? (
                            <input
                              type="checkbox"
                              aria-label={`Select /${skill.commandName}`}
                              checked={selectedSkillIds.includes(skill.id)}
                              onChange={(e) => setSelected([skill.id], e.target.checked)}
                              className="size-4.5 accent-accent"
                            />
                          ) : null}
                          <Tile icon={Package} />
                        </>
                      }
                      primary={`/${skill.commandName}`}
                      secondary={<span className="line-clamp-2">{skill.description}</span>}
                      actions={
                        <>
                          <span className="text-small text-mute">{skill.pluginName}</span>
                          <MoreMenu name={`/${skill.commandName}`}>
                            <MenuItem
                              danger
                              icon={<Trash2 />}
                              disabled={busy === `delete:${skill.id}`}
                              onClick={() => setPendingDelete({ id: skill.id, commandName: skill.commandName })}
                            >
                              Delete skill
                            </MenuItem>
                          </MoreMenu>
                        </>
                      }
                    />
                  ))}
                </Group>
                {filteredSkills.length > SKILLS_PAGE_SIZE ? (
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <p className="text-small text-mute">
                      {rangeStart} to {rangeEnd} of {filteredSkills.length}
                    </p>
                    <div className="flex items-center gap-2">
                      <Button kind="soft" size="sm" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>
                        <ChevronLeft />
                        Previous
                      </Button>
                      <span className="text-small text-mute">
                        Page {safePage + 1} of {pageCount}
                      </span>
                      <Button kind="soft" size="sm" disabled={safePage >= pageCount - 1} onClick={() => setPage(safePage + 1)}>
                        Next
                        <ChevronRight />
                      </Button>
                    </div>
                  </div>
                ) : null}
              </>
            )}
          </>
        )}
      </Section>

      {!fetchingSuggestions && suggestedPluginWorkspaces.length > 0 ? (
        <Section title="Suggested from other workspaces">
          {suggestedPluginWorkspaces.map((ws) => {
            const orphans = ws.skillInstalls.filter((s) => !ws.pluginInstalls.some((p) => p.pluginId === s.pluginId));
            return (
              <div key={ws.id} className="flex flex-col items-start gap-2">
                {ws.pluginInstalls.length > 0 ? (
                  <Group label={`Plugins in ${ws.name}`} className="self-stretch">
                    {ws.pluginInstalls.map((plugin) => {
                      const key = `${ws.id}::${plugin.id}`;
                      const isExpanded = expandedPluginWorkspace === key;
                      const wsSkills = ws.skillInstalls.filter((s) => s.pluginId === plugin.pluginId);
                      return (
                        <Row
                          key={plugin.id}
                          leading={<Tile icon={Package} />}
                          primary={plugin.pluginName}
                          secondary={
                            <>
                              In {ws.name}. {plugin.sourceUrl}
                              {isExpanded
                                ? wsSkills.map((skill) => (
                                    <p key={skill.id}>
                                      <strong>/{skill.commandName}</strong> {skill.description}
                                      {skill.userInvocable ? " (you can run it)" : ""}
                                    </p>
                                  ))
                                : null}
                            </>
                          }
                          actions={
                            <>
                              {wsSkills.length > 0 ? (
                                <Button
                                  kind="ghost"
                                  size="sm"
                                  aria-expanded={isExpanded}
                                  onClick={() => setExpandedPluginWorkspace(isExpanded ? null : key)}
                                >
                                  {wsSkills.length === 1 ? "1 skill" : `${wsSkills.length} skills`}
                                </Button>
                              ) : null}
                              <Button
                                kind="soft"
                                size="sm"
                                busy={suggestionInstalling === plugin.sourceUrl}
                                onClick={() => void installFromSuggestion(plugin.sourceUrl)}
                              >
                                Add
                              </Button>
                            </>
                          }
                        />
                      );
                    })}
                  </Group>
                ) : null}
                {orphans.length > 0 ? (
                  <p className="text-small text-mute">
                    {orphans.length === 1 ? "1 more skill has" : `${orphans.length} more skills have`} no plugin to add it from.
                  </p>
                ) : null}
                {ws.pluginInstalls.length > 1 ? (
                  <Button
                    kind="ghost"
                    size="sm"
                    disabled={suggestionInstalling !== null}
                    onClick={async () => {
                      for (const p of ws.pluginInstalls) {
                        await installFromSuggestion(p.sourceUrl);
                      }
                    }}
                  >
                    Add all from {ws.name}
                  </Button>
                ) : null}
              </div>
            );
          })}
        </Section>
      ) : null}

      <ConfirmDialog
        isOpen={pendingDelete !== null}
        onClose={() => setPendingDelete(null)}
        title="Delete skill"
        message={pendingDelete ? `Delete /${pendingDelete.commandName} from this organization.` : ""}
        confirmLabel="Delete"
        danger
        busy={pendingDelete ? busy === `delete:${pendingDelete.id}` : false}
        onConfirm={() => {
          if (pendingDelete) void deleteSkill(pendingDelete.id);
        }}
      />

      <ConfirmDialog
        isOpen={pendingBulkDelete}
        onClose={() => setPendingBulkDelete(false)}
        title="Delete skills"
        message={`Delete ${selectedSkillIds.length === 1 ? "1 skill" : `${selectedSkillIds.length} skills`} from this organization.`}
        confirmLabel="Delete"
        danger
        busy={busy === "bulk-delete"}
        onConfirm={() => void deleteMultipleSkills(selectedSkillIds)}
      />
    </>
  );
});
