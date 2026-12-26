import { describe, expect, it } from "vitest";
import type { DiscoveredModel } from "@ujima/shared/browser";
import { buildOnboardingRequest } from "./api-contract";
import {
  IDLE_PROVIDER_TEST,
  applyTestedModels,
  canOpenStep,
  currentProviderTest,
  getStepCompletion,
  organizationStepError,
  providerSignature,
  resolveResumeStep,
  withPresetInstructions,
  type ProviderTestState,
} from "./step-logic";
import { buildStarterDraft, ONBOARDING_STEPS, type OnboardingDraft } from "./types";

function completeDraft(overrides: Partial<OnboardingDraft> = {}): OnboardingDraft {
  const starter = buildStarterDraft();
  return {
    ...starter,
    ownerName: "Alex",
    ownerEmail: "alex@example.com",
    ownerPassword: "correct-horse",
    ownerPasswordConfirmation: "correct-horse",
    organizationName: "Acme",
    workspaceRoot: "/tmp/acme",
    providers: [{ id: "provider-default", name: "openai", apiKey: "sk-test" }],
    ...overrides,
  };
}

function passedTest(draft: OnboardingDraft, models?: DiscoveredModel[]): ProviderTestState {
  return { status: "success", signature: providerSignature(draft.providers[0]), models };
}

describe("onboarding step navigation", () => {
  it("does not open the provider step until owner and organization are complete", () => {
    const draft = completeDraft({ organizationName: "" });
    const completion = getStepCompletion(draft, IDLE_PROVIDER_TEST);
    expect(canOpenStep("owner", completion)).toBe(true);
    expect(canOpenStep("organization", completion)).toBe(true);
    expect(canOpenStep("provider", completion)).toBe(false);
  });

  it("keeps the organization step reachable after the owner step is valid (no skip to provider)", () => {
    const draft = completeDraft();
    const completion = getStepCompletion(draft, IDLE_PROVIDER_TEST);
    expect(canOpenStep("organization", completion)).toBe(true);
    expect(canOpenStep("provider", completion)).toBe(true);
    // An untested provider only blocks the steps after it.
    expect(canOpenStep("agent", completion)).toBe(false);
  });

  it("opens agent and review once the provider test passed", () => {
    const draft = completeDraft();
    const completion = getStepCompletion(draft, passedTest(draft));
    expect(canOpenStep("agent", completion)).toBe(true);
    expect(canOpenStep("review", completion)).toBe(true);
  });

  it("invalidates a passed test when the key changes", () => {
    const draft = completeDraft();
    const test = passedTest(draft);
    const edited = completeDraft({ providers: [{ id: "provider-default", name: "openai", apiKey: "sk-other" }] });
    expect(currentProviderTest(test, draft).status).toBe("success");
    expect(currentProviderTest(test, edited).status).toBe("idle");
    expect(getStepCompletion(edited, test).provider).toBe(false);
  });

  it("invalidates a passed test when the server URL changes", () => {
    const ollama = completeDraft({ providers: [{ id: "p", name: "ollama", apiKey: "", baseUrl: "http://127.0.0.1:11434/v1" }] });
    const moved = completeDraft({ providers: [{ id: "p", name: "ollama", apiKey: "", baseUrl: "http://10.0.0.2:11434/v1" }] });
    expect(currentProviderTest(passedTest(ollama), moved).status).toBe("idle");
  });
});

describe("resolveResumeStep", () => {
  it("resumes at the owner step after a reload because passwords are not persisted", () => {
    const draft = completeDraft({ ownerPassword: "", ownerPasswordConfirmation: "" });
    const completion = getStepCompletion(draft, IDLE_PROVIDER_TEST);
    expect(resolveResumeStep("agent", completion)).toBe("owner");
  });

  it("never moves the user forward past the saved step", () => {
    const draft = completeDraft();
    const completion = getStepCompletion(draft, passedTest(draft));
    expect(resolveResumeStep("organization", completion)).toBe("organization");
  });

  it("falls back to the earliest incomplete step", () => {
    const draft = completeDraft({ workspaceRoot: "" });
    const completion = getStepCompletion(draft, IDLE_PROVIDER_TEST);
    expect(resolveResumeStep("review", completion)).toBe("organization");
  });
});

describe("applyTestedModels", () => {
  it("preselects a recent model that can use tools", () => {
    const draft = completeDraft({ providers: [{ id: "p", name: "ollama", apiKey: "", baseUrl: "http://127.0.0.1:11434/v1" }] });
    const next = applyTestedModels(draft, providerSignature(draft.providers[0]), [
      { id: "no-tools", tools: false, releasedAt: new Date().toISOString().slice(0, 10) },
      { id: "undated" },
      { id: "recent", releasedAt: new Date().toISOString().slice(0, 10) },
    ]);
    expect(next.roles[0].model).toBe("recent");
  });

  it("keeps the current model when the provider serves it", () => {
    const draft = completeDraft();
    const current = draft.roles[0].model;
    const next = applyTestedModels(draft, providerSignature(draft.providers[0]), [{ id: "other" }, { id: current }]);
    expect(next.roles[0].model).toBe(current);
  });

  it("ignores results for a provider the user has since changed", () => {
    const draft = completeDraft();
    const next = applyTestedModels(draft, "stale-signature", [{ id: "something-else" }]);
    expect(next).toBe(draft);
  });
});

describe("preset instructions", () => {
  const pickedPreset = (): OnboardingDraft => {
    const draft = completeDraft();
    return { ...draft, roles: [{ ...draft.roles[0], name: "frontend-engineer", instructions: "" }] };
  };

  it("submits the chosen preset's own instructions, not a generic line", async () => {
    const draft = await withPresetInstructions(pickedPreset(), async (name) => `Full text for ${name}`);
    expect(buildOnboardingRequest(draft).team.roles?.[0]).toMatchObject({
      instructions: "Full text for frontend-engineer",
      workspaceScopes: ["."],
    });
  });

  it("stops the submit when the instructions cannot be loaded", async () => {
    await expect(
      withPresetInstructions(pickedPreset(), async () => {
        throw new Error("offline");
      }),
    ).rejects.toThrow("offline");
  });
});

describe("terminology and request", () => {
  it("labels the second step Organization", () => {
    expect(ONBOARDING_STEPS[1]).toMatchObject({ id: "organization", title: "Organization" });
    expect(organizationStepError(completeDraft({ organizationName: " " }))).toBe("Enter an organization name.");
  });

  it("sends the chosen model and the Ollama server URL", () => {
    const draft = completeDraft({ providers: [{ id: "p", name: "ollama", apiKey: "", baseUrl: "http://127.0.0.1:11434/v1" }] });
    draft.roles = draft.roles.map((role) => ({ ...role, llm: "ollama", model: "qwen3:8b" }));
    const request = buildOnboardingRequest(draft);
    const role = request.team.roles?.[0] as { model?: string; provider?: string };
    expect(role).toMatchObject({ provider: "ollama", model: "qwen3:8b" });
    expect(request.team.providers?.ollama).toMatchObject({ baseUrl: "http://127.0.0.1:11434/v1" });
  });
});
