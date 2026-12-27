"use client";

import { useCallback, useMemo, useState } from "react";
import { Check, ChevronRight, Eye, EyeOff, Folder, Search, ShieldCheck } from "lucide-react";
import { Button, IconButton } from "@/components/ui/button";
import { FieldShell, TextInput } from "@/components/ui/form-fields";
import { Modal } from "@/components/ui/modal";
import { Notice } from "@/components/ui/notice";
import { isRouterKind } from "@ujima/shared/browser";
import { Group, Row, SearchField } from "@/components/ui/parts";
import { ModelField } from "@/components/ui/provider-model-fields";
import { Select } from "@/components/ui/select";
import { modelTitle } from "@/features/decisions/decision-model";
import { useDecisionModels } from "@/features/decisions/use-decision-models";
import { ProviderCredentialField } from "@/features/providers/provider-credential-field";
import {
  COMMON_PROVIDERS,
  MORE_PROVIDERS,
  PROVIDER_OPTIONS,
  providerConnectionLabel,
  providerLabelFromToken,
  resolveInternalProviderToken,
  resolveUiProviderToken,
  resolveAuthMode,
} from "@/features/providers/catalog";
import {
  type OnboardingDraft,
  type OnboardingStep,
  type OnboardingStepId,
  type RolePresetTemplate,
  type TeamProviderDraft,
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
  /** Tests the provider of the draft, or one that the draft does not hold yet. */
  onTestProvider: (provider?: TeamProviderDraft) => void;
  onSubscriptionStatus: (signature: string, connected: boolean) => void;
}

export interface OnboardingSubmitError {
  message: string;
  /** Show a "Go to sign in" link (e.g. this Ujima already has an organization). */
  showSignIn: boolean;
}

// Older daemons may still suggest leaving setup to change a setting.
function setupError(message: string) {
  return message.includes("Settings →") ? "Check the details on this form and try again." : message;
}

/** A round choice: a provider, a role, an industry. */
const CHIP =
  "h-11.5 shrink-0 rounded-full border border-line bg-card px-4.5 font-medium aria-pressed:border-accent aria-pressed:bg-accent aria-pressed:font-bold aria-pressed:text-white";

/** The presets offered before the search opens. */
const FEATURED_ROLES = ["senior-engineer", "code-reviewer", "product-manager", "frontend-engineer"];

export function ActivationOnboardingForm(props: Props) {
  const { step, draft, roleTemplates, onChange, providerTest, onSubscriptionStatus } = props;
  const [attempted, setAttempted] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [picking, setPicking] = useState(false);
  const [pickError, setPickError] = useState<string | null>(null);
  const [roleSearch, setRoleSearch] = useState("");
  const [roleIndustry, setRoleIndustry] = useState("all");
  const [browsingRoles, setBrowsingRoles] = useState(false);
  const [wantsMoreProviders, setWantsMoreProviders] = useState(false);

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

  const chooseProvider = (uiToken: string) => {
    const current = draft.providers[0];
    if (resolveUiProviderToken(current.name) === uiToken) return;
    const name = resolveInternalProviderToken(uiToken, uiToken === "openai" ? "codex" : "apikey");
    onChange({
      ...draft,
      providers: [{ id: current.id, name, apiKey: "", ...(providerUsesServerUrl(name) ? { baseUrl: DEFAULT_OLLAMA_BASE_URL } : {}) }],
      roles: draft.roles.map((item) => ({ ...item, llm: name, model: "" })),
    });
  };

  const chooseRole = (template: RolePresetTemplate) => {
    const current = draft.roles[0];
    const agentName = current.agentName || getSuggestedAgentName();
    onChange({
      ...draft,
      // Blank instructions mean "the preset's own"; submitting loads them.
      roles: [{ ...current, name: template.name, title: template.title, instructions: template.instructions ?? "", agentName }],
      organizationReports: [{ id: "report-starter", subjectName: agentName, managerName: "@owner" }],
    });
    setBrowsingRoles(false);
  };

  const provider = draft.providers[0];
  const role = draft.roles[0];
  const { decider } = draft.policies;
  const providerName = provider?.name ?? "";
  const signature = providerSignature(provider);
  const isSubscription = providerName === "openai-codex" || providerName === "anthropic-claude-code";
  const providerTested = providerTest.status === "success";
  const liveModels = (providerTest.status === "success" && providerTest.models) || [];
  const deciders = useDecisionModels(undefined, step.id === "review" ? providerName : undefined)?.models ?? [];
  // The choice stays "openai" when the saved token is "openai-codex".
  const chosenProvider = resolveUiProviderToken(providerName);
  const providerLabel = providerLabelFromToken(chosenProvider);
  const showsMoreProviders = wantsMoreProviders || !COMMON_PROVIDERS.some(({ token }) => token === chosenProvider);
  const providerChips = (options: typeof PROVIDER_OPTIONS) =>
    options.map(({ token, label }) => (
      <button key={token} type="button" aria-pressed={token === chosenProvider} onClick={() => chooseProvider(token)} className={CHIP}>
        {label}
      </button>
    ));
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
  const showPasswordNote = props.droppedSecrets.password && !draft.ownerPassword;
  const showApiKeyNote = props.droppedSecrets.apiKey && providerNeedsApiKey(providerName) && !provider?.apiKey;
  const defaultTemplate = {
    name: "senior-engineer",
    title: role?.title || "Software Engineer",
    description: role?.instructions || "Build, debug, and improve software.",
    instructions: role?.instructions || "Build, debug, and improve software.",
    channels: ["general"],
    workspaceScopes: ["."],
    industry: "general",
    key: "senior-engineer",
  };
  const templates = roleTemplates.some((template) => template.name === role?.name)
    ? roleTemplates
    : [defaultTemplate, ...roleTemplates];
  const featured = FEATURED_ROLES.flatMap((name) => templates.find((template) => template.name === name) ?? []);
  const selectedTemplate = templates.find((template) => template.name === role?.name);
  const roleChoices = selectedTemplate && !featured.includes(selectedTemplate) ? [selectedTemplate, ...featured] : featured;
  const testError = providerTest.status === "error" ? setupError(providerTest.message) : undefined;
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
    <section className={`flex w-full flex-1 flex-col gap-5 ${step.id === "agent" ? "max-w-228" : "max-w-155"}`}>
      <header>
        <h1 className="text-[28px] leading-9 font-black md:text-hero">{step.heading}</h1>
        {step.description ? <p className="mt-1 text-mute max-md:hidden">{step.description}</p> : null}
      </header>

      {step.id === "owner" ? (
        <>
          {showPasswordNote ? <p className="text-sub text-mute">For your security, enter your password again after a reload.</p> : null}
          <FieldShell label="Full name" htmlFor="ownerName">
            <TextInput id="ownerName" autoComplete="name" value={draft.ownerName} onChange={(e) => update("ownerName", e.target.value)} />
          </FieldShell>
          <FieldShell label="Email" htmlFor="ownerEmail">
            <TextInput id="ownerEmail" type="email" autoComplete="email" value={draft.ownerEmail} onChange={(e) => update("ownerEmail", e.target.value)} />
          </FieldShell>
          <FieldShell label="Password" htmlFor="ownerPassword" hint="At least 8 characters">
            <div className="flex items-center gap-2">
              <TextInput id="ownerPassword" type={showPassword ? "text" : "password"} autoComplete="new-password" value={draft.ownerPassword} onChange={(e) => update("ownerPassword", e.target.value)} />
              <IconButton label={showPassword ? "Hide password" : "Show password"} onClick={() => setShowPassword(!showPassword)}>
                {showPassword ? <EyeOff /> : <Eye />}
              </IconButton>
            </div>
          </FieldShell>
          <FieldShell label="Password again" htmlFor="ownerPasswordConfirmation">
            <TextInput id="ownerPasswordConfirmation" type={showPassword ? "text" : "password"} autoComplete="new-password" value={draft.ownerPasswordConfirmation} onChange={(e) => update("ownerPasswordConfirmation", e.target.value)} />
          </FieldShell>
        </>
      ) : null}

      {step.id === "organization" ? (
        <>
          <FieldShell label="Organization name" htmlFor="organizationName">
            <TextInput id="organizationName" value={draft.organizationName} onChange={(e) => update("organizationName", e.target.value)} />
          </FieldShell>
          <FieldShell label="Project folder" htmlFor="workspaceRoot" error={pickError ? setupError(pickError) : undefined}>
            <div className="flex gap-2">
              <TextInput id="workspaceRoot" className="min-w-0 font-mono text-small" value={draft.workspaceRoot} onChange={(e) => update("workspaceRoot", e.target.value)} placeholder="/path/to/your/project" />
              <Button kind="card" size="lg" busy={picking} onClick={() => void pickFolder()}>
                <Folder aria-hidden="true" />
                {picking ? "Opening…" : "Choose"}
              </Button>
            </div>
          </FieldShell>
        </>
      ) : null}

      {step.id === "provider" && provider ? (
        <>
          <FieldShell label="Provider" htmlFor="provider">
            <Select
              id="provider"
              ariaLabel="Provider"
              className="md:hidden"
              value={chosenProvider}
              options={PROVIDER_OPTIONS.map((item) => ({ value: item.token, label: item.label }))}
              onChange={(e) => chooseProvider(e.target.value)}
            />
            <div role="group" aria-label="Provider" className="flex flex-col gap-3 max-md:hidden">
              <div className="flex flex-wrap gap-2">
                {providerChips(COMMON_PROVIDERS)}
                {showsMoreProviders ? null : (
                  <Button kind="ghost" size="lg" onClick={() => setWantsMoreProviders(true)}>
                    <span className="font-bold text-accent-ink">More</span>
                  </Button>
                )}
              </div>
              {showsMoreProviders
                ? MORE_PROVIDERS.map(({ title, options }) => (
                    <div key={title}>
                      <p className="mb-1.5 ml-1 text-small text-mute">{title}</p>
                      <div className="flex flex-wrap gap-2">{providerChips(options)}</div>
                    </div>
                  ))
                : null}
            </div>
          </FieldShell>
          {providerUsesServerUrl(provider.name) ? (
            <FieldShell label="Server URL" htmlFor="providerBaseUrl" hint="Where your Ollama server is listening." error={testError}>
              <TextInput
                id="providerBaseUrl"
                value={provider.baseUrl ?? ""}
                onChange={(e) => onChange({ ...draft, providers: [{ ...provider, baseUrl: e.target.value }] })}
                placeholder={DEFAULT_OLLAMA_BASE_URL}
              />
            </FieldShell>
          ) : (
            <FieldShell
              label={chosenProvider === "openai" ? "Sign-in method" : isSubscription ? "Connection" : provider.name === "openrouter" ? "Account" : "API key"}
              htmlFor="providerApiKey"
              hint={
                isSubscription
                  ? undefined
                  : provider.name === "openrouter"
                    ? "One account for the models of many makers. You can set a spending limit there."
                    : isRouterKind(provider.name)
                      ? "One account for the models of many makers. The key goes to Ujima on this computer."
                      : "The key goes to Ujima on this computer. The browser does not keep it."
              }
              error={testError}
            >
              {showApiKeyNote ? <p className="mx-1 mb-1.5 text-sub text-mute">Enter your API key again after a reload.</p> : null}
              <div className={testError ? "[&_input]:border-bad-ink" : ""}>
                <ProviderCredentialField
                  provider={resolveUiProviderToken(provider.name)}
                  apiKey={provider.apiKey}
                  onApiKeyChange={(apiKey) => onChange({ ...draft, providers: [{ ...provider, apiKey }] })}
                  onSignedIn={(apiKey) => {
                    onChange({ ...draft, providers: [{ ...provider, apiKey }] });
                    props.onTestProvider({ ...provider, apiKey });
                  }}
                  authMode={resolveAuthMode(provider.name) ?? "apikey"}
                  onAuthModeChange={(mode) => {
                    // Encode auth mode directly in provider name
                    const internalName = resolveInternalProviderToken(resolveUiProviderToken(provider.name), mode);
                    onChange({ ...draft, providers: [{ ...provider, name: internalName, apiKey: "" }], roles: draft.roles.map((item) => ({ ...item, llm: internalName, model: "" })) });
                  }}
                  onCodexConnectionChange={handleCodexStatus}
                  onClaudeCodeConnectionChange={handleClaudeCodeStatus}
                />
              </div>
            </FieldShell>
          )}

          {!isSubscription && (provider.name !== "openrouter" || provider.apiKey) ? (
            <div className="flex flex-wrap items-center gap-3.5">
              <Button
                kind={providerTested ? "card" : "main"}
                size="lg"
                busy={providerTest.status === "testing"}
                disabled={providerNeedsApiKey(provider.name) && !provider.apiKey.trim()}
                onClick={() => props.onTestProvider()}
              >
                {providerTest.status === "testing" ? "Testing…" : providerTested ? "Test again" : "Test the connection"}
              </Button>
              <p role="status" className="flex items-center gap-2 font-bold text-good-ink">
                {providerTest.status === "success" ? (
                  <>
                    <Check className="size-4.5 shrink-0" aria-hidden="true" />
                    Connected to {providerLabel}
                  </>
                ) : null}
              </p>
            </div>
          ) : null}
        </>
      ) : null}

      {step.id === "agent" && role ? (
        <>
          <div className="flex flex-wrap gap-5">
            <div className="flex-[1_1_220px]">
              <FieldShell label="Name" htmlFor="agentName">
                <TextInput
                  id="agentName"
                  value={role.agentName}
                  onChange={(e) => {
                    const agentName = e.target.value;
                    onChange({ ...draft, roles: [{ ...role, agentName }], organizationReports: [{ id: "report-starter", subjectName: agentName, managerName: "@owner" }] });
                  }}
                />
              </FieldShell>
            </div>
            <div className="min-w-0 flex-[2_1_320px]">
              <p className="mb-1.5 ml-1 font-bold">Role</p>
              <div role="group" aria-label="Role" className="flex flex-wrap gap-2">
                {roleChoices.map((template) => (
                  <button key={template.key} type="button" aria-pressed={template.name === role.name} onClick={() => chooseRole(template)} className={CHIP}>
                    {template.title}
                  </button>
                ))}
                <Button kind="ghost" size="lg" aria-haspopup="dialog" onClick={() => setBrowsingRoles(true)}>
                  <Search className="text-accent-ink" aria-hidden="true" />
                  <span className="font-bold text-accent-ink">All {templates.length} roles</span>
                </Button>
              </div>
            </div>
          </div>
          <FieldShell label="Model" htmlFor="agentModel">
            <ModelField
              id="agentModel"
              provider={providerName}
              value={role.model}
              onChange={(model) => onChange({ ...draft, roles: [{ ...role, model }, ...draft.roles.slice(1)] })}
              live={liveModels}
            />
          </FieldShell>

          <Modal isOpen={browsingRoles} onClose={() => setBrowsingRoles(false)} title="Roles">
            <div className="flex flex-col gap-3">
              <SearchField value={roleSearch} onChange={setRoleSearch} placeholder="Search roles, industries or skills" />
              <div role="group" aria-label="Industry" className="flex shrink-0 gap-2 overflow-x-auto pb-1">
                {["all", ...industries].map((industry) => (
                  <button key={industry} type="button" aria-pressed={roleIndustry === industry} onClick={() => setRoleIndustry(industry)} className={`${CHIP} capitalize`}>
                    {industry === "all" ? "All roles" : industry}
                  </button>
                ))}
              </div>
              <div className="h-80 divide-y divide-line overflow-y-auto rounded-group border border-line">
                {visibleTemplates.map((template) => (
                  <button
                    key={template.key}
                    type="button"
                    aria-pressed={template.name === role.name}
                    onClick={() => chooseRole(template)}
                    className="group flex w-full gap-3 px-4 py-3 text-left hover:bg-fill aria-pressed:bg-tint"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block font-bold">
                        {template.title} <span className="text-label font-normal text-mute capitalize">{template.industry}</span>
                      </span>
                      <span className="line-clamp-2 text-small text-mute">{template.description}</span>
                    </span>
                    <Check className="invisible size-4.5 shrink-0 text-accent-ink group-aria-pressed:visible" aria-hidden="true" />
                  </button>
                ))}
                {visibleTemplates.length === 0 ? <p className="px-4 py-6 text-center text-mute">No roles match that search.</p> : null}
              </div>
            </div>
          </Modal>
        </>
      ) : null}

      {step.id === "review" ? (
        <>
          <Group label="Your setup" className="bg-card">
            <ReviewRow label="Owner" primary={draft.ownerName} secondary={draft.ownerEmail} onEdit={() => props.onEditStep("owner")} />
            <ReviewRow
              label="Organization"
              primary={draft.organizationName}
              secondary={<span className="font-mono text-small break-all">{draft.workspaceRoot}</span>}
              onEdit={() => props.onEditStep("organization")}
            />
            <ReviewRow
              label="Model provider"
              primary={providerConnectionLabel(providerName)}
              secondary={
                providerUsesServerUrl(providerName) && provider?.baseUrl ? (
                  <span className="font-mono text-small break-all">{provider.baseUrl}</span>
                ) : providerTested ? (
                  "Connected"
                ) : null
              }
              onEdit={() => props.onEditStep("provider")}
            />
            <ReviewRow
              label="First agent"
              primary={[...new Set([role?.agentName, role?.title])].join(", ")}
              secondary={role?.model || "No model chosen"}
              onEdit={() => props.onEditStep("agent")}
            />
          </Group>
          <div className="flex gap-3.5 rounded-3xl bg-card px-5 py-4 text-sub">
            <ShieldCheck className="size-5 shrink-0 text-accent-ink" aria-hidden="true" />
            <p>
              Ujima also makes the channel <strong>#general</strong>. Agents can change files in the project folder without asking, and ask you before
              they run a command. You can change this later.
            </p>
          </div>
        </>
      ) : null}

      {step.id === "review" && deciders.length > 0 ? (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 rounded-3xl bg-tint-strong px-5 py-4">
          <div className="min-w-0 flex-[1_1_220px]">
            <h2 className="font-bold">Which model decides who answers?</h2>
            <p className="text-sub text-mute">Write without naming anyone. This model wakes the agents that fit.</p>
          </div>
          <Select
            ariaLabel="Model that decides who answers"
            className="w-56 max-md:w-full"
            menuPlacement="up"
            value={decider?.provider === providerName ? decider.model : deciders[0]!.id}
            options={deciders.map((model, index) => ({
              value: model.id,
              label: `${modelTitle(model).title}${index === 0 ? " (recommended)" : ""}`,
              selectedLabel: modelTitle(model).title,
            }))}
            // Without a choice Ujima keeps the best model for this up to date.
            onChange={({ target: { value } }) =>
              update("policies", {
                ...draft.policies,
                decider: value === deciders[0]!.id ? undefined : { provider: providerName, model: value },
              })
            }
          />
        </div>
      ) : null}

      {attempted && error ? <Notice kind="bad" title={error} /> : null}
      {props.submitError ? (
        <Notice
          kind="bad"
          title={setupError(props.submitError.message)}
          actions={
            props.submitError.showSignIn ? (
              <Button kind="card" size="sm" href="/login">
                Go to sign in
              </Button>
            ) : null
          }
        />
      ) : null}

      <div className="mt-auto flex justify-between gap-3 pt-2">
        {props.canGoBack ? (
          <Button kind="card" size="lg" onClick={props.onBack} disabled={props.isSubmitting}>
            Back
          </Button>
        ) : null}
        <Button size="lg" onClick={continueFlow} busy={props.isSubmitting} disabled={continueBlocked} className="ml-auto max-md:flex-1">
          {props.isSubmitting ? "Starting…" : step.id === "review" ? "Start the team" : "Continue"}
          <ChevronRight aria-hidden="true" />
        </Button>
      </div>
    </section>
  );
}

function ReviewRow({ label, primary, secondary, onEdit }: { label: string; primary: string; secondary: React.ReactNode; onEdit: () => void }) {
  return (
    <Row
      leading={<span className="w-32 text-mute max-md:w-full">{label}</span>}
      primary={primary}
      secondary={secondary}
      actions={
        <Button kind="ghost" size="sm" onClick={onEdit}>
          <span className="font-bold text-accent-ink">
            Change<span className="sr-only"> {label.toLowerCase()}</span>
          </span>
        </Button>
      }
    />
  );
}
