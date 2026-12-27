"use client";

import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import Link from "next/link";
import { ChevronLeft } from "lucide-react";
import { PersonFace } from "@/components/ui/agent-face";
import { MiniCall } from "@/features/calls/call-controls";
import { AppFrame, Card, NavItem, PageHeader } from "@/components/ui/frame";
import { PAGES, SETTINGS_PATH, VIEWS, settingsHref, type SettingsTabId } from "./settings-pages";

/** On a phone each part of the list is one white box. The list shows only without a page, so nothing is selected. */
const phoneGroup =
  "rounded-group bg-card p-1 md:contents max-md:[&_a]:bg-transparent max-md:[&_a]:font-normal max-md:[&_a]:text-ink";

// Only the workspace writes to this tab's storage, while Settings is unmounted.
const noSubscription = () => () => {};

function returnToChat(chatKey: string) {
  try {
    const search = sessionStorage.getItem(chatKey);
    if (search?.startsWith("?")) return `/workspace${search}`;
  } catch {
    // Storage may be disabled.
  }
  return "/workspace";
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
  chatKey,
  workspaceName,
  personName,
  children,
}: {
  page: SettingsTabId | "profile" | undefined;
  chatKey: string;
  workspaceName: string;
  personName: string;
  children: ReactNode;
}) {
  const [actions, setActions] = useState<ReactNode>(null);
  const workspaceHref = useSyncExternalStore(noSubscription, () => returnToChat(chatKey), () => "/workspace");
  const shown = page ?? "general";
  const view = VIEWS.find((item) => item.id === shown);

  return (
    <HeaderActions.Provider value={setActions}>
      <AppFrame
        navLabel="Settings"
        phoneView={page ? "page" : "nav"}
        nav={
          <>
            <div className="md:hidden">
              <PageHeader title="Settings" back={{ href: workspaceHref, label: `Back to ${workspaceName}` }} />
            </div>
            <div className="max-md:hidden">
              <NavItem icon={ChevronLeft} label={<strong>{workspaceName}</strong>} href={workspaceHref} />
            </div>
            <MiniCall />
            <div className={`md:mt-4 ${phoneGroup}`}>
              {PAGES.map((item) => (
                <NavItem
                  key={item.label}
                  icon={item.icon}
                  label={item.label}
                  href={settingsHref(item.views[0].id)}
                  active={item === view?.page}
                />
              ))}
            </div>
            <div className={`mt-auto ${phoneGroup}`}>
              <NavItem leading={<PersonFace name={personName} size={26} />} label="Profile" href="/profile" active={shown === "profile"} />
            </div>
          </>
        }
      >
        <Card>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
            <div className="w-full max-w-231 shrink-0 md:px-2 md:pt-2">
              <PageHeader
                title={view?.page.label ?? "Profile"}
                back={{ href: SETTINGS_PATH, label: "All settings", phoneOnly: true }}
                actions={actions}
              />
              {view && view.page.views.length > 1 ? (
                <nav aria-label={view.page.label} className="flex px-3.5 pb-3 md:px-6">
                  <div className="inline-flex flex-wrap rounded-group bg-fill p-1">
                    {view.page.views.map(({ id, label }) => (
                      <Link
                        key={id}
                        href={settingsHref(id)}
                        aria-current={id === shown ? "page" : undefined}
                        className="flex h-9 flex-auto items-center justify-center rounded-full px-2.5 text-sub font-medium whitespace-nowrap text-mute hover:text-ink md:px-4 aria-[current=page]:bg-card aria-[current=page]:font-bold aria-[current=page]:text-ink"
                      >
                        {label}
                      </Link>
                    ))}
                  </div>
                </nav>
              ) : null}
              {view?.description ? (
                <p className={`px-3.5 text-mute md:px-6 ${view.page.views.length > 1 ? "" : "md:-mt-2"}`}>{view.description}</p>
              ) : null}
            </div>
            <div className="flex w-full max-w-231 flex-1 flex-col gap-5.5 px-3.5 pt-4 pb-8 md:px-8">{children}</div>
          </div>
        </Card>
      </AppFrame>
    </HeaderActions.Provider>
  );
}
