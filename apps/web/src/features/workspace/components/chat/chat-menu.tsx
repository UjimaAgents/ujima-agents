"use client";

import { useState, type ReactNode } from "react";
import {
  Activity,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Copy,
  Cpu,
  Hand,
  ListTree,
  MoreHorizontal,
  Pencil,
  Shield,
  ShieldCheck,
  Terminal,
  Trash2,
  Type,
} from "lucide-react";
import type { BootstrapResponse } from "@ujima/api-schema";
import {
  clampReasoningEffortForProvider,
  configuredProviderModelValue,
  getReasoningEffortsForProvider,
  parseConfiguredProviderModelValue,
  resolveMemberModelSelection,
  type Member,
  type MemberShellApprovalMode,
  type ReasoningEffort,
  type ShellApprovalMode,
} from "@ujima/shared/browser";
import { IconButton } from "@/components/ui/button";
import { TextInput } from "@/components/ui/form-fields";
import { Menu, MenuItem, MenuLine } from "@/components/ui/menu";
import { Segmented } from "@/components/ui/parts";
import { ModelList, moveBetweenRows, useProviderModels } from "@/components/ui/provider-model-fields";
import { normalizeProviderKey, providerLabelFromToken } from "@/features/providers/catalog";
import { modelChoice, modelsForProvider } from "@/features/providers/model-choices";
import { clientFetchJson } from "@/lib/client-api";
import { CHAT_FONT_SIZE_OPTIONS, type ChatFontSize } from "../../workspace-store";

/** API key providers whose agents move to the subscription login when only that one is set up. */
const SUBSCRIPTION_OF: Record<string, string> = { openai: "openai-codex", anthropic: "anthropic-claude-code" };

const APPROVAL_OPTIONS = [
  { value: "inherit", label: "Use org default", description: "Follow the organization approval policy", Icon: Shield },
  { value: "always_review", label: "Ask for approval", description: "Always ask to edit external files and use the internet", Icon: Hand },
  { value: "auto_review", label: "Approve for me", description: "Only ask for actions detected as potentially unsafe", Icon: ShieldCheck },
  { value: "allow_all", label: "Full access", description: "Unrestricted access to the internet and any file on your computer", Icon: CircleAlert },
] as const;

const REASONING_LABELS: Record<ReasoningEffort, string> = {
  none: "None",
  low: "Low",
  medium: "Medium",
  high: "High",
  extra_high: "Extra high",
};

export interface AgentMenuSettings {
  orgId: string;
  member: Member;
  providers: BootstrapResponse["providers"];
  onMemberUpdated: (member: Member) => void;
  goalMode: boolean;
  reasoningProvider?: string;
  reasoningModel?: string;
  reasoningEffort?: ReasoningEffort;
  onReasoningEffortChange: (effort: ReasoningEffort) => void;
}

interface ChatMenuProps {
  /** Only in an agent chat. */
  agent?: AgentMenuSettings;
  /** Only in a channel: the approval mode of the organization. */
  approval?: { value: ShellApprovalMode; onChange: (value: ShellApprovalMode) => Promise<void> | void };
  chatFontSize: ChatFontSize;
  onChatFontSizeChange: (size: ChatFontSize) => void;
  /** Items that the header has no room for on a phone. */
  phoneItems?: ReactNode;
  edit?: { label: string; href?: string; onClick?: () => void };
  onActivity: () => void;
  onRunDetails: () => void;
  onTerminals: () => void;
  onSummarize?: () => void;
  onClear?: () => void;
}

export function ChatMenu(props: ChatMenuProps) {
  return (
    <Menu
      label="Chat options"
      panelClassName="w-78 max-w-[calc(100vw-1.5rem)]"
      trigger={(trigger) => (
        <IconButton label="Chat options" {...trigger}>
          <MoreHorizontal />
        </IconButton>
      )}
    >
      <ChatMenuItems {...props} />
    </Menu>
  );
}

/** Mounted only while the menu is open, so it always starts at the first page. */
function ChatMenuItems({
  agent,
  approval,
  chatFontSize,
  onChatFontSizeChange,
  phoneItems,
  edit,
  onActivity,
  onRunDetails,
  onTerminals,
  onSummarize,
  onClear,
}: ChatMenuProps) {
  const [page, setPage] = useState<"main" | "model" | "approval" | "size">("main");
  const [saving, setSaving] = useState(false);
  const [query, setQuery] = useState("");

  const providers = agent?.providers ?? [];
  const isReady = (name: string) => providers.some((provider) => provider.name === name && provider.hasKey);
  const memberModel = agent ? resolveMemberModelSelection(agent.member) : "";
  const parsedModel = parseConfiguredProviderModelValue(memberModel);
  const memberProvider = parsedModel?.provider ?? agent?.member.llm ?? "";
  const subscription = SUBSCRIPTION_OF[memberProvider];
  const provider = subscription && !isReady(memberProvider) && isReady(subscription) ? subscription : memberProvider;
  const selectedModel = parsedModel ? configuredProviderModelValue(provider, parsedModel.model) : memberModel;
  const modelLabel = parsedModel ? `${providerLabelFromToken(provider)} · ${parsedModel.model}` : memberModel || "Select model";
  const providerNames = [...new Set([provider, ...providers.filter((item) => item.hasKey).map(({ name }) => name)])].filter(Boolean);
  const liveModels = useProviderModels(page === "model" ? agent?.orgId : undefined, providerNames);

  const save = async (change: () => Promise<unknown> | unknown) => {
    setSaving(true);
    try {
      await change();
    } catch (error) {
      console.error(error);
    } finally {
      setSaving(false);
    }
  };
  const patchPreferences = (body: { shellApprovalMode?: MemberShellApprovalMode; llm?: string; model?: string }) =>
    save(async () => {
      if (!agent) return;
      const updated = await clientFetchJson<Member>(
        `/api/orgs/${encodeURIComponent(agent.orgId)}/members/${encodeURIComponent(agent.member.id)}/preferences`,
        { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) },
        "Unable to update agent preferences.",
      );
      agent.onMemberUpdated(updated);
    });

  const approvalValue = agent ? agent.member.shellApprovalMode ?? "inherit" : approval?.value;
  const approvalOptions = APPROVAL_OPTIONS.filter((option) => agent || option.value !== "inherit");
  const approvalLabel = APPROVAL_OPTIONS.find((option) => option.value === approvalValue)?.label;
  const sizeLabel = CHAT_FONT_SIZE_OPTIONS.find((option) => option.value === chatFontSize)?.label;

  if (page !== "main") {
    return (
      <>
        <MenuItem keepOpen icon={<ChevronLeft />} onClick={() => setPage("main")}>
          {page === "model" ? "Model" : page === "approval" ? "Command approval" : "Text size"}
        </MenuItem>
        <MenuLine />
        {page === "size" ? (
          CHAT_FONT_SIZE_OPTIONS.map((option) => (
            <MenuItem key={option.value} keepOpen selected={option.value === chatFontSize} onClick={() => onChatFontSizeChange(option.value)}>
              {option.label}
            </MenuItem>
          ))
        ) : page === "approval" ? (
          approvalOptions.map(({ value, label, description, Icon }) => (
            <MenuItem
              key={value}
              keepOpen
              icon={<Icon />}
              description={description}
              selected={value === approvalValue}
              disabled={saving}
              onClick={() =>
                void (agent
                  ? patchPreferences({ shellApprovalMode: value })
                  : save(() => approval?.onChange(value as ShellApprovalMode)))
              }
            >
              {label}
            </MenuItem>
          ))
        ) : (
          <div className="flex flex-col gap-1.5" onKeyDown={moveBetweenRows}>
            <TextInput
              autoFocus
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search models"
              aria-label="Search models"
            />
            <ModelList
              choices={providerNames.flatMap((name) => {
                const live = liveModels[normalizeProviderKey(name)]?.models;
                return modelsForProvider(name, typeof live === "string" ? undefined : live).map((model) => ({
                  ...modelChoice(model),
                  value: configuredProviderModelValue(name, model.id),
                  label: `${providerLabelFromToken(name)} · ${model.id}`,
                }));
              })}
              query={query}
              selected={selectedModel}
              disabled={saving}
              onSelect={(value) => {
                const choice = parseConfiguredProviderModelValue(value);
                if (choice) void patchPreferences({ llm: choice.provider, model: choice.model });
              }}
            />
          </div>
        )}
      </>
    );
  }

  const efforts = agent ? getReasoningEffortsForProvider(agent.reasoningProvider ?? "", agent.reasoningModel) : [];
  const activityItem = (
    <MenuItem icon={<Activity />} description={agent ? undefined : "Everything that happened here"} onClick={onActivity}>
      Activity
    </MenuItem>
  );
  const editItem = edit ? (
    <MenuItem icon={<Pencil />} href={edit.href} onClick={edit.onClick}>
      {edit.label}
    </MenuItem>
  ) : null;

  return (
    <>
      {phoneItems ? <div className="md:hidden">{phoneItems}<MenuLine /></div> : null}
      {agent && efforts.length > 1 ? (
        <>
          <p className="px-3 pt-1.5 pb-1 font-semibold">Reasoning</p>
          <Segmented
            label="Reasoning effort"
            className="w-full"
            options={efforts.map((value) => ({ value, label: REASONING_LABELS[value] }))}
            value={clampReasoningEffortForProvider(
              agent.reasoningProvider ?? "",
              agent.reasoningEffort ?? (efforts.includes("medium") ? "medium" : efforts[0]),
              agent.reasoningModel,
            )}
            onChange={agent.onReasoningEffortChange}
          />
          <MenuLine />
        </>
      ) : null}
      {agent ? null : activityItem}
      {agent && providerNames.length > 0 ? (
        <MenuItem keepOpen icon={<Cpu />} description={modelLabel} right={<ChevronRight />} onClick={() => setPage("model")}>
          Model
        </MenuItem>
      ) : null}
      {agent || approval ? (
        <MenuItem
          keepOpen
          icon={<Shield />}
          description={approvalLabel}
          right={<ChevronRight />}
          disabled={agent?.goalMode}
          onClick={() => setPage("approval")}
        >
          Command approval
        </MenuItem>
      ) : null}
      <MenuItem keepOpen icon={<Type />} description={sizeLabel} right={<ChevronRight />} onClick={() => setPage("size")}>
        Text size
      </MenuItem>
      <MenuLine />
      {editItem}
      {agent ? activityItem : null}
      <MenuItem icon={<ListTree />} onClick={onRunDetails}>
        Run details
      </MenuItem>
      <MenuItem icon={<Terminal />} onClick={onTerminals}>
        Terminals
      </MenuItem>
      {onSummarize ? (
        <MenuItem icon={<Copy />} description={agent ? undefined : "Agents keep a summary and the last messages"} onClick={onSummarize}>
          Summarize
        </MenuItem>
      ) : null}
      {onClear ? (
        <MenuItem icon={<Trash2 />} description={agent ? undefined : "Keeps one summary. You cannot undo this."} onClick={onClear}>
          Clear chat
        </MenuItem>
      ) : null}
    </>
  );
}
