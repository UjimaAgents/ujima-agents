import { Clock, Plug, Server, ShieldCheck, SlidersHorizontal, Users } from "lucide-react";

export const SETTINGS_PATH = "/settings/organization";

/** The menu. A page with several views shows them as a row of choices under its title. */
export const PAGES = [
  {
    label: "General",
    icon: SlidersHorizontal,
    views: [
      { id: "general", label: "Basics" },
      { id: "workspaces", label: "Workspaces", description: "Each workspace has its own folder, team and channels" },
      { id: "culture", label: "Culture", description: "Rules that every agent reads before it works" },
      { id: "notifications", label: "Notifications", description: "How you hear that an agent needs you" },
    ],
  },
  {
    label: "Team",
    icon: Users,
    views: [
      { id: "agents", label: "Agents" },
      { id: "channels", label: "Channels" },
      { id: "org-chart", label: "Org chart", description: "Agents ask the person above them first, then you" },
    ],
  },
  {
    label: "Providers",
    icon: Server,
    views: [
      { id: "providers", label: "Models", description: "Where the models of your agents run" },
      { id: "voice", label: "Voice", description: "How your agents sound on a call" },
      { id: "token-usage", label: "Token use" },
    ],
  },
  {
    label: "Tools",
    icon: Plug,
    views: [
      { id: "mcps", label: "Connectors", description: "External tools your agents can use" },
      { id: "plugins", label: "Plugins", description: "Skills: know-how that an agent reads when a task needs it" },
    ],
  },
  {
    label: "Policies",
    icon: ShieldCheck,
    views: [{ id: "policies", label: "Policies", description: "What agents may do without you" }],
  },
  {
    label: "Automation",
    icon: Clock,
    views: [
      { id: "schedules", label: "Schedules", description: "Messages that Ujima sends for you" },
      { id: "heartbeats", label: "Heartbeats", description: "An agent looks at a channel by itself and starts work when it finds some" },
      { id: "self-improvement", label: "Self-improvement", description: "What agents learned from their work, and what they saved" },
    ],
  },
] as const;

export type SettingsTabId = (typeof PAGES)[number]["views"][number]["id"];
export const VIEWS: readonly { id: SettingsTabId; label: string; description?: string; page: (typeof PAGES)[number] }[] = PAGES.flatMap(
  (page) => page.views.map((view) => ({ ...view, page })),
);

export const settingsHref = (id: SettingsTabId) => `${SETTINGS_PATH}?tab=${id}`;

/** The tab that the URL names, or undefined when it names none. */
export function settingsTab(value: string | null): SettingsTabId | undefined {
  return VIEWS.find((view) => view.id === value)?.id;
}
