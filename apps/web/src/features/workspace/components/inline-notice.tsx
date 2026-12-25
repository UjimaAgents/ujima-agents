"use client";

import Link from "next/link";
import { X } from "lucide-react";
import type { ReactNode } from "react";

export type InlineNoticeVariant = "error" | "warning" | "info";

/** A notice action: a button (onClick) or an in-app link (href). */
export interface InlineNoticeAction {
  label: string;
  onClick?: () => void;
  href?: string;
  disabled?: boolean;
}

const CONTAINER: Record<InlineNoticeVariant, string> = {
  error: "border-red-200 bg-red-50 dark:border-red-500/30 dark:bg-red-500/10",
  warning: "border-amber-200 bg-amber-50 dark:border-amber-500/30 dark:bg-amber-500/10",
  info: "border-zinc-200 bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-900/50",
};

const TITLE: Record<InlineNoticeVariant, string> = {
  error: "text-red-800 dark:text-red-200",
  warning: "text-amber-900 dark:text-amber-200",
  info: "text-zinc-900 dark:text-zinc-100",
};

const BODY: Record<InlineNoticeVariant, string> = {
  error: "text-red-700 dark:text-red-300",
  warning: "text-amber-800 dark:text-amber-300",
  info: "text-zinc-600 dark:text-zinc-400",
};

const PRIMARY: Record<InlineNoticeVariant, string> = {
  error: "bg-red-600 text-white hover:bg-red-700",
  warning: "bg-amber-500 text-zinc-950 hover:bg-amber-400",
  info: "bg-violet-600 text-white hover:bg-violet-700",
};

const SECONDARY: Record<InlineNoticeVariant, string> = {
  error: "text-red-700 hover:text-red-900 dark:text-red-300 dark:hover:text-red-100",
  warning: "text-amber-800 hover:text-amber-950 dark:text-amber-300 dark:hover:text-amber-100",
  info: "text-violet-700 hover:text-violet-900 dark:text-violet-300 dark:hover:text-violet-100",
};

function NoticeAction({ action, className }: { action: InlineNoticeAction; className: string }) {
  if (action.href) {
    return (
      <Link href={action.href} className={className}>
        {action.label}
      </Link>
    );
  }
  return (
    <button type="button" onClick={action.onClick} disabled={action.disabled} className={className}>
      {action.label}
    </button>
  );
}

/**
 * The one notice pattern for the workspace: what happened (title/body),
 * what to do next (primary/secondary action) and how to get rid of it
 * (onDismiss). Errors announce as alerts, the rest as polite status.
 */
export function InlineNotice({
  variant,
  title,
  body,
  primaryAction,
  secondaryAction,
  onDismiss,
  className = "",
}: {
  variant: InlineNoticeVariant;
  title: ReactNode;
  body?: ReactNode;
  primaryAction?: InlineNoticeAction;
  secondaryAction?: InlineNoticeAction;
  onDismiss?: () => void;
  className?: string;
}) {
  const hasActions = Boolean(primaryAction || secondaryAction);
  return (
    <div
      role={variant === "error" ? "alert" : "status"}
      aria-live={variant === "error" ? "assertive" : "polite"}
      className={`flex items-start gap-3 rounded-lg border px-3 py-2 text-xs ${CONTAINER[variant]} ${className}`}
    >
      <div className="min-w-0 flex-1">
        <p className={`font-semibold ${TITLE[variant]}`}>{title}</p>
        {body ? <p className={`mt-0.5 leading-relaxed ${BODY[variant]}`}>{body}</p> : null}
        {hasActions ? (
          <div className="mt-2 flex flex-wrap items-center gap-3">
            {primaryAction ? (
              <NoticeAction
                action={primaryAction}
                className={`inline-flex h-6 items-center rounded-md px-2.5 text-[11px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-50 ${PRIMARY[variant]}`}
              />
            ) : null}
            {secondaryAction ? (
              <NoticeAction
                action={secondaryAction}
                className={`text-[11px] font-medium underline-offset-2 transition hover:underline disabled:cursor-not-allowed disabled:opacity-50 ${SECONDARY[variant]}`}
              />
            ) : null}
          </div>
        ) : null}
      </div>
      {onDismiss ? (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss"
          title="Dismiss"
          className={`-mr-1 shrink-0 rounded p-0.5 transition hover:bg-black/5 dark:hover:bg-white/10 ${BODY[variant]}`}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      ) : null}
    </div>
  );
}
