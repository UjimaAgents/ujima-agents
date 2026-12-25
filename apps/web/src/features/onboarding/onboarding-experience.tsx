"use client";

import { normalizeOrgShellApprovalMode } from "@ujima/shared";
import type { OnboardingTestProviderResponse } from "@ujima/api-schema";
import { useCallback, useEffect, useState } from "react";
import { ThemeToggle } from "@/components/theme-toggle";
import { Logo } from "@/components/ui/agent-face";
import { loadPresetInstructions } from "@/features/team/role-instructions";
import { ClientApiError, clientFetchJson } from "@/lib/client-api";
import { useIsHydrated } from "@/lib/use-is-hydrated";
import { buildOnboardingRequest, normalizeProviderName } from "./api-contract";
import { ActivationOnboardingForm, type OnboardingSubmitError } from "./components/activation-onboarding-form";
import { OnboardingStage } from "./components/onboarding-stage";
import { StepDots } from "./components/step-dots";
import {
  IDLE_PROVIDER_TEST,
  applyTestedModels,
  canOpenStep,
  currentProviderTest,
  getStepCompletion,
  providerSignature,
  providerUsesServerUrl,
  resolveResumeStep,
  withPresetInstructions,
  type ProviderTestState,
} from "./step-logic";
import {
  INITIAL_DRAFT,
  ONBOARDING_STEPS,
  defaultModelForProvider,
  getModelOptionsForProvider,
  type OnboardingDraft,
  type OnboardingStepId,
  type RolePresetTemplate,
} from "./types";

const ONBOARDING_STORAGE_KEY = "ujima-web-onboarding-session-v3";

interface PersistedOnboardingState {
  activeStep: OnboardingStepId;
  draft: OnboardingDraft;
}

function isStepId(value: unknown): value is OnboardingStepId {
  return typeof value === "string" && ONBOARDING_STEPS.some((step) => step.id === value);
}

function normalizeDraft(raw: unknown, baseline: OnboardingDraft): OnboardingDraft {
  const source = typeof raw === "object" && raw !== null ? (raw as Partial<OnboardingDraft>) : {};

  return {
    organizationName: typeof source.organizationName === "string" ? source.organizationName : baseline.organizationName,
    workspaceRoot: typeof source.workspaceRoot === "string" ? source.workspaceRoot : baseline.workspaceRoot,
    ownerName: typeof source.ownerName === "string" ? source.ownerName : baseline.ownerName,
    ownerEmail: typeof source.ownerEmail === "string" ? source.ownerEmail : baseline.ownerEmail,
    ownerPassword: "",
    ownerPasswordConfirmation: "",
    roles: Array.isArray(source.roles)
      ? source.roles.map((role, index) => {
          const item = typeof role === "object" && role !== null ? role : {};
          const fallbackRole = baseline.roles[index] ?? baseline.roles[0];
          const id =
            typeof (item as { id?: unknown }).id === "string"
              ? (item as { id: string }).id
              : fallbackRole?.id ?? `role-restored-${index}`;
          const rawLlm = typeof (item as { llm?: unknown }).llm === "string" ? (item as { llm: string }).llm : "";
          const llm = (rawLlm.trim() ? normalizeProviderName(rawLlm) : null) ?? fallbackRole?.llm ?? "";
          const model = typeof (item as { model?: unknown }).model === "string" ? (item as { model: string }).model : fallbackRole?.model ?? "";
          const modelOptions = getModelOptionsForProvider(llm);
          // Local providers serve whatever tags the user pulled, so keep them as-is.
          const repairedModel = (providerUsesServerUrl(llm) && model.trim()) || modelOptions.some((option) => option.value === model)
            ? model
            : defaultModelForProvider(llm);

          return {
            id,
            name:
              typeof (item as { name?: unknown }).name === "string"
                ? (item as { name: string }).name
                : fallbackRole?.name ?? "",
            agentName:
              typeof (item as { agentName?: unknown }).agentName === "string"
                ? (item as { agentName: string }).agentName
                : fallbackRole?.agentName ?? fallbackRole?.title ?? "",
            title:
              typeof (item as { title?: unknown }).title === "string"
                ? (item as { title: string }).title
                : fallbackRole?.title ?? "",
            instructions:
              typeof (item as { instructions?: unknown }).instructions === "string"
                ? (item as { instructions: string }).instructions
                : fallbackRole?.instructions ?? "",
            llm,
            model: repairedModel,
            channelIds: Array.isArray((item as { channelIds?: unknown }).channelIds)
              ? ((item as { channelIds: unknown[] }).channelIds.filter((channelId): channelId is string => typeof channelId === "string"))
              : fallbackRole?.channelIds ?? [],
          };
        })
      : baseline.roles.map((role) => ({
          ...role,
          llm: normalizeProviderName(role.llm) ?? role.llm,
          model: getModelOptionsForProvider(role.llm).some((option) => option.value === role.model)
            ? role.model
            : defaultModelForProvider(role.llm),
        })),
    channels: Array.isArray(source.channels)
      ? source.channels.map((channel, index) => {
          const item = typeof channel === "object" && channel !== null ? channel : {};
          return {
            id: typeof (item as { id?: unknown }).id === "string" ? (item as { id: string }).id : `channel-restored-${index}`,
            name: typeof (item as { name?: unknown }).name === "string" ? (item as { name: string }).name : "",
            description:
              typeof (item as { description?: unknown }).description === "string"
                ? (item as { description: string }).description
                : "",
          };
        })
      : baseline.channels,
    organizationReports: Array.isArray(source.organizationReports)
      ? source.organizationReports.map((report, index) => {
          const item = typeof report === "object" && report !== null ? report : {};
          return {
            id: typeof (item as { id?: unknown }).id === "string" ? (item as { id: string }).id : `report-restored-${index}`,
            subjectName:
              typeof (item as { subjectName?: unknown }).subjectName === "string"
                ? (item as { subjectName: string }).subjectName
                : "",
            managerName:
              typeof (item as { managerName?: unknown }).managerName === "string"
                ? (item as { managerName: string }).managerName
                : "",
          };
        })
      : baseline.organizationReports,
    providers: Array.isArray(source.providers)
      ? source.providers.map((provider, index) => {
          const item = typeof provider === "object" && provider !== null ? provider : {};
          return {
            id: typeof (item as { id?: unknown }).id === "string" ? (item as { id: string }).id : `provider-restored-${index}`,
            name:
              typeof (item as { name?: unknown }).name === "string" &&
              (item as { name: string }).name.trim()
                ? normalizeProviderName((item as { name: string }).name) ?? ""
                : "",
            apiKey: "",
            ...(typeof (item as { baseUrl?: unknown }).baseUrl === "string"
              ? { baseUrl: (item as { baseUrl: string }).baseUrl }
              : {}),
          };
        })
      : baseline.providers,
    policies: {
      requireApprovalForWrites:
        typeof source.policies?.requireApprovalForWrites === "boolean"
          ? source.policies.requireApprovalForWrites
          : baseline.policies.requireApprovalForWrites,
      shellApprovalMode: source.policies
        ? normalizeOrgShellApprovalMode({
            shellApprovalMode: source.policies.shellApprovalMode,
            requireApprovalForShell: (
              source.policies as { requireApprovalForShell?: boolean }
            ).requireApprovalForShell,
          })
        : baseline.policies.shellApprovalMode,
      workspaceBoundaryMode: "hard",
    },
  };
}


function getDefaultSession(baseline: OnboardingDraft = INITIAL_DRAFT): PersistedOnboardingState {
  return { activeStep: "owner", draft: baseline };
}

interface RestoredSession {
  session: PersistedOnboardingState;
  /** Secrets the user had entered before a reload; they are never persisted. */
  droppedSecrets: { password: boolean; apiKey: boolean };
}

const NO_DROPPED_SECRETS = { password: false, apiKey: false };

function readPersistedSession(baseline: OnboardingDraft = INITIAL_DRAFT): RestoredSession {
  if (typeof window === "undefined") {
    return { session: getDefaultSession(baseline), droppedSecrets: NO_DROPPED_SECRETS };
  }

  try {
    const rawValue = window.localStorage.getItem(ONBOARDING_STORAGE_KEY);

    if (!rawValue) {
      return { session: getDefaultSession(baseline), droppedSecrets: NO_DROPPED_SECRETS };
    }

    const parsed = JSON.parse(rawValue) as Partial<PersistedOnboardingState>;
    const draft = normalizeDraft(parsed.draft, baseline);
    const activeStep = isStepId(parsed.activeStep) ? parsed.activeStep : "owner";
    const stepIndex = (id: OnboardingStepId) => ONBOARDING_STEPS.findIndex((step) => step.id === id);

    return {
      session: { activeStep, draft },
      droppedSecrets: {
        // The user got past the owner step, so they had typed a password.
        password: stepIndex(activeStep) > stepIndex("owner"),
        // The user got past the provider step, so they had typed a key (if the provider needs one).
        apiKey: stepIndex(activeStep) > stepIndex("provider"),
      },
    };
  } catch {
    return { session: getDefaultSession(baseline), droppedSecrets: NO_DROPPED_SECRETS };
  }
}

function createAttemptId(): string {
  try {
    const stored = window.sessionStorage.getItem("ujima-onboarding-attempt");
    if (stored) return stored;
    const id = typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    window.sessionStorage.setItem("ujima-onboarding-attempt", id);
    return id;
  } catch {
    return `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  }
}

/** Restore the saved draft and resume at the earliest incomplete step — once, on first load. */
function initialSessionState(baseline: OnboardingDraft): RestoredSession {
  const { session, droppedSecrets } = readPersistedSession(baseline);
  const completion = getStepCompletion(session.draft, IDLE_PROVIDER_TEST);
  return {
    session: { ...session, activeStep: resolveResumeStep(session.activeStep, completion) },
    droppedSecrets,
  };
}

export function OnboardingExperience({
  starterDraft = INITIAL_DRAFT,
  roleTemplates = [],
}: {
  starterDraft?: OnboardingDraft;
  roleTemplates?: RolePresetTemplate[];
}) {
  const isHydrated = useIsHydrated();
  const [initial] = useState(() => initialSessionState(starterDraft));
  const [session, setSession] = useState<PersistedOnboardingState>(initial.session);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<OnboardingSubmitError | null>(null);
  const [providerTestState, setProviderTestState] = useState<ProviderTestState>(IDLE_PROVIDER_TEST);
  const [attemptId] = useState(() => (typeof window === "undefined" ? "pending" : createAttemptId()));
  const { activeStep, draft } = session;
  const providerTest = currentProviderTest(providerTestState, draft);

  useEffect(() => {
    if (!isHydrated) {
      return;
    }

    window.localStorage.setItem(
      ONBOARDING_STORAGE_KEY,
      JSON.stringify({
        ...session,
        draft: {
          ...session.draft,
          ownerPassword: "",
          ownerPasswordConfirmation: "",
          providers: session.draft.providers.map((provider) => ({ ...provider, apiKey: "" })),
        },
      }),
    );
  }, [isHydrated, session]);

  const stepIndex = ONBOARDING_STEPS.findIndex((step) => step.id === activeStep);
  const activeStepConfig = ONBOARDING_STEPS[stepIndex];
  const completion = getStepCompletion(draft, providerTest);

  const goToStep = (stepId: OnboardingStepId) => {
    setSession((current) => ({ ...current, activeStep: stepId }));
  };

  const handleNext = () => {
    const next = ONBOARDING_STEPS[stepIndex + 1];
    if (next) goToStep(next.id);
  };

  const handleBack = () => {
    const previous = ONBOARDING_STEPS[stepIndex - 1];
    if (previous) goToStep(previous.id);
  };

  const handleStepClick = (stepId: OnboardingStepId) => {
    if (canOpenStep(stepId, completion)) goToStep(stepId);
  };

  const handleTestProvider = async () => {
    const provider = draft.providers[0];
    if (!provider) return;
    const signature = providerSignature(provider);
    setProviderTestState({ status: "testing", signature });
    try {
      const result = await clientFetchJson<OnboardingTestProviderResponse>(
        "/api/onboarding/test-provider",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            provider: provider.name,
            apiKey: provider.apiKey.trim() || undefined,
            baseUrl: providerUsesServerUrl(provider.name) ? provider.baseUrl?.trim() || undefined : undefined,
          }),
        },
        "Unable to test the connection right now.",
      );
      if (result.ok) {
        setProviderTestState({ status: "success", signature, models: result.models });
        setSession((current) => ({ ...current, draft: applyTestedModels(current.draft, signature, result.models) }));
      } else {
        setProviderTestState({ status: "error", signature, message: result.message });
      }
    } catch (error) {
      setProviderTestState({
        status: "error",
        signature,
        message: error instanceof Error ? error.message : "Unable to test the connection right now.",
      });
    }
  };

  // Subscription providers (Codex / Claude Code) have their own connect flow;
  // a confirmed login counts as a passed test for that exact provider.
  const handleSubscriptionStatus = useCallback((signature: string, connected: boolean) => {
    setProviderTestState(connected ? { status: "success", signature } : IDLE_PROVIDER_TEST);
  }, []);

  const handleSubmit = async (currentDraft: OnboardingDraft) => {
    if (isSubmitting) {
      return;
    }

    setSubmitError(null);
    setIsSubmitting(true);

    try {
      const request = buildOnboardingRequest(
        await withPresetInstructions(currentDraft, loadPresetInstructions),
        attemptId,
      );
      const body = await clientFetchJson<{
        auth?: { authenticated?: boolean };
      }>("/api/onboarding", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(request),
      }, "Unable to complete onboarding right now.");

      if (
        !body ||
        body.auth?.authenticated !== true
      ) {
        setSubmitError({
          message: "Setup finished but you're not signed in yet. Sign in with the owner email and password you just chose.",
          showSignIn: true,
        });
        return;
      }

      // Only a successful setup clears the saved draft; failures keep it so nothing is retyped.
      window.localStorage.removeItem(ONBOARDING_STORAGE_KEY);
      // Full navigation ensures the session cookie from Set-Cookie is sent on the next request.
      const agentId = currentDraft.roles[0]?.agentName.trim();
      const query = new URLSearchParams({ onboarding: "complete" });
      if (agentId) query.set("agent", agentId);
      window.location.replace(`/workspace?${query.toString()}`);
    } catch (error) {
      setSubmitError({
        message: error instanceof Error ? error.message : "Unable to complete onboarding right now.",
        // 409: this Ujima already has an organization — the way forward is signing in.
        showSignIn: error instanceof ClientApiError && error.status === 409,
      });
    } finally {
      setIsSubmitting(false);
    }
  };
  if (!isHydrated) {
    return null;
  }

  const dots = (
    <StepDots
      activeStep={activeStep}
      isStepAccessible={(stepId) => canOpenStep(stepId, completion)}
      onStepClick={handleStepClick}
    />
  );
  const extras = (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <ThemeToggle />
      <a
        href="https://x.com/vincent_presh"
        target="_blank"
        rel="noopener noreferrer"
        className="p-2.5 text-sub text-mute hover:text-ink hover:underline"
      >
        Need help?
      </a>
    </div>
  );

  return (
    <main className="flex min-h-dvh flex-col bg-ground text-ink md:h-dvh md:flex-row md:overflow-hidden">
      <header className="flex items-center gap-3 px-3.5 pt-3 md:hidden">
        <Logo size={30} />
        {dots}
        <span className="ml-auto text-sub text-mute" aria-hidden="true">
          {stepIndex + 1} of {ONBOARDING_STEPS.length}
        </span>
      </header>

      <aside aria-label="Your team" className="flex shrink-0 px-3.5 pt-3 md:w-90 md:py-4 md:pr-2 md:pl-4 lg:w-108">
        <div className="flex min-w-0 flex-1 flex-col rounded-3xl bg-tint-strong p-4 md:overflow-y-auto md:rounded-[36px] md:px-8 md:pt-6.5">
          <div className="flex items-center gap-2.5 text-section font-black max-md:hidden">
            <Logo size={34} />
            Ujima
          </div>
          <OnboardingStage step={activeStep} draft={draft} providerTest={providerTest} />
          <div className="max-md:hidden">{extras}</div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col gap-5 px-3.5 pt-4 pb-4 md:overflow-y-auto md:pt-9 md:pr-12 md:pb-7 md:pl-10">
        <div className="flex items-center gap-4 max-md:hidden">
          {dots}
          <span className="text-sub text-mute" aria-hidden="true">
            Step {stepIndex + 1} of {ONBOARDING_STEPS.length}
          </span>
        </div>
        <ActivationOnboardingForm
          key={activeStepConfig.id}
          step={activeStepConfig}
          draft={draft}
          roleTemplates={roleTemplates}
          onChange={(nextDraft) => setSession((current) => ({ ...current, draft: nextDraft }))}
          canGoBack={stepIndex > 0}
          onBack={handleBack}
          onNext={handleNext}
          onEditStep={goToStep}
          onSubmit={() => void handleSubmit(draft)}
          isSubmitting={isSubmitting}
          submitError={submitError}
          droppedSecrets={initial.droppedSecrets}
          canCreate={ONBOARDING_STEPS.every((step) => step.id === "review" || completion[step.id])}
          providerTest={providerTest}
          onTestProvider={() => void handleTestProvider()}
          onSubscriptionStatus={handleSubscriptionStatus}
        />
        <div className="md:hidden">{extras}</div>
      </div>
    </main>
  );
}
