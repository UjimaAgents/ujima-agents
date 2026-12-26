import Link from "next/link";
import type { ReactNode } from "react";
import { PAGES, settingsHref } from "./settings-pages";

/** Each place as a message writes it: "Settings → Providers" and "Settings → Providers → Voice". */
const HREFS = new Map<string, string>(
  PAGES.flatMap((page) => [
    [`Settings → ${page.label}`, settingsHref(page.views[0].id)] as const,
    ...page.views.map((view) => [`Settings → ${page.label} → ${view.label}`, settingsHref(view.id)] as const),
  ]),
);
// The longest first, or the page would match before its view.
const PLACE = new RegExp(`(${[...HREFS.keys()].sort((a, b) => b.length - a.length).join("|")})`);

/** Turns every settings page that a message names into a link to it. */
export function withSettingsLinks(node: ReactNode): ReactNode {
  if (typeof node !== "string") return node;
  return node.split(PLACE).map((part, index) => {
    const href = HREFS.get(part);
    return href ? (
      <Link key={index} href={href} className="font-bold text-accent-ink underline underline-offset-2">
        {part}
      </Link>
    ) : (
      part
    );
  });
}
