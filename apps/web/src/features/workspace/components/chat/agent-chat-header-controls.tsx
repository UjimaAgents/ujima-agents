"use client";

import { useState } from "react";
import { ChevronDown, Cpu, Shield } from "lucide-react";
import type { BootstrapResponse } from "@ujima/api-schema";
import type { Member } from "@ujima/shared";
import {
  type MemberShellApprovalMode,
  type ShellApprovalMode,
  configuredProviderModelValue,
  parseConfiguredProviderModelValue,
  resolveMemberModelSelection,
} from "@ujima/shared/browser";
import { TextInput } from "@/components/ui/form-fields";
import { ModelList, moveBetweenRows, useProviderModels } from "@/components/ui/provider-model-fields";
import { normalizeProviderKey, providerLabelFromToken } from "@/features/providers/catalog";
import { modelChoice, modelsForProvider } from "@/features/providers/model-choices";
import { clientFetchJson } from "@/lib/client-api";
import { ApprovalModeOptionRow, MEMBER_APPROVAL_OPTIONS } from "./approval-mode-options";

/** API key providers whose agents move to the subscription login when only that one is set up. */
const SUBSCRIPTION_OF: Record<string, string> = { openai: "openai-codex", anthropic: "anthropic-claude-code" };
const APPROVAL_OPTIONS = MEMBER_APPROVAL_OPTIONS;

export function AgentChatHeaderControls({
  orgId,
  member,
  providers,
  goalMode,
  onMemberUpdated,
}: {
  orgId: string;
  member: Member;
  providers: BootstrapResponse["providers"];
  orgShellApprovalMode: ShellApprovalMode;
  goalMode: boolean;
  onMemberUpdated: (member: Member) => void;
}) {
  const [saving, setSaving] = useState(false);
  const [modelOpen, setModelOpen] = useState(false);
  const [approvalOpen, setApprovalOpen] = useState(false);

  const [modelQuery, setModelQuery] = useState("");

  const isReady = (name: string) => providers.some((provider) => provider.name === name && provider.hasKey);
  const memberModel = resolveMemberModelSelection(member);
  const parsedModel = parseConfiguredProviderModelValue(memberModel);
  const memberProvider = parsedModel?.provider ?? member.llm ?? "";
  const subscription = SUBSCRIPTION_OF[memberProvider];
  const selectedProvider = subscription && !isReady(memberProvider) && isReady(subscription) ? subscription : memberProvider;
  const selectedModel = parsedModel ? configuredProviderModelValue(selectedProvider, parsedModel.model) : memberModel;
  const selectedLabel = parsedModel
    ? `${providerLabelFromToken(selectedProvider)} · ${parsedModel.model}`
    : memberModel || "Select model";

  const providerNames = [
    ...new Set([selectedProvider, ...providers.filter((provider) => provider.hasKey).map(({ name }) => name)]),
  ].filter(Boolean);
  const liveModels = useProviderModels(modelOpen ? orgId : undefined, providerNames);
  const modelChoices = providerNames.flatMap((provider) => {
    const live = liveModels[normalizeProviderKey(provider)];
    return modelsForProvider(provider, typeof live === "string" ? undefined : live).map((model) => ({
      ...modelChoice(model),
      value: configuredProviderModelValue(provider, model.id),
      label: `${providerLabelFromToken(provider)} · ${model.id}`,
    }));
  });

  const patchPreferences = async (body: {
    shellApprovalMode?: MemberShellApprovalMode;
    llm?: string;
    model?: string;
  }) => {
    setSaving(true);
    try {
      const updated = await clientFetchJson<Member>(
        `/api/orgs/${encodeURIComponent(orgId)}/members/${encodeURIComponent(member.id)}/preferences`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        },
        "Unable to update agent preferences.",
      );
      onMemberUpdated(updated);
    } catch (err) {
      console.error(err);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-1.5 text-left">
      {providerNames.length > 0 ? (
        <div className="flex flex-col">
          <button
            type="button"
            disabled={saving}
            onClick={() => setModelOpen((open) => !open)}
            className="grid w-full grid-cols-[1rem_minmax(4.5rem,1fr)_minmax(0,12rem)_0.875rem] items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm font-medium text-zinc-900 transition hover:bg-zinc-100 disabled:opacity-60 dark:text-zinc-100 dark:hover:bg-zinc-800"
            aria-expanded={modelOpen}
          >
            <Cpu className="h-4 w-4 text-zinc-500 dark:text-zinc-300" />
            <span className="min-w-0 truncate">Model</span>
            <span className="min-w-0 truncate text-right text-xs text-zinc-400">
              {selectedLabel}
            </span>
            <ChevronDown className={`h-3.5 w-3.5 text-zinc-400 transition-transform ${modelOpen ? "rotate-180" : ""}`} />
          </button>
          {modelOpen ? (
            <div className="mt-1 animate-in fade-in slide-in-from-top-1 duration-150" onKeyDown={moveBetweenRows}>
              <TextInput
                autoFocus
                value={modelQuery}
                onChange={(event) => setModelQuery(event.target.value)}
                placeholder="Search models"
                aria-label="Search models"
              />
              <ModelList
                choices={modelChoices}
                query={modelQuery}
                selected={selectedModel}
                disabled={saving}
                onSelect={(value) => {
                  const choice = parseConfiguredProviderModelValue(value);
                  if (choice) void patchPreferences({ llm: choice.provider, model: choice.model });
                }}
              />
            </div>
          ) : null}
        </div>
      ) : null}

      <div className="flex flex-col">
        {goalMode ? (
          <div className="grid grid-cols-[1rem_minmax(4.5rem,1fr)_minmax(0,12rem)] items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-zinc-900 dark:text-zinc-100">
            <Shield className="h-4 w-4 text-zinc-500 dark:text-zinc-300" />
            <span className="min-w-0 truncate">Approvals</span>
            <span className="min-w-0 truncate text-right text-xs text-amber-300">
              {APPROVAL_OPTIONS.find((option) => option.value === (member.shellApprovalMode ?? "inherit"))?.label}
            </span>
          </div>
        ) : (
          <>
            <button
              type="button"
              disabled={saving}
              onClick={() => setApprovalOpen((open) => !open)}
              className="grid w-full grid-cols-[1rem_minmax(7rem,1fr)_minmax(0,10rem)_0.875rem] items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm font-medium text-zinc-900 transition hover:bg-zinc-100 disabled:opacity-60 dark:text-zinc-100 dark:hover:bg-zinc-800"
              aria-expanded={approvalOpen}
            >
              <Shield className="h-4 w-4 text-zinc-500 dark:text-zinc-300" />
              <span className="min-w-0 truncate">Approvals</span>
              <span className="min-w-0 truncate text-right text-xs text-zinc-400">
                {APPROVAL_OPTIONS.find((option) => option.value === (member.shellApprovalMode ?? "inherit"))?.label}
              </span>
              <ChevronDown className={`h-3.5 w-3.5 text-zinc-400 transition-transform ${approvalOpen ? "rotate-180" : ""}`} />
            </button>
            {approvalOpen ? (
              <div className="mt-0.5 flex flex-col animate-in fade-in slide-in-from-top-1 duration-150">
                {APPROVAL_OPTIONS.map((option) => (
                  <ApprovalModeOptionRow
                    key={option.value}
                    option={option}
                    selected={option.value === (member.shellApprovalMode ?? "inherit")}
                    disabled={saving}
                    onSelect={() => void patchPreferences({ shellApprovalMode: option.value })}
                  />
                ))}
              </div>
            ) : null}
          </>
        )}
      </div>
    </div>
  );
}
