export const GITHUB_URL = "https://github.com/UjimaAgents/ujima-agents";

export const headerLinks = [
  { label: "Concepts", href: "#concepts" },
  { label: "Install", href: "#install" },
  { label: "Surfaces", href: "#surfaces" },
  { label: "Start", href: "#quick-start" },
  { label: "Contact", href: "#contact" },
];

export const install = {
  eyebrow: "Install",
  title: "Get the CLI from npm",
  description: "Install globally, then run ujima start. Setup opens in your browser.",
  npmCommand: "npm install -g @ujima/agents",
  bunCommand: "bun add -g @ujima/agents",
};

export const hero = {
  eyebrow: "MIT-licensed and open source on GitHub",
  headline: "AI agents, organized like a team.",
  body: "Channels, roles, and approvals — every action bounded to your workspace.",
  primaryCta: "Get started",
};

export const coreConcepts = [
  { title: "Organization", text: "Persistent members tied to a project folder." },
  { title: "Roles", text: "Typed roles set tools, instructions, and scope." },
  { title: "Channels", text: "Agents respond on @mention, not every thread." },
  { title: "Task runs", text: "Focused work in dedicated run channels." },
  { title: "Approvals", text: "Writes, shell, and git wait for your OK." },
  { title: "Bounds", text: "Execution cannot escape the org root." },
  {
    title: "LLM Providers",
    text: "Infinite brainpower. Plug in Anthropic, OpenAI, Gemini, DeepSeek, xAI, Meta, or other providers in one click and watch them collaborate.",
    logos: ["anthropic", "openai", "gemini", "deepseek", "xai", "meta", "other"],
  },
  {
    title: "Subscriptions",
    text: "Zero double-dipping. Bring your existing Codex or Claude Code subscriptions and pay once, use everywhere.",
    logos: ["codex", "claude-code"],
  },
  {
    title: "Local Models",
    text: "100% local and private. Run fully offline models via Ollama, Llama.cpp, or vLLM — your workspace, zero internet required.",
    logos: ["ollama"],
  },
];

export const workflowSteps = [
  { step: "01", title: "npm install -g @ujima/agents", text: "Install the CLI." },
  { step: "02", title: "ujima start", text: "Starts Ujima and opens setup in your browser." },
  {
    step: "03",
    title: "Finish setup",
    text: "Create your owner account, connect a model, and meet your first agent.",
  },
];

export type ProductSurface =
  | {
      title: string;
      text: string;
      comingSoon: true;
    }
  | {
      title: string;
      text: string;
      href: string;
      external?: boolean;
    };

export const productSurfaces: ProductSurface[] = [
  {
    title: "Web",
    text: "Channels, DMs, mentions, approvals.",
    href: "/onboarding",
    external: false,
  },
  { title: "VS Code", text: "Same team inside your editor.", comingSoon: true },
  {
    title: "CLI",
    text: "Install from npm, then run ujima start.",
    href: "#install",
    external: false,
  },
];

export const securityLines = [
  "Provider keys stay in the local daemon.",
  "Filesystem and shell resolve under workspaceRoot.",
  "Sensitive operations require explicit approval.",
  "Role scopes can limit agents to subtrees.",
];

export type Contributor = {
  name: string;
  role: string;
  contactLabel: string;
  contactHref: string;
};

export const contributors: Contributor[] = [
  {
    name: "Vincent Precious",
    role: "Contributor",
    contactLabel: "@vincent_presh",
    contactHref: "https://x.com/vincent_presh",
  },
  {
    name: "Oluwaseyi Ajadi",
    role: "Contributor",
    contactLabel: "oluwaseyinexus137@gmail.com",
    contactHref: "mailto:oluwaseyinexus137@gmail.com",
  },
  {
    name: "Israel Akin-Akinsanya",
    role: "Contributor",
    contactLabel: "israelakinakinsanya@gmail.com",
    contactHref: "mailto:israelakinakinsanya@gmail.com",
  },
];
