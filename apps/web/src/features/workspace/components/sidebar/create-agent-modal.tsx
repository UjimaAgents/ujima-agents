"use client";

import { useState } from "react";
import { Check, Pencil } from "lucide-react";
import { AgentFace } from "@/components/ui/agent-face";
import { Button } from "@/components/ui/button";
import { FieldShell, TextArea, TextInput } from "@/components/ui/form-fields";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { SearchField } from "@/components/ui/parts";
import { ProviderModelFields } from "@/components/ui/provider-model-fields";
import { ChannelPicker, type ChannelPickerOption } from "@/features/team/channel-picker";
import type { CreateAgentHandler } from "@/features/team/agent-mutations";
import { loadPresetInstructions } from "@/features/team/role-instructions";
import { getSuggestedAgentName } from "../../../onboarding/agent-name-suggestions";
import { defaultModelForProvider, RolePresetTemplate } from "../../../onboarding/types";
import { useWorkspaceStore } from "../../workspace-store";
import type { SelectedConversation } from "../../types";
import { roleFromTemplate, customRole } from "../workspace-sidebar";

function defaultChannelIds(channels: ChannelPickerOption[], preferredId?: string) {
  if (preferredId && channels.some((c) => c.id === preferredId)) return [preferredId];
  const general = channels.find((c) => c.name === "general");
  if (general) return [general.id];
  return channels[0] ? [channels[0].id] : [];
}

interface CreateAgentModalProps {
  isOpen: boolean;
  onClose: () => void;
  rolePresets: RolePresetTemplate[];
  initialProvider: string;
  channels: ChannelPickerOption[];
  primaryChannelId?: string;
  orgId?: string;
  /** Decides the face. Defaults to the members of the workspace. */
  members?: readonly { id: string; kind: string }[];
  onCreateAgent: CreateAgentHandler;
  onSelect: (created: SelectedConversation) => void;
}

export function CreateAgentModal(props: CreateAgentModalProps) {
  // Closing unmounts the form, so it starts empty each time.
  if (!props.isOpen) return null;
  return <CreateAgentModalActive {...props} />;
}

function CreateAgentModalActive({
  onClose,
  rolePresets,
  initialProvider,
  channels,
  primaryChannelId,
  orgId,
  members,
  onCreateAgent,
  onSelect,
}: CreateAgentModalProps) {
  const [agentSearch, setAgentSearch] = useState("");
  const [selectedTemplate, setSelectedTemplate] = useState<RolePresetTemplate | null>(null);
  const [isCustomRole, setIsCustomRole] = useState(false);
  const [customRoleTitle, setCustomRoleTitle] = useState("");
  const [customRoleInstructions, setCustomRoleInstructions] = useState("");
  const [customAgentName, setCustomAgentName] = useState(getSuggestedAgentName);
  const [selectedLlm, setSelectedLlm] = useState(initialProvider);
  const [selectedModel, setSelectedModel] = useState(defaultModelForProvider(initialProvider));
  const [selectedChannelIds, setSelectedChannelIds] = useState<string[]>(() =>
    defaultChannelIds(channels, primaryChannelId),
  );
  const [isSavingAgent, setIsSavingAgent] = useState(false);
  const [agentError, setAgentError] = useState<string | null>(null);
  const workspaceMembers = useWorkspaceStore((state) => state.members);
  const agentCount = (members ?? workspaceMembers).filter((member) => member.kind === "agent").length;

  const query = agentSearch.trim().toLowerCase();
  const filteredRolePresets = rolePresets.filter((p) =>
    [p.title, p.description, p.name].some((text) => text.toLowerCase().includes(query)),
  );

  const create = async () => {
    setAgentError(null);
    setIsSavingAgent(true);
    try {
      const role = selectedTemplate
        ? roleFromTemplate(selectedTemplate, await loadPresetInstructions(selectedTemplate.name))
        : customRole(customRoleTitle, customRoleInstructions);
      const channelNames = selectedChannelIds
        .map((id) => channels.find((c) => c.id === id)?.name)
        .filter((name): name is string => Boolean(name));
      const created = await onCreateAgent({
        name: customAgentName,
        roleName: role.name,
        channelIds: selectedChannelIds,
        llm: selectedLlm,
        model: selectedModel,
        role: {
          ...role,
          channels: channelNames.length > 0 ? channelNames : ["general"],
        },
      });
      if (!created) throw new Error("Unable to create agent.");
      onClose();
      onSelect(created);
    } catch (err) {
      setAgentError(err instanceof Error ? err.message : "Unable to create agent.");
    } finally {
      setIsSavingAgent(false);
    }
  };

  const incomplete =
    !customAgentName.trim() ||
    selectedChannelIds.length === 0 ||
    (isCustomRole ? !customRoleTitle.trim() || !customRoleInstructions.trim() : !selectedTemplate);

  return (
    <Modal
      isOpen
      onClose={onClose}
      title="New agent"
      contentClassName="max-w-225"
      footer={
        <>
          <Button kind="soft" onClick={onClose}>
            Cancel
          </Button>
          <Button busy={isSavingAgent} disabled={incomplete} onClick={() => void create()}>
            Create agent
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap gap-6">
        <div className="flex min-w-0 flex-[1_1_280px] flex-col gap-4">
          <div className="flex items-center gap-4 rounded-bubble bg-fill p-5">
            <AgentFace name={customAgentName || "New agent"} index={agentCount} state="working" size={60} />
            <div className="min-w-0">
              <p className="truncate text-section">{customAgentName || "New agent"}</p>
              <p className="truncate text-sub text-mute">
                {(isCustomRole ? customRoleTitle : selectedTemplate?.title) || "No role yet"}
              </p>
            </div>
          </div>

          <FieldShell label="Name" htmlFor="newAgentName">
            <TextInput id="newAgentName" value={customAgentName} onChange={(event) => setCustomAgentName(event.target.value)} />
          </FieldShell>

          <div>
            <p className="mb-1.5 ml-1 font-bold">Role</p>
            <div className="rounded-group border border-line p-1.5">
              <SearchField
                value={agentSearch}
                onChange={setAgentSearch}
                placeholder={`Search ${rolePresets.length} roles`}
                className="!border-transparent !px-2.5"
              />
              <div role="group" aria-label="Roles" className="max-h-60 overflow-y-auto">
                {filteredRolePresets.map((template) => {
                  const selected = !isCustomRole && selectedTemplate?.key === template.key;
                  return (
                    <button
                      key={template.key}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => {
                        setSelectedTemplate(template);
                        setIsCustomRole(false);
                      }}
                      className={`flex w-full items-center gap-2 rounded-field px-3 py-2 text-left ${selected ? "bg-tint-strong" : "hover:bg-fill"}`}
                    >
                      <span className="min-w-0 flex-1">
                        <strong className={`block ${selected ? "text-accent-ink" : ""}`}>{template.title}</strong>
                        <span className="line-clamp-2 text-small text-mute">{template.description}</span>
                      </span>
                      {selected ? <Check className="size-4.5 shrink-0 text-accent-ink" aria-hidden="true" /> : null}
                    </button>
                  );
                })}
                {filteredRolePresets.length === 0 ? <p className="px-3 py-2 text-small text-mute">No role matches.</p> : null}
              </div>
            </div>
          </div>

          <Button
            kind="soft"
            aria-pressed={isCustomRole}
            className="aria-pressed:!bg-tint-strong aria-pressed:!text-accent-ink"
            onClick={() => {
              setIsCustomRole((current) => !current);
              setSelectedTemplate(null);
            }}
          >
            <Pencil aria-hidden="true" />
            Custom role
          </Button>

          {isCustomRole ? (
            <>
              <FieldShell label="Role title" htmlFor="newAgentRoleTitle">
                <TextInput
                  id="newAgentRoleTitle"
                  value={customRoleTitle}
                  onChange={(event) => setCustomRoleTitle(event.target.value)}
                  placeholder="Research Analyst"
                />
              </FieldShell>
              <FieldShell label="Instructions" htmlFor="newAgentInstructions">
                <TextArea
                  id="newAgentInstructions"
                  value={customRoleInstructions}
                  onChange={(event) => setCustomRoleInstructions(event.target.value)}
                  placeholder="Describe what this agent should do."
                  className="min-h-28"
                />
              </FieldShell>
            </>
          ) : null}
        </div>

        <div className="flex min-w-0 flex-[1_1_420px] flex-col gap-4">
          <ProviderModelFields
            provider={selectedLlm}
            model={selectedModel}
            onProviderChange={(provider) => {
              setSelectedLlm(provider);
              setSelectedModel(defaultModelForProvider(provider));
            }}
            onModelChange={setSelectedModel}
            orgId={orgId}
            providerId="agentProvider"
            modelId="agentModel"
          />
          <ChannelPicker channels={channels} selectedIds={selectedChannelIds} onChange={setSelectedChannelIds} />
        </div>
      </div>
      {agentError ? <Notice kind="bad" title={agentError} className="mt-4" /> : null}
    </Modal>
  );
}
