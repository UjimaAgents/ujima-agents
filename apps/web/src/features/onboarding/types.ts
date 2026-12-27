import { defaultModelForProvider, type ShellApprovalMode } from "@ujima/shared/browser";

export type OnboardingStepId = "owner" | "organization" | "provider" | "agent" | "review";

/**
 * Stable sentinel stored in `TeamReportDraft.managerName` when a row reports
 * to the owner. Decoupling the stored value from the owner's display name
 * means renaming the owner mid-wizard does not silently drop previously
 * configured "X reports to <owner>" edges. The daemon recognises this
 * literal in `OnboardingService.onboard` and resolves it to the owner
 * member's id.
 *
 * The `@` prefix guarantees the sentinel can never collide with a role
 * name (role names match `[a-z][a-z0-9-]*`).
 */
export const OWNER_MANAGER_SENTINEL = "@owner";

export interface OnboardingStep {
  id: OnboardingStepId;
  title: string;
  /** The question at the top of the step. */
  heading: string;
  description?: string;
}

export interface TeamRoleDraft {
  id: string;
  name: string;
  agentName: string;
  title: string;
  instructions: string;
  llm: string;
  model: string;
  channelIds: string[];
}

export interface TeamChannelDraft {
  id: string;
  name: string;
  description: string;
}

export interface TeamReportDraft {
  id: string;
  subjectName: string;
  managerName: string;
}

export interface TeamPoliciesDraft {
  requireApprovalForWrites: boolean;
  shellApprovalMode: ShellApprovalMode;
  workspaceBoundaryMode: "hard";
  /** Absent while decisions are off. */
  decider?: { provider: string; model: string };
}

export interface TeamProviderDraft {
  id: string;
  name: string;
  apiKey: string;
  /** Server URL for local providers (Ollama). */
  baseUrl?: string;
}

export interface OnboardingDraft {
  organizationName: string;
  workspaceRoot: string;
  ownerName: string;
  ownerEmail: string;
  ownerPassword: string;
  ownerPasswordConfirmation: string;
  roles: TeamRoleDraft[];
  channels: TeamChannelDraft[];
  organizationReports: TeamReportDraft[];
  providers: TeamProviderDraft[];
  policies: TeamPoliciesDraft;
}

export interface RolePresetTemplate {
  name: string;
  title: string;
  description: string;
  /** Left out of page data because of its size; see `loadPresetInstructions`. */
  instructions?: string;
  channels: string[];
  workspaceScopes: string[];
  tools?: string[];
  skills?: string[];
  industry: string;
  key: string;
}
export { defaultModelForProvider, getModelOptionsForProvider } from "@ujima/shared/browser";

export function buildStarterDraft(): OnboardingDraft {
  return {
    ...INITIAL_DRAFT,
    roles: [INITIAL_DRAFT.roles[0]],
    organizationReports: [
      {
        id: "report-starter",
        subjectName: INITIAL_DRAFT.roles[0].agentName,
        managerName: OWNER_MANAGER_SENTINEL,
      },
    ],
  };
}

export const ONBOARDING_STEPS: OnboardingStep[] = [
  {
    id: "owner",
    title: "Your account",
    heading: "First, who are you?",
    description: "You own this team. You decide what it may do, and you answer its questions.",
  },
  {
    id: "organization",
    title: "Organization",
    heading: "Where will the team work?",
    description: "Name your organization and choose the project folder.",
  },
  {
    id: "provider",
    title: "Model provider",
    heading: "Connect a model provider",
    description: "Agents think with a model. Choose who runs it.",
  },
  { id: "agent", title: "First agent", heading: "Meet your first agent" },
  { id: "review", title: "Review", heading: "Does this look right?" },
];

export const INITIAL_DRAFT: OnboardingDraft = {
  organizationName: "",
  workspaceRoot: "",
  ownerName: "",
  ownerEmail: "",
  ownerPassword: "",
  ownerPasswordConfirmation: "",
  roles: [
    {
      id: "role-senior-engineer",
      name: "senior-engineer",
      agentName: "Senior Engineer",
      title: "Senior Engineer",
      instructions: "Lead architecture, code quality, and complex implementation.",
      llm: "openai-codex",
      model: defaultModelForProvider("openai-codex"),
      channelIds: ["channel-general"],
    },
    {
      id: "role-junior-engineer",
      name: "junior-engineer",
      agentName: "Software Engineer",
      title: "Software Engineer",
      instructions: "Implement features, fix bugs, and write tests.",
      llm: "openai-codex",
      model: defaultModelForProvider("openai-codex"),
      channelIds: ["channel-general"],
    },
    {
      id: "role-reviewer",
      name: "reviewer",
      agentName: "Code Reviewer",
      title: "Code Reviewer",
      instructions: "Review changes and enforce quality standards.",
      llm: "openai-codex",
      model: defaultModelForProvider("openai-codex"),
      channelIds: ["channel-general"],
    },
    {
      id: "role-product-manager",
      name: "product-manager",
      agentName: "Product Manager",
      title: "Product Manager",
      instructions: "Define requirements, priorities, and product direction.",
      llm: "openai-codex",
      model: defaultModelForProvider("openai-codex"),
      channelIds: ["channel-general"],
    },
  ],
  channels: [
    { id: "channel-general", name: "general", description: "General discussions and updates" },
  ],
  organizationReports: [
    { id: "report-senior", subjectName: "senior-engineer", managerName: "product-manager" },
    { id: "report-junior", subjectName: "junior-engineer", managerName: "product-manager" },
    { id: "report-reviewer", subjectName: "reviewer", managerName: "product-manager" },
    { id: "report-pm", subjectName: "product-manager", managerName: OWNER_MANAGER_SENTINEL },
  ],
  providers: [
    { id: "provider-default", name: "openai-codex", apiKey: "" },
  ],
  policies: {
    requireApprovalForWrites: false,
    shellApprovalMode: "always_review",
    workspaceBoundaryMode: "hard",
  },
};
