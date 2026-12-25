import type { ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Chip } from "@/components/ui/parts";
import { ExpandableOutput } from "./expandable-output";

export const getAvatarColor: (index: number) => string = () => "bg-fill-strong text-ink";

export function getInitials(name: string) {
  return name
    .split(/[-\s]+/)
    .map((w) => w[0]?.toUpperCase() ?? "")
    .join("")
    .slice(0, 2);
}

export type StatusVariant = "active" | "idle" | "offline" | "error";
export type TagVariant = "planning" | "analysis" | "completed" | "default";

export function StatusBadge({ variant, label }: { variant: StatusVariant; label: string }) {
  return <Chip tone={variant === "active" ? "good" : variant === "error" ? "bad" : "neutral"}>{label}</Chip>;
}

export function TagBadge({ variant = "default", label }: { variant?: TagVariant; label: string }) {
  return <Chip tone={variant === "completed" ? "good" : "neutral"}>{label}</Chip>;
}

export function Avatar({
  name,
  colorIndex = 0,
  size = "md",
}: {
  name: string;
  colorIndex?: number;
  size?: "xs" | "sm" | "md" | "lg";
}) {
  const dims = { xs: "size-6 text-label", sm: "size-7 text-label", md: "size-9 text-small", lg: "size-12 text-base" };
  return (
    <div className={`${dims[size]} flex shrink-0 items-center justify-center rounded-xl font-bold ${getAvatarColor(colorIndex)}`}>
      {getInitials(name)}
    </div>
  );
}

/** The one frame for what a tool read, ran or changed: a header line, then the output, folded when long. */
export function ToolPane({
  className = "",
  title,
  meta,
  tone = "default",
  storageKey,
  footer,
  children,
}: {
  className?: string;
  title: ReactNode;
  meta?: ReactNode;
  tone?: "default" | "error";
  /** Stable identity: keeps the output open across virtualized unmounts. */
  storageKey?: string;
  footer?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className={`trace-step-text-sm overflow-hidden rounded-field border border-line bg-soft text-left font-mono text-label leading-relaxed text-ink ${className}`}>
      <div className="px-3 py-2">
        <div className="font-medium break-all">{title}</div>
        {meta ? <div className="break-all text-faint">{meta}</div> : null}
      </div>
      {children ? (
        <ExpandableOutput storageKey={storageKey}>
          <div className={`px-3 pb-2 break-words whitespace-pre-wrap ${tone === "error" ? "text-bad-ink" : ""}`}>{children}</div>
        </ExpandableOutput>
      ) : null}
      {footer ? <div className="px-3 pb-3 font-sans">{footer}</div> : null}
    </div>
  );
}

export function Chevron({ open }: { open: boolean }) {
  const Icon = open ? ChevronDown : ChevronRight;
  return <Icon className="size-4 shrink-0 text-faint" aria-hidden="true" />;
}

/** One step: a sentence, what it came to, and its output below. Without `onToggle` there is nothing to open. */
export function ExpandableRow({
  expanded,
  onToggle,
  header,
  trailing,
  children,
}: {
  expanded: boolean;
  onToggle?: (e: React.MouseEvent) => void;
  header: ReactNode;
  trailing?: ReactNode;
  children?: ReactNode;
}) {
  const line = (
    <>
      <span className="line-clamp-2 min-w-0 flex-1 font-bold break-words">{header}</span>
      {trailing ? <span className="shrink-0 text-small text-faint">{trailing}</span> : null}
    </>
  );
  const className = "trace-step-text flex w-full items-start gap-2 text-left text-sub leading-snug";
  return (
    <div className="animate-in">
      {onToggle ? (
        <button type="button" onClick={onToggle} aria-expanded={expanded} className={className}>
          {line}
          <Chevron open={expanded} />
        </button>
      ) : (
        <div className={className}>{line}</div>
      )}
      {expanded && children ? <div className="mt-2">{children}</div> : null}
    </div>
  );
}

export function RunningFigureIndicator() {
  return (
    <svg
      viewBox="0 0 24 24"
      aria-hidden="true"
      className="h-4 w-4 shrink-0 text-accent-ink"
      fill="none"
      stroke="currentColor"
      strokeLinecap="round"
      strokeLinejoin="round"
      strokeWidth="1.8"
    >
      <circle cx="14" cy="4" r="1.4" fill="currentColor" stroke="none" />
      <line x1="13.5" y1="5.5" x2="11" y2="12">
        <animate attributeName="y2" values="12;11.5;12;11.5;12" dur="0.6s" repeatCount="indefinite" />
      </line>

      <path strokeOpacity="0.4" d="M13 7 L10 9.5">
        <animate attributeName="d"
          values="M13 7 L10 9.5;M13 7 L15.5 9;M13 7 L16 10.5;M13 7 L15.5 9;M13 7 L10 9.5"
          dur="0.6s" repeatCount="indefinite" />
      </path>

      <path d="M13 7 L16 10.5">
        <animate attributeName="d"
          values="M13 7 L16 10.5;M13 7 L11.5 10;M13 7 L10 9.5;M13 7 L11.5 10;M13 7 L16 10.5"
          dur="0.6s" repeatCount="indefinite" />
      </path>

      <path strokeOpacity="0.4" d="M11 12 L8 15 L6.5 16">
        <animate attributeName="d"
          values="M11 12 L8 15 L6.5 16;M11 12 L12 16 L14 19;M11 12 L14.5 15.5 L16.5 18;M11 12 L12 16 L14 19;M11 12 L8 15 L6.5 16"
          dur="0.6s" repeatCount="indefinite" />
      </path>

      <path d="M11 12 L14.5 15.5 L16.5 18">
        <animate attributeName="d"
          values="M11 12 L14.5 15.5 L16.5 18;M11 12 L12 16 L10 19;M11 12 L8 15 L6.5 16;M11 12 L12 16 L10 19;M11 12 L14.5 15.5 L16.5 18"
          dur="0.6s" repeatCount="indefinite" />
      </path>

      <g strokeOpacity="0.25" strokeWidth="1.2">
        <line x1="6" y1="7" x2="3" y2="7.5">
          <animate attributeName="x1" values="6;4;6" dur="0.3s" repeatCount="indefinite" />
          <animate attributeName="x2" values="3;1;3" dur="0.3s" repeatCount="indefinite" />
        </line>
        <line x1="5" y1="10" x2="2.5" y2="10.5">
          <animate attributeName="x1" values="5;3;5" dur="0.3s" repeatCount="indefinite" />
          <animate attributeName="x2" values="2.5;0.5;2.5" dur="0.3s" repeatCount="indefinite" />
        </line>
      </g>
    </svg>
  );
}
