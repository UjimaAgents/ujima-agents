"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { createContext, useContext } from "react";
import { Count } from "@/components/ui/parts";
import { IconButton } from "@/components/ui/button";

/** Filled by the workspace shell. */
export const WorkspaceHistory = createContext({
  canGoBack: false,
  canGoForward: false,
  goBack: () => undefined as void,
  goForward: () => undefined as void,
  /** On a phone: leave the page and show the team list. */
  openNav: () => undefined as void,
  /** Questions and unread messages outside this page. */
  waiting: 0,
});

/** Goes in `leading` of the `PageHeader` of every workspace page. */
export function HistoryButtons() {
  const history = useContext(WorkspaceHistory);
  return (
    <>
      <span className="relative -ml-2 md:hidden">
        <IconButton label="Team and channels" onClick={history.openNav}>
          <ChevronLeft />
        </IconButton>
        {history.waiting > 0 ? (
          <span className="pointer-events-none absolute -top-1.5 left-6.5">
            <Count>{history.waiting}</Count>
          </span>
        ) : null}
      </span>
      <span className="-ml-2 flex max-md:hidden">
        <IconButton label="Back" size="sm" disabled={!history.canGoBack} onClick={history.goBack}>
          <ChevronLeft />
        </IconButton>
        <IconButton label="Forward" size="sm" disabled={!history.canGoForward} onClick={history.goForward}>
          <ChevronRight />
        </IconButton>
      </span>
    </>
  );
}
