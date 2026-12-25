"use client";

import { createContext, useContext, useEffect, useState, type ReactNode } from "react";
import {
  Activity,
  Bell,
  BookOpen,
  Building2,
  ChartColumn,
  ChevronLeft,
  Clock,
  Layers,
  MessageSquare,
  Package,
  Plug,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Users,
} from "lucide-react";
import { PersonFace } from "@/components/ui/agent-face";
import { AppFrame, Card, NavGroup, NavItem, PageHeader } from "@/components/ui/frame";

const SETTINGS_PATH = "/settings/organization";

const GROUPS = [
  {
    title: "Organization",
    items: [
      { id: "general", label: "General", icon: SlidersHorizontal },
      { id: "workspaces", label: "Workspaces", icon: Layers, description: "Each workspace has its own folder, team and channels" },
      { id: "culture", label: "Culture", icon: BookOpen, description: "Rules that every agent reads" },
      { id: "policies", label: "Policies", icon: ShieldCheck, description: "What agents may do without you" },
    ],
  },
  {
    title: "Team",
    items: [
      { id: "agents", label: "Agents", icon: Users },
      { id: "channels", label: "Channels", icon: MessageSquare },
      { id: "org-chart", label: "Org chart", icon: Building2, description: "Who hands work to whom" },
    ],
  },
  {
    title: "Connections",
    items: [
      { id: "providers", label: "Providers", icon: Server, description: "Where the models of your agents run" },
      { id: "mcps", label: "Connectors", icon: Plug },
      { id: "plugins", label: "Plugins", icon: Package },
      { id: "notifications", label: "Notifications", icon: Bell },
    ],
  },
  {
    title: "Automation",
    items: [
      { id: "schedules", label: "Schedules", icon: Clock },
      { id: "heartbeats", label: "Heartbeats", icon: Activity },
      { id: "self-improvement", label: "Self-improvement", icon: Sparkles },
      { id: "token-usage", label: "Token use", icon: ChartColumn },
    ],
  },
] as const;

export type SettingsTabId = (typeof GROUPS)[number]["items"][number]["id"];
const TABS: readonly { id: SettingsTabId; label: string; description?: string }[] = GROUPS.flatMap((group) => [...group.items]);

/** The tab that the URL names, or undefined when it names none. */
export function settingsTab(value: string | null): SettingsTabId | undefined {
  return TABS.find((tab) => tab.id === value)?.id;
}

const HeaderActions = createContext<(node: ReactNode) => void>(() => undefined);

/** Puts the main buttons of a tab in the page header. */
export function SettingsTabActions({ children }: { children: ReactNode }) {
  const setActions = useContext(HeaderActions);
  useEffect(() => {
    setActions(children);
    return () => setActions(null);
  }, [children, setActions]);
  return null;
}

/** Settings and profile: the list on the left, one page on the right. Without a page, a phone shows the list. */
export function SettingsLayout({
  page,
  workspaceName,
  personName,
  children,
}: {
  page: SettingsTabId | "profile" | undefined;
  workspaceName: string;
  personName: string;
  children: ReactNode;
}) {
  const [actions, setActions] = useState<ReactNode>(null);
  const shown = page ?? "general";
  const tab = TABS.find((item) => item.id === shown);

  return (
    <HeaderActions.Provider value={setActions}>
      <AppFrame
        navLabel="Settings"
        phoneView={page ? "page" : "nav"}
        nav={
          <>
            <NavItem icon={ChevronLeft} label={<strong>{workspaceName}</strong>} href="/workspace" />
            {GROUPS.map((group) => (
              <NavGroup key={group.title} title={group.title}>
                {group.items.map((item) => (
                  <NavItem
                    key={item.id}
                    icon={item.icon}
                    label={item.label}
                    href={`${SETTINGS_PATH}?tab=${item.id}`}
                    active={item.id === shown}
                  />
                ))}
              </NavGroup>
            ))}
            <div className="mt-auto">
              <NavItem leading={<PersonFace name={personName} size={26} />} label="Profile" href="/profile" active={shown === "profile"} />
            </div>
          </>
        }
      >
        <Card>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <div className="w-full max-w-230">
              <PageHeader
                title={tab?.label ?? "Profile"}
                description={tab?.description}
                back={{ href: SETTINGS_PATH, label: "All settings", phoneOnly: true }}
                actions={actions}
              />
            </div>
            <div className="flex w-full max-w-230 flex-1 flex-col gap-6 px-3.5 pt-3 pb-8 md:px-6">{children}</div>
          </div>
        </Card>
      </AppFrame>
    </HeaderActions.Provider>
  );
}
