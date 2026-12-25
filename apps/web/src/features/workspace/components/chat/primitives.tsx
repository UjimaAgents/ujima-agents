import type { ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { ExpandableOutput } from "./expandable-output";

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
