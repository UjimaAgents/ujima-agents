"use client";

import { useEffect, useState } from "react";
import { X } from "lucide-react";
import { AgentFace, agentIndex } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { FieldShell, TextArea, TextInput } from "@/components/ui/form-fields";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { ProviderModelFields } from "@/components/ui/provider-model-fields";
import { Select } from "@/components/ui/select";
import { ChannelPicker } from "@/features/team/channel-picker";
import type { UpdateAgentHandler } from "@/features/team/agent-mutations";
import { loadRoleInstructions } from "@/features/team/role-instructions";
import { roleTitle } from "@/features/team/role-title";
import type { BootstrapResponse } from "@ujima/api-schema";
import { listCustomRoleToolIds } from "@ujima/shared";
import type { RolePresetTemplate } from "../../../onboarding/types";
import { defaultModelForProvider } from "../../../onboarding/types";
import { useFaceState } from "../../hooks/use-face-state";
import { useWorkspaceStore } from "../../workspace-store";
import type { SelectedConversation } from "../../types";
import {
  AgentEditorDraft,
  buildAgentEditorDraft,
  joinCsvValues,
  listCsvValues,
  PERSONALITY_OPTIONS,
  type WorkspaceSidebarProps,
} from "../workspace-sidebar";

const TABS = ["About", "Model", "Skills and tools"] as const;

/** A list of names as chips. Enter or a comma adds the typed one. */
function TagField({
  id,
  label,
  hint,
  values,
  suggestions = [],
  onChange,
}: {
  id: string;
  label: string;
  hint: string;
  values: string[];
  suggestions?: string[];
  onChange: (values: string[]) => void;
}) {
  const [text, setText] = useState("");
  const add = (typed: string) => {
    const added = listCsvValues(typed).filter((value) => !values.includes(value));
    if (added.length > 0) onChange([...values, ...added]);
    setText("");
  };

  return (
    <FieldShell label={label} htmlFor={id} hint={hint}>
      <div className="flex flex-wrap items-center gap-2">
        {values.map((value) => (
          <button
            key={value}
            type="button"
            aria-label={`Remove ${value}`}
            onClick={() => onChange(values.filter((item) => item !== value))}
            className="inline-flex h-10 items-center gap-2 rounded-full bg-fill pr-3 pl-4 text-sub font-bold"
          >
            {value}
            <X className="size-3.5 text-mute" aria-hidden="true" />
          </button>
        ))}
        <TextInput
          id={id}
          value={text}
          list={`${id}-options`}
          placeholder="Name, then Enter"
          onChange={(event) => (event.target.value.includes(",") ? add(event.target.value) : setText(event.target.value))}
          onKeyDown={(event) => {
            if (event.key !== "Enter") return;
            event.preventDefault();
            add(text);
          }}
          onBlur={() => add(text)}
          className="!w-64 max-w-full"
        />
        <datalist id={`${id}-options`}>
          {suggestions.filter((value) => !values.includes(value)).map((value) => (
            <option key={value} value={value} />
          ))}
        </datalist>
      </div>
    </FieldShell>
  );
}

export function AgentEditorModal({
  agent,
  teamSettings,
  rolePresets,
  visibleChannels,
  orgId,
  members,
  onClose,
  onSelect,
  onUpdateAgent,
}: {
  agent: BootstrapResponse["members"][number] | null;
  teamSettings: WorkspaceSidebarProps["teamSettings"];
  rolePresets: RolePresetTemplate[];
  visibleChannels: BootstrapResponse["channels"];
  orgId?: string;
  /** Decides the face. Defaults to the members of the workspace. */
  members?: readonly { id: string; kind: string }[];
  onClose: () => void;
  onSelect: (conv: SelectedConversation) => void;
  onUpdateAgent: UpdateAgentHandler;
}) {
  const [initialDraft, setInitialDraft] = useState<AgentEditorDraft | null>(() =>
    agent ? buildAgentEditorDraft({ agent, teamSettings, rolePresets, channels: visibleChannels }) : null,
  );
  const [draft, setDraft] = useState<AgentEditorDraft | null>(initialDraft);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const [instructionsError, setInstructionsError] = useState<string | null>(null);
  const [loadAttempt, setLoadAttempt] = useState(0);
  const [tab, setTab] = useState<(typeof TABS)[number]>("About");
  const workspaceMembers = useWorkspaceStore((state) => state.members);
  const faceState = useFaceState();

  /** The role whose settings are in the form. */
  const [roleName, setRoleName] = useState(agent?.roleName);
  useEffect(() => {
    if (!roleName || !orgId) return;
    let ignore = false;
    loadRoleInstructions({
      organizationId: orgId,
      roleName,
      presetNames: rolePresets.map((preset) => preset.name),
    }).then(
      (instructions) => {
        if (ignore) return;
        setInstructionsError(null);
        setInitialDraft((current) => (current ? { ...current, instructions } : current));
        setDraft((current) => (current ? { ...current, instructions } : current));
      },
      (cause: unknown) => {
        if (ignore) return;
        setInstructionsError(
          cause instanceof Error ? cause.message : "Unable to load the role instructions.",
        );
      },
    );
    return () => {
      ignore = true;
    };
    // Load once per opening: a later refresh must not overwrite text being edited.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [roleName, orgId, loadAttempt]);

  const isDirty = Boolean(
    draft &&
      initialDraft &&
      JSON.stringify(draft) !== JSON.stringify(initialDraft),
  );

  useEffect(() => {
    if (!isDirty) return;
    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  }, [isDirty]);

  if (!agent || !draft) return null;

  const requestClose = () => {
    if (saving) return;
    if (isDirty) {
      setConfirmingDiscard(true);
      return;
    }
    onClose();
  };

  const patchDraft = (patch: Partial<AgentEditorDraft>) => {
    setDraft((current) => (current ? { ...current, ...patch } : current));
  };

  /** Take over the settings of a role that exists: saving the old ones under its name would change it for its other agents. */
  const joinRole = () => {
    const name = draft.roleName.trim();
    if (name === roleName || !teamSettings?.roles.some((role) => role.name === name)) return;
    const { title, description, instructions, workspaceScopes, tools, withheldTools, channels, skills } =
      buildAgentEditorDraft({ agent: { ...agent, roleName: name }, teamSettings, rolePresets, channels: visibleChannels });
    patchDraft({ title, description, instructions, workspaceScopes, tools, withheldTools, channels, skills });
    setRoleName(name);
  };

  const save = async () => {
    if (draft.instructions === null) return;
    setError(null);
    setSaving(true);
    try {
      const updated = await onUpdateAgent({
        previousAgentId: draft.memberId,
        previousRoleName: draft.originalRoleName,
        memberId: draft.memberId,
        name: draft.name.trim(),
        roleName: draft.roleName.trim(),
        personalityName: draft.personalityName.trim() || "direct",
        channelIds: draft.channels,
        llm: draft.llm.trim(),
        model: draft.model.trim(),
        role: {
          name: draft.roleName.trim(),
          title: draft.title.trim() || draft.roleName.trim(),
          description: draft.description.trim(),
          instructions: draft.instructions.trim(),
          kind: "agent",
          provider: draft.llm.trim(),
          model: draft.model.trim(),
          workspaceScopes: draft.workspaceScopes,
          tools: listCustomRoleToolIds(draft.tools),
          withheldTools: draft.withheldTools,
          channels: draft.channels
            .map((channelId) => visibleChannels.find((channel) => channel.id === channelId)?.name)
            .filter((channelName): channelName is string => Boolean(channelName)),
          skills: draft.skills,
        },
      });
      if (!updated) throw new Error("Unable to update agent.");
      onClose();
      onSelect({
        type: "agent",
        id: updated.id,
        name: updated.name,
      });
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to update agent.",
      );
    } finally {
      setSaving(false);
    }
  };

  const shownRole = roleTitle(draft.roleName, rolePresets);

  return (
    <Modal
      isOpen
      onClose={requestClose}
      title={`Edit ${agent.name}`}
      contentClassName="max-w-200"
      footer={
        <>
          <Button kind="soft" onClick={requestClose}>
            Cancel
          </Button>
          <Button busy={saving} disabled={draft.instructions === null} onClick={() => void save()}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap items-start gap-6">
        <div className="flex min-w-0 flex-[1_1_180px] flex-col gap-3.5 sm:max-w-50">
          <div className="flex flex-col items-center gap-2.5 rounded-bubble bg-fill p-5 text-center">
            <AgentFace name={draft.name} index={agentIndex(members ?? workspaceMembers, agent.id)} state={faceState(agent.id)} size={96} />
            <p className="max-w-full">
              <strong className="block text-section break-words">{draft.name}</strong>
              <span className="text-sub text-mute">{shownRole}</span>
            </p>
            <Button kind="card" size="xs" onClick={() => onSelect({ type: "agent", id: draft.memberId, name: draft.name })}>
              Open chat
            </Button>
          </div>
          <div role="group" aria-label="Parts" className="flex flex-wrap gap-0.5 sm:flex-col">
            {TABS.map((name) => (
              <button
                key={name}
                type="button"
                aria-pressed={tab === name}
                onClick={() => setTab(name)}
                className="h-10 rounded-[14px] px-4 text-left aria-pressed:bg-tint-strong aria-pressed:font-bold aria-pressed:text-accent-ink"
              >
                {name}
              </button>
            ))}
          </div>
        </div>

        <div className="flex min-w-0 flex-[999_1_380px] flex-col gap-4 sm:min-h-120">
          {error ? <Notice kind="bad" title={error} /> : null}
          {instructionsError ? (
            <Notice
              kind="bad"
              title={instructionsError}
              actions={
                <Button
                  kind="card"
                  size="sm"
                  onClick={() => {
                    setInstructionsError(null);
                    setLoadAttempt((attempt) => attempt + 1);
                  }}
                >
                  Try again
                </Button>
              }
            />
          ) : null}
          {tab === "About" ? (
            <>
              <div className="grid gap-4 sm:grid-cols-2">
                <FieldShell label="Name" htmlFor="agentName">
                  <TextInput id="agentName" value={draft.name} onChange={(event) => patchDraft({ name: event.target.value })} />
                </FieldShell>
                <FieldShell label="Personality" htmlFor="agentPersonality">
                  <Select
                    id="agentPersonality"
                    ariaLabel="Personality"
                    value={draft.personalityName}
                    onChange={(event) => patchDraft({ personalityName: event.target.value })}
                    options={[...PERSONALITY_OPTIONS]}
                    placeholder="Select personality"
                  />
                </FieldShell>
                <FieldShell label="Role" htmlFor="agentRoleName">
                  <TextInput
                    id="agentRoleName"
                    value={draft.roleName}
                    onChange={(event) => patchDraft({ roleName: event.target.value })}
                    onBlur={joinRole}
                  />
                </FieldShell>
                <FieldShell label="Title" htmlFor="agentRoleTitle">
                  <TextInput id="agentRoleTitle" value={draft.title} onChange={(event) => patchDraft({ title: event.target.value })} />
                </FieldShell>
              </div>
              <FieldShell label="Description" htmlFor="agentRoleDescription">
                <TextArea
                  id="agentRoleDescription"
                  rows={2}
                  value={draft.description}
                  onChange={(event) => patchDraft({ description: event.target.value })}
                />
              </FieldShell>
              <FieldShell label="Instructions" htmlFor="agentInstructions" hint={`${draft.name} reads these before each task`}>
                <TextArea
                  id="agentInstructions"
                  className="min-h-32"
                  value={draft.instructions ?? ""}
                  disabled={draft.instructions === null}
                  placeholder={draft.instructions === null && !instructionsError ? "Loading…" : undefined}
                  onChange={(event) => patchDraft({ instructions: event.target.value })}
                />
              </FieldShell>
              <ChannelPicker
                channels={visibleChannels.map((channel) => ({ id: channel.id, name: channel.name }))}
                selectedIds={draft.channels}
                onChange={(channelIds) => patchDraft({ channels: channelIds })}
              />
            </>
          ) : tab === "Model" ? (
            <ProviderModelFields
              provider={draft.llm}
              model={draft.model}
              onProviderChange={(provider) => patchDraft({ llm: provider, model: defaultModelForProvider(provider) })}
              onModelChange={(model) => patchDraft({ model })}
              providerId="agentEditProvider"
              modelId="agentEditModel"
              orgId={orgId}
            />
          ) : (
            <>
              <TagField
                id="agentSkills"
                label="Skills"
                hint={`Know-how that ${draft.name} can use when a task needs it`}
                values={draft.skills}
                onChange={(skills) => patchDraft({ skills })}
              />
              <TagField
                id="agentWithheldTools"
                label="Withheld tools"
                hint={`${draft.name} cannot see or use these tools`}
                values={draft.withheldTools}
                suggestions={Object.keys(teamSettings?.tools ?? {})}
                onChange={(withheldTools) => patchDraft({ withheldTools })}
              />
              <FieldShell
                label="Folders"
                htmlFor="agentWorkspaceScopes"
                hint={
                  draft.workspaceScopes.length > 0
                    ? `${draft.name} works only in these folders of the project. A dot is the whole project.`
                    : `No folder: ${draft.name} cannot use files or the shell. Enter a dot for the whole project.`
                }
              >
                {/* Uncontrolled: a value rebuilt from the list would drop each comma as it is typed. */}
                <TextInput
                  key={roleName}
                  id="agentWorkspaceScopes"
                  className="font-mono text-small"
                  defaultValue={joinCsvValues(draft.workspaceScopes)}
                  onChange={(event) => patchDraft({ workspaceScopes: listCsvValues(event.target.value) })}
                />
              </FieldShell>
            </>
          )}
        </div>
      </div>
      <ConfirmDialog
        isOpen={confirmingDiscard}
        onClose={() => setConfirmingDiscard(false)}
        title="Discard changes?"
        message="You have unsaved changes to this agent. Closing now will discard them."
        confirmLabel="Discard"
        danger
        onConfirm={onClose}
      />
    </Modal>
  );
}
