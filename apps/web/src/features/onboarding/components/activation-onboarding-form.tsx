"use client";

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { AlertCircle, ArrowLeft, ArrowRight, Bot, Check, CheckCircle2, Eye, EyeOff, FolderKanban, Info, Loader2, Search, Server, ShieldCheck } from "lucide-react";
import { FieldShell, TextInput } from "@/components/ui/form-fields";
import { Select } from "@/components/ui/select";
import { ProviderCredentialField } from "@/features/providers/provider-credential-field";
import {
  PROVIDER_OPTIONS,
  providerConnectionLabel,
  providerLabelFromToken,
  resolveInternalProviderToken,
  resolveUiProviderToken,
  resolveAuthMode,
} from "@/features/providers/catalog";
import {
  defaultModelForProvider,
  getModelOptionsForProvider,
  type OnboardingDraft,
  type OnboardingStep,
  type OnboardingStepId,
  type RolePresetTemplate,
} from "../types";
import {
  DEFAULT_OLLAMA_BASE_URL,
  agentStepError,
  organizationStepError,
  ownerStepError,
  providerNeedsApiKey,
  providerSignature,
  providerUsesServerUrl,
  type ProviderTestState,
} from "../step-logic";
import { getSuggestedAgentName } from "../agent-name-suggestions";
import { clientFetchJson } from "@/lib/client-api";

interface Props {
  step: OnboardingStep;
  draft: OnboardingDraft;
  roleTemplates: RolePresetTemplate[];
  onChange: (draft: OnboardingDraft) => void;
  onBack: () => void;
  onNext: () => void;
  onSubmit: () => void;
  onEditStep: (stepId: OnboardingStepId) => void;
  canGoBack: boolean;
  isSubmitting: boolean;
  submitError: OnboardingSubmitError | null;
  /** Secrets the user had entered before a reload (never persisted), so we can explain the empty field. */
  droppedSecrets: { password: boolean; apiKey: boolean };
  /** Every step before review is complete. */
  canCreate: boolean;
  providerTest: ProviderTestState;
  onTestProvider: () => void;
  onSubscriptionStatus: (signature: string, connected: boolean) => void;
}

export interface OnboardingSubmitError {
  message: string;
  /** Show a "Go to sign in" link (e.g. this Ujima already has an organization). */
  showSignIn: boolean;
}

const panel = "rounded-xl border border-zinc-200 bg-white p-5 dark:border-zinc-800 dark:bg-zinc-950";

export function ActivationOnboardingForm(props: Props) {
  const { step, draft, roleTemplates, onChange, providerTest, onSubscriptionStatus } = props;
  const [attempted, setAttempted] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const [roleSearch, setRoleSearch] = useState("");
  const [roleIndustry, setRoleIndustry] = useState("all");

  const error = useMemo(() => {
    if (step.id === "owner") return ownerStepError(draft);
    if (step.id === "organization") return organizationStepError(draft);
    if (step.id === "agent") return agentStepError(draft);
    if (step.id === "review" && !props.canCreate) return "Finish the earlier steps before creating your organization.";
    return null;
  }, [draft, step.id, props.canCreate]);

  const update = <K extends keyof OnboardingDraft>(key: K, value: OnboardingDraft[K]) =>
    onChange({ ...draft, [key]: value });

  const pickFolder = async () => {
    setPicking(true);
    setPickError(null);
    try {
      const body = await clientFetchJson<{ path?: string }>(
        "/api/onboarding/pick-workspace-root",
        { method: "POST" },
        "Unable to open folder picker.",
      );
      if (body?.path) update("workspaceRoot", body.path);
    } catch (cause) {
      setPickError(cause instanceof Error ? cause.message : "Unable to open folder picker.");
    } finally {
      setPicking(false);
    }
  };

  const continueFlow = () => {
    setAttempted(true);
    if (error) return;
    if (step.id === "review") props.onSubmit();
    else props.onNext();
  };

  const provider = draft.providers[0];
  const role = draft.roles[0];
  const providerName = provider?.name ?? "";
  const signature = providerSignature(provider);
  const isSubscription = providerName === "openai-codex" || providerName === "anthropic-claude-code";
  const providerTested = providerTest.status === "success";
  const providerLabel = providerLabelFromToken(resolveUiProviderToken(providerName));
  // On the provider step, "Test connection" is the next action until it passes.
  const continueBlocked = step.id === "provider" && !providerTested;
  const handleCodexStatus = useCallback(
    (connected: boolean) => {
      if (providerName === "openai-codex") onSubscriptionStatus(signature, connected);
    },
    [providerName, signature, onSubscriptionStatus],
  );
  const handleClaudeCodeStatus = useCallback(
    (connected: boolean) => {
      if (providerName === "anthropic-claude-code") onSubscriptionStatus(signature, connected);
    },
    [providerName, signature, onSubscriptionStatus],
  );
  const testedModels = providerTest.status === "success" ? providerTest.models : undefined;
  const modelOptions = testedModels?.length
    ? testedModels.map((model) => ({ value: model, label: model }))
    : getModelOptionsForProvider(role?.llm ?? providerName).map((option) => ({ value: option.value, label: option.label }));
  if (role?.model && !modelOptions.some((option) => option.value === role.model)) {
    modelOptions.unshift({ value: role.model, label: role.model });
  }
  const showPasswordNote = props.droppedSecrets.password && !draft.ownerPassword;
  const showApiKeyNote = props.droppedSecrets.apiKey && providerNeedsApiKey(providerName) && !provider?.apiKey;
  const defaultTemplate = {
    name: "senior-engineer",
    title: role?.title || "Software Engineer",
    description: role?.instructions || "Build, debug, and improve software.",
    instructions: role?.instructions || "Build, debug, and improve software.",
    channels: ["general"],
    industry: "general",
    key: "senior-engineer",
  };
  const templates = roleTemplates.some((template) => template.name === role?.name)
    ? roleTemplates
    : [defaultTemplate, ...roleTemplates];
  const industries = Array.from(new Set(templates.map((template) => template.industry))).sort();
  const visibleTemplates = templates.filter((template) => {
    if (roleIndustry !== "all" && template.industry !== roleIndustry) return false;
    const query = roleSearch.trim().toLowerCase();
    if (!query) return true;
    return `${template.title} ${template.name} ${template.description} ${template.industry}`
      .toLowerCase()
      .includes(query);
  });

  return (
    <section className="px-4 py-6 sm:px-8 sm:py-8">
      <div className="mx-auto max-w-3xl">
        <h1 className="text-3xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">{step.title}</h1>
        <p className="mt-2 text-sm text-zinc-500 dark:text-zinc-400">{step.description}</p>

        <div className="mt-7">
          {step.id === "owner" ? (
            <div className={panel}>
              <div className="mb-5 flex gap-3 rounded-lg bg-violet-50 p-4 text-sm text-violet-900 dark:bg-violet-500/10 dark:text-violet-200">
                <ShieldCheck className="h-5 w-5 shrink-0" />
                This owner account controls agents, approvals, and organization settings.
              </div>
              {showPasswordNote ? (
                <p className="mb-5 flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-300"><Info className="h-4 w-4 shrink-0 text-zinc-400" />For your security, re-enter your password after a reload.</p>
              ) : null}
              <div className="space-y-5">
                <FieldShell label="Full name" htmlFor="ownerName"><TextInput id="ownerName" value={draft.ownerName} onChange={(e) => update("ownerName", e.target.value)} placeholder="Alex Developer" /></FieldShell>
                <FieldShell label="Email" htmlFor="ownerEmail"><TextInput id="ownerEmail" type="email" value={draft.ownerEmail} onChange={(e) => update("ownerEmail", e.target.value)} placeholder="alex@company.com" /></FieldShell>
                <FieldShell label="Password" htmlFor="ownerPassword" hint="Minimum 8 characters.">
                  <div className="relative">
                    <TextInput id="ownerPassword" type={showPassword ? "text" : "password"} className="pr-11" value={draft.ownerPassword} onChange={(e) => update("ownerPassword", e.target.value)} />
                    <button type="button" onClick={() => setShowPassword(!showPassword)} className="absolute inset-y-0 right-0 w-11 text-zinc-400" aria-label={showPassword ? "Hide password" : "Show password"}>{showPassword ? <EyeOff className="mx-auto h-4 w-4" /> : <Eye className="mx-auto h-4 w-4" />}</button>
                  </div>
                </FieldShell>
                <FieldShell label="Confirm password" htmlFor="ownerPasswordConfirmation"><TextInput id="ownerPasswordConfirmation" type={showPassword ? "text" : "password"} value={draft.ownerPasswordConfirmation} onChange={(e) => update("ownerPasswordConfirmation", e.target.value)} /></FieldShell>
              </div>
            </div>
          ) : null}

          {step.id === "organization" ? (
            <div className={panel}>
              <div className="mb-5 flex items-center gap-3"><FolderKanban className="h-5 w-5 text-violet-600" /><p className="text-sm text-zinc-600 dark:text-zinc-300">Agents stay inside this project folder.</p></div>
              <div className="space-y-5">
                <FieldShell label="Organization name" htmlFor="organizationName"><TextInput id="organizationName" value={draft.organizationName} onChange={(e) => update("organizationName", e.target.value)} placeholder="Acme Product" /></FieldShell>
                <FieldShell label="Project folder" htmlFor="workspaceRoot">
                  <div className="flex gap-2">
                    <TextInput id="workspaceRoot" className="flex-1" value={draft.workspaceRoot} onChange={(e) => update("workspaceRoot", e.target.value)} placeholder="Absolute path to your project" />
                    <button type="button" disabled={picking} onClick={() => void pickFolder()} className="rounded-lg border border-zinc-200 px-4 text-sm font-medium dark:border-zinc-700">{picking ? "Opening..." : "Browse"}</button>
                  </div>
                  {pickError ? <p className="mt-2 text-xs text-red-600">{pickError}</p> : null}
                </FieldShell>
              </div>
            </div>
          ) : null}

          {step.id === "provider" && provider ? (
            <div className={panel}>
              <div className="mb-5 flex items-center gap-3"><Server className="h-5 w-5 text-violet-600" /><p className="text-sm text-zinc-600 dark:text-zinc-300">Keys are sent to your local Ujima only and never stored in the browser.</p></div>
              {showApiKeyNote ? (
                <p className="mb-5 flex items-center gap-2 text-sm text-zinc-600 dark:text-zinc-300"><Info className="h-4 w-4 shrink-0 text-zinc-400" />Re-enter your API key — keys are never stored in the browser.</p>
              ) : null}
              <div className="space-y-5">
                <FieldShell label="Provider" htmlFor="provider">
                  {/* Show "openai" in dropdown even when internal token is "openai-codex" */}
                  <Select id="provider" value={resolveUiProviderToken(provider.name)} options={PROVIDER_OPTIONS.map((item) => ({ value: item.token, label: item.label }))} onChange={(e) => {
                    const uiToken = e.target.value;
                    // Always reset to apikey when switching providers
                    const internalName = resolveInternalProviderToken(uiToken, "apikey");
                    onChange({
                      ...draft,
                      providers: [{
                        id: provider.id,
                        name: internalName,
                        apiKey: "",
                        ...(providerUsesServerUrl(internalName) ? { baseUrl: DEFAULT_OLLAMA_BASE_URL } : {}),
                      }],
                      roles: draft.roles.map((item) => ({ ...item, llm: internalName, model: defaultModelForProvider(internalName) })),
                    });
                  }} />
                </FieldShell>
                {providerUsesServerUrl(provider.name) ? (
                  <FieldShell label="Server URL" htmlFor="providerBaseUrl" hint="Where your Ollama server is listening.">
                    <TextInput
                      id="providerBaseUrl"
                      value={provider.baseUrl ?? ""}
                      onChange={(e) => onChange({ ...draft, providers: [{ ...provider, baseUrl: e.target.value }] })}
                      placeholder={DEFAULT_OLLAMA_BASE_URL}
                    />
                  </FieldShell>
                ) : (
                  <FieldShell label={isSubscription ? "Connection" : "API key"} htmlFor="providerApiKey">
                    <ProviderCredentialField
                      provider={resolveUiProviderToken(provider.name)}
                      apiKey={provider.apiKey}
                      onApiKeyChange={(apiKey) => onChange({ ...draft, providers: [{ ...provider, apiKey }] })}
                      authMode={resolveAuthMode(provider.name) ?? "apikey"}
                      onAuthModeChange={(mode) => {
                        // Encode auth mode directly in provider name
                        const internalName = resolveInternalProviderToken(resolveUiProviderToken(provider.name), mode);
                        onChange({ ...draft, providers: [{ ...provider, name: internalName, apiKey: "" }], roles: draft.roles.map((item) => ({ ...item, llm: internalName })) });
                      }}
                      onCodexConnectionChange={handleCodexStatus}
                      onClaudeCodeConnectionChange={handleClaudeCodeStatus}
                    />
                  </FieldShell>
                )}

                {!isSubscription ? (
                  <div className="space-y-3">
                    <button
                      type="button"
                      onClick={props.onTestProvider}
                      disabled={providerTest.status === "testing" || (providerNeedsApiKey(provider.name) && !provider.apiKey.trim())}
                      className={providerTested
                        ? "inline-flex items-center gap-2 rounded-lg border border-zinc-200 px-4 py-2.5 text-sm font-medium text-zinc-700 disabled:opacity-50 dark:border-zinc-700 dark:text-zinc-200"
                        : "inline-flex items-center gap-2 rounded-lg bg-violet-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-50"}
                    >
                      {providerTest.status === "testing" ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                      {providerTest.status === "testing" ? "Testing…" : providerTested ? "Test again" : "Test connection"}
                    </button>
                    {providerTest.status === "success" ? (
                      <p role="status" className="flex items-center gap-2 text-sm font-medium text-emerald-700 dark:text-emerald-400">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        Connected to {providerLabel}
                        {providerTest.models?.length ? ` · ${providerTest.models.length} ${providerTest.models.length === 1 ? "model" : "models"} available` : ""}
                      </p>
                    ) : null}
                    {providerTest.status === "error" ? (
                      <p role="alert" className="flex items-start gap-2 text-sm text-red-600 dark:text-red-400">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        {providerTest.message}
                      </p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            </div>
          ) : null}

          {step.id === "agent" && role ? (
            <div className={panel}>
              <div className="mb-5 flex items-center gap-3"><Bot className="h-5 w-5 text-violet-600" /><p className="text-sm text-zinc-600 dark:text-zinc-300">Start with one agent. Add teammates, channels, and org structure later.</p></div>
              <div className="space-y-5">
                <FieldShell label="Starter role" htmlFor="starterRoleSearch" hint={`${templates.length} roles available`}>
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-zinc-400" />
                    <TextInput
                      id="starterRoleSearch"
                      className="pl-9"
                      value={roleSearch}
                      onChange={(event) => setRoleSearch(event.target.value)}
                      placeholder="Search roles, industries, or skills"
                    />
                  </div>
                  <div className="mt-3 flex gap-2 overflow-x-auto pb-1">
                    {["all", ...industries].map((industry) => (
                      <button
                        key={industry}
                        type="button"
                        onClick={() => setRoleIndustry(industry)}
                        className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-medium capitalize transition ${
                          roleIndustry === industry
                            ? "bg-violet-600 text-white"
                            : "bg-zinc-100 text-zinc-600 hover:bg-zinc-200 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
                        }`}
                      >
                        {industry === "all" ? "All roles" : industry}
                      </button>
                    ))}
                  </div>
                  <div className="mt-3 max-h-80 divide-y divide-zinc-200 overflow-y-auto rounded-xl border border-zinc-200 dark:divide-zinc-800 dark:border-zinc-800">
                    {visibleTemplates.map((template) => {
                      const selected = template.name === role.name;
                      return (
                        <button
                          key={template.key}
                          type="button"
                          onClick={() => {
                            const agentName = role.agentName || getSuggestedAgentName();
                            onChange({
                              ...draft,
                              roles: [{
                                ...role,
                                name: template.name,
                                title: template.title,
                                // Blank means "the preset's own"; submitting loads them.
                                instructions: template.instructions ?? "",
                                agentName,
                              }],
                              organizationReports: [{
                                id: "report-starter",
                                subjectName: agentName,
                                managerName: "@owner",
                              }],
                            });
                          }}
                          className={`flex w-full gap-3 px-4 py-3 text-left transition ${
                            selected
                              ? "bg-violet-50 dark:bg-violet-500/10"
                              : "hover:bg-zinc-50 dark:hover:bg-zinc-900"
                          }`}
                        >
                          <span className="min-w-0 flex-1">
                            <span className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                                {template.title}
                              </span>
                              <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] font-medium text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                                {template.industry}
                              </span>
                            </span>
                            <span className="mt-1 line-clamp-2 block text-xs leading-5 text-zinc-500 dark:text-zinc-400">
                              {template.description}
                            </span>
                          </span>
                          {selected ? <Check className="mt-1 h-4 w-4 shrink-0 text-violet-600" /> : null}
                        </button>
                      );
                    })}
                    {visibleTemplates.length === 0 ? (
                      <p className="px-4 py-6 text-center text-sm text-zinc-500">No roles match that search.</p>
                    ) : null}
                  </div>
                </FieldShell>
                <FieldShell label="Agent name" htmlFor="agentName"><TextInput id="agentName" value={role.agentName} onChange={(e) => {
                  const agentName = e.target.value;
                  onChange({ ...draft, roles: [{ ...role, agentName }], organizationReports: [{ id: "report-starter", subjectName: agentName, managerName: "@owner" }] });
                }} /></FieldShell>
                <FieldShell
                  label="Model"
                  htmlFor="agentModel"
                  hint={testedModels?.length ? `Models available from ${providerLabel}.` : undefined}
                >
                  <Select
                    id="agentModel"
                    value={role.model}
                    placeholder="Choose a model"
                    options={modelOptions}
                    onChange={(e) => onChange({ ...draft, roles: [{ ...role, model: e.target.value }, ...draft.roles.slice(1)] })}
                  />
                </FieldShell>
              </div>
            </div>
          ) : null}

          {step.id === "review" ? (
            <div className={panel}>
              <h2 className="font-semibold text-zinc-900 dark:text-zinc-100">Ready to create your organization</h2>
              <dl className="mt-5 divide-y divide-zinc-200 text-sm dark:divide-zinc-800">
                <ReviewRow label="Owner" onEdit={() => props.onEditStep("owner")}>{draft.ownerName} · {draft.ownerEmail}</ReviewRow>
                <ReviewRow label="Organization" onEdit={() => props.onEditStep("organization")}>{draft.organizationName}</ReviewRow>
                <ReviewRow label="Project folder" onEdit={() => props.onEditStep("organization")}><span className="break-all font-mono text-xs">{draft.workspaceRoot}</span></ReviewRow>
                <ReviewRow label="Provider" onEdit={() => props.onEditStep("provider")}>
                  {providerConnectionLabel(providerName)}
                  {providerUsesServerUrl(providerName) && provider?.baseUrl ? <span className="block break-all font-mono text-xs font-normal text-zinc-500">{provider.baseUrl}</span> : null}
                </ReviewRow>
                <ReviewRow label="Starter agent" onEdit={() => props.onEditStep("agent")}>{role?.agentName} · {role?.title}</ReviewRow>
                <ReviewRow label="Model" onEdit={() => props.onEditStep("agent")}>{role?.model || "Not chosen"}</ReviewRow>
              </dl>
              <p className="mt-6 text-sm text-zinc-500">Ujima also creates #general, keeps agents inside the project folder, and asks you before file writes and shell commands. You can change these after setup.</p>
            </div>
          ) : null}
        </div>

        {attempted && error ? <p role="alert" className="mt-4 flex items-center gap-2 text-sm text-red-600"><AlertCircle className="h-4 w-4" />{error}</p> : null}
        {props.submitError ? (
          <div role="alert" className="mt-4 flex items-start gap-2 text-sm text-red-600">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            <div>
              <p>{props.submitError.message}</p>
              {props.submitError.showSignIn ? (
                <Link href="/login" className="mt-2 inline-flex font-medium text-violet-600 underline hover:text-violet-700 dark:text-violet-300">Go to sign in</Link>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="mt-7 flex items-center justify-between">
          <button type="button" onClick={props.onBack} disabled={!props.canGoBack || props.isSubmitting} className="inline-flex items-center gap-2 rounded-lg border border-zinc-200 px-4 py-2.5 text-sm disabled:opacity-40 dark:border-zinc-700"><ArrowLeft className="h-4 w-4" />Back</button>
          <button type="button" onClick={continueFlow} disabled={props.isSubmitting || continueBlocked} className="inline-flex items-center gap-2 rounded-lg bg-violet-600 px-5 py-2.5 text-sm font-medium text-white hover:bg-violet-700 disabled:opacity-50">{props.isSubmitting ? "Creating…" : step.id === "review" ? "Create organization" : "Continue"}<ArrowRight className="h-4 w-4" /></button>
        </div>
      </div>
    </section>
  );
}

function ReviewRow({ label, onEdit, children }: { label: string; onEdit: () => void; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <dt className="text-zinc-500">{label}</dt>
        <dd className="mt-1 font-medium text-zinc-900 dark:text-zinc-100">{children}</dd>
      </div>
      <button type="button" onClick={onEdit} className="shrink-0 text-xs font-medium text-violet-600 hover:text-violet-700 dark:text-violet-300" aria-label={`Edit ${label.toLowerCase()}`}>
        Edit
      </button>
    </div>
  );
}
