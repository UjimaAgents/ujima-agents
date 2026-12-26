import { AlertTriangle, Info, X, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { withSettingsLinks } from "@/features/settings/shared/settings-links";
import { IconButton } from "./button";

/** What happened, what to do next (`actions`), and how to close it. Use `kind="bad"` only for a failure. */
export function Notice({
  kind = "info",
  icon: Icon = kind === "bad" ? AlertTriangle : Info,
  leading,
  title,
  body,
  actions,
  onDismiss,
  className = "",
}: {
  kind?: "info" | "bad";
  icon?: LucideIcon;
  /** Replaces the icon, for example with an agent face. */
  leading?: ReactNode;
  title: ReactNode;
  body?: ReactNode;
  actions?: ReactNode;
  onDismiss?: () => void;
  className?: string;
}) {
  const bad = kind === "bad";
  return (
    <div
      role={bad ? "alert" : "status"}
      className={`flex flex-wrap items-center gap-x-3.5 gap-y-2.5 rounded-3xl px-4.5 py-3.25 ${bad ? "bg-bad" : "bg-fill"} ${className}`}
    >
      {leading ?? <Icon className={`size-5.5 shrink-0 ${bad ? "text-bad-ink" : "text-mute"}`} aria-hidden="true" />}
      <div className="min-w-0 flex-[1_1_220px] leading-[22px] break-words">
        <p className={`font-extrabold ${bad ? "text-bad-ink" : ""}`}>{withSettingsLinks(title)}</p>
        {body ? <div className={`text-sub ${bad ? "" : "text-mute"}`}>{withSettingsLinks(body)}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      {onDismiss ? (
        <IconButton label="Dismiss" size="sm" onClick={onDismiss}>
          <X />
        </IconButton>
      ) : null}
    </div>
  );
}
