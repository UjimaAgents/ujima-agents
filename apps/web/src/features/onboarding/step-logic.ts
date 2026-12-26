import { isKeylessProviderKind, type DiscoveredModel } from "@ujima/shared/browser";
import { isSubscriptionProvider } from "@/features/providers/catalog";
import { isSuggested } from "@/features/providers/model-choices";
import { ONBOARDING_STEPS, type OnboardingDraft, type OnboardingStepId, type TeamProviderDraft } from "./types";

export const DEFAULT_OLLAMA_BASE_URL = "http://127.0.0.1:11434/v1";

/** Providers that run on the user's machine and need a server URL instead of an API key. */
export function providerUsesServerUrl(providerName: string): boolean {
  return isKeylessProviderKind(providerName);
}

export function providerNeedsApiKey(providerName: string): boolean {
  return !providerUsesServerUrl(providerName) && !isSubscriptionProvider(providerName);
}

/**
 * Result of the provider step's "Test connection" (or the subscription login
 * check). Tied to the exact provider/key/URL it was run against via
 * `signature`, so editing any of them invalidates it without extra effects.
 */
export type ProviderTestState =
  | { status: "idle" }
  | { status: "testing"; signature: string }
  | { status: "success"; signature: string; models?: DiscoveredModel[] }
  | { status: "error"; signature: string; message: string };

export const IDLE_PROVIDER_TEST: ProviderTestState = { status: "idle" };

export function providerSignature(provider: TeamProviderDraft | undefined): string {
  if (!provider) return "";
  return JSON.stringify([provider.name, provider.apiKey, provider.baseUrl ?? ""]);
}

/** The test state as it applies to the provider currently in the draft. */
export function currentProviderTest(state: ProviderTestState, draft: OnboardingDraft): ProviderTestState {
  if (state.status === "idle") return state;
  return state.signature === providerSignature(draft.providers[0]) ? state : IDLE_PROVIDER_TEST;
}

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ownerStepError(draft: OnboardingDraft): string | null {
  if (!draft.ownerName.trim()) return "Enter your name.";
  if (!EMAIL_PATTERN.test(draft.ownerEmail.trim())) return "Enter a valid email address.";
  if (draft.ownerPassword.length < 8) return "Use at least 8 characters for your password.";
  if (draft.ownerPassword !== draft.ownerPasswordConfirmation) return "Passwords do not match.";
  return null;
}

export function organizationStepError(draft: OnboardingDraft): string | null {
  if (!draft.organizationName.trim()) return "Enter an organization name.";
  if (!draft.workspaceRoot.trim()) return "Choose or enter a project folder.";
  return null;
}

export function agentStepError(draft: OnboardingDraft): string | null {
  const role = draft.roles[0];
  if (!role?.name.trim()) return "Choose a starter role.";
  if (!role.agentName.trim()) return "Name your starter agent.";
  if (!role.model.trim()) return "Choose a model.";
  return null;
}

export type StepCompletion = Record<OnboardingStepId, boolean>;

export function getStepCompletion(draft: OnboardingDraft, providerTest: ProviderTestState): StepCompletion {
  return {
    owner: ownerStepError(draft) === null,
    organization: organizationStepError(draft) === null,
    provider: currentProviderTest(providerTest, draft).status === "success",
    agent: agentStepError(draft) === null,
    review: false,
  };
}

/** A step can be opened when every step before it is complete. */
export function canOpenStep(stepId: OnboardingStepId, completion: StepCompletion): boolean {
  const index = ONBOARDING_STEPS.findIndex((step) => step.id === stepId);
  return ONBOARDING_STEPS.slice(0, Math.max(index, 0)).every((step) => completion[step.id]);
}

/**
 * Where to land on first load: the saved step, unless an earlier step is
 * incomplete (e.g. passwords and keys are never persisted). Evaluated once.
 */
export function resolveResumeStep(savedStep: OnboardingStepId, completion: StepCompletion): OnboardingStepId {
  const savedIndex = ONBOARDING_STEPS.findIndex((step) => step.id === savedStep);
  const firstIncomplete = ONBOARDING_STEPS.findIndex((step) => !completion[step.id]);
  if (savedIndex < 0) return ONBOARDING_STEPS[0].id;
  if (firstIncomplete < 0) return savedStep;
  return ONBOARDING_STEPS[Math.min(savedIndex, firstIncomplete)].id;
}

/**
 * After a successful test that listed models, make sure the starter agent's
 * model is one the provider actually serves (for Ollama: a pulled tag).
 * No-op if the provider changed while the test was running.
 */
export function applyTestedModels(draft: OnboardingDraft, signature: string, models: DiscoveredModel[] | undefined): OnboardingDraft {
  if (!models?.length || providerSignature(draft.providers[0]) !== signature) return draft;
  const [role, ...rest] = draft.roles;
  if (!role || models.some((model) => model.id === role.model)) return draft;
  const usable = models.filter((model) => isSuggested(model)).sort((a,b) => b.releasedAt!.localeCompare(a.releasedAt!))[0];
  return { ...draft, roles: [{ ...role, model: usable?.id ?? "" }, ...rest] };
}

/** Fill in the instructions of a role picked from the preset list, which carries none. */
export async function withPresetInstructions(
  draft: OnboardingDraft,
  load: (presetName: string) => Promise<string>,
): Promise<OnboardingDraft> {
  const roles = await Promise.all(
    draft.roles.map(async (role) =>
      role.instructions.trim() ? role : { ...role, instructions: await load(role.name) },
    ),
  );
  return { ...draft, roles };
}
