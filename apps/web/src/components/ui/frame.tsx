import Link from "next/link";
import { ChevronLeft, X, type LucideIcon } from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { IconButton } from "./button";

/**
 * The one page frame: a list on the left, white cards on the right.
 * On a phone it shows the list or the page, never both.
 */
export function AppFrame({
  nav,
  navLabel,
  navWidth = "276px",
  handle,
  phoneView = "page",
  children,
}: {
  nav: ReactNode;
  navLabel: string;
  navWidth?: string;
  /** A drag handle between the list and the cards. */
  handle?: ReactNode;
  phoneView?: "nav" | "page";
  children: ReactNode;
}) {
  const phoneNav = phoneView === "nav";
  return (
    <div className="relative flex h-dvh overflow-hidden bg-ground text-ink">
      <nav
        aria-label={navLabel}
        style={{ "--nav-width": navWidth } as CSSProperties}
        className={`${phoneNav ? "flex" : "hidden"} w-full flex-col gap-4 overflow-y-auto p-4 md:flex md:w-(--nav-width) md:shrink-0 md:pr-1.5 md:pt-4.5`}
      >
        {nav}
      </nav>
      {handle}
      <main className={`${phoneNav ? "hidden" : "flex"} relative min-w-0 flex-1 gap-3 md:flex md:p-4 md:pl-2.5`}>{children}</main>
    </div>
  );
}

/** The white card you read. Put a `PageHeader` first, then one part that scrolls. */
export function Card({ children, className = "" }: { children: ReactNode; className?: string }) {
  return (
    <section className={`flex min-w-0 flex-1 flex-col overflow-hidden bg-card md:rounded-panel md:shadow-card ${className}`}>
      {children}
    </section>
  );
}

/** The one line at the top of a card. `leading` holds back and forward; `back` is a single link back. */
export function PageHeader({
  title,
  description,
  back,
  leading,
  actions,
}: {
  title: ReactNode;
  description?: ReactNode;
  back?: { href?: string; onClick?: () => void; label: string; /** Only on a phone. */ phoneOnly?: boolean };
  leading?: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <header className="flex shrink-0 flex-wrap items-center gap-x-3.5 gap-y-1 px-3.5 pt-2 pb-1 md:min-h-15 md:px-6 md:pt-3.5">
      {leading}
      {back ? (
        <IconButton label={back.label} href={back.href} onClick={back.onClick} className={`-ml-2 ${back.phoneOnly ? "md:hidden" : ""}`}>
          <ChevronLeft />
        </IconButton>
      ) : null}
      <div className="flex min-w-0 flex-1 basis-32 flex-wrap items-baseline gap-x-3">
        <h1 className="max-w-full truncate text-title">{title}</h1>
        {description ? <p className="min-w-0 truncate text-sub text-mute max-md:hidden">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-1.5">{actions}</div> : null}
    </header>
  );
}

/** A second card beside the page. In a narrow window it slides over the page, on a phone it covers it. */
export function SidePanel({
  title,
  onClose,
  actions,
  footer,
  width = "372px",
  handle,
  children,
}: {
  title: string;
  onClose: () => void;
  actions?: ReactNode;
  footer?: ReactNode;
  width?: string;
  handle?: ReactNode;
  children: ReactNode;
}) {
  return (
    <>
      <div className="fixed inset-0 z-30 bg-zinc-950/40 max-md:hidden xl:hidden" onClick={onClose} aria-hidden="true" />
      <aside
        aria-label={title}
        style={{ "--panel-width": width } as CSSProperties}
        className="fixed inset-0 z-40 flex flex-col bg-card shadow-card motion-safe:animate-in md:inset-y-4 md:right-4 md:left-auto md:w-(--panel-width) md:rounded-panel xl:relative xl:inset-auto xl:z-auto xl:shrink-0 xl:animate-none"
      >
        {handle}
        <header className="flex shrink-0 items-center gap-1 px-5 pt-3.5 pb-2">
          <h2 className="min-w-0 flex-1 truncate text-xl font-black">{title}</h2>
          {actions}
          <IconButton label={`Close ${title.toLowerCase()}`} onClick={onClose} className="-mr-2">
            <X />
          </IconButton>
        </header>
        <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 pt-1 pb-5">{children}</div>
        {footer ? <footer className="shrink-0 px-5 pb-5">{footer}</footer> : null}
      </aside>
    </>
  );
}

/** One line of the list on the left. */
export function NavItem({
  icon: Icon,
  leading,
  label,
  right,
  active = false,
  href,
  onClick,
}: {
  icon?: LucideIcon;
  leading?: ReactNode;
  label: ReactNode;
  right?: ReactNode;
  active?: boolean;
  href?: string;
  onClick?: () => void;
}) {
  const className = `flex min-h-9 w-full items-center gap-2.5 rounded-xl px-3 text-left ${
    active ? "bg-tint-strong font-semibold text-accent-ink" : "hover:bg-fill-strong"
  }`;
  const content = (
    <>
      {Icon ? <Icon className="size-4.5 shrink-0" aria-hidden="true" /> : leading}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {right ? <span className="shrink-0 text-label text-mute">{right}</span> : null}
    </>
  );
  return href ? (
    <Link href={href} aria-current={active ? "page" : undefined} className={className}>
      {content}
    </Link>
  ) : (
    <button type="button" onClick={onClick} aria-current={active ? "page" : undefined} className={className}>
      {content}
    </button>
  );
}

export function NavGroup({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={title}>
      <header className="flex min-h-7 items-center justify-between pr-1.5 pl-3 text-mute">
        <h2 className="text-label font-medium">{title}</h2>
        {action}
      </header>
      {children}
    </section>
  );
}
