import type { ReactNode } from "react";
import {
  AppWindow,
  BookOpen,
  Brain,
  Clock,
  FileText,
  GitBranch,
  HelpCircle,
  MessageSquare,
  Pencil,
  Search,
  Settings2,
  Target,
  Terminal,
  Trash2,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import type { AggregatedOperation } from "./trace-types";

const TOOL_ICONS: Record<AggregatedOperation["type"], LucideIcon> = {
  edit: Pencil,
  delete: Trash2,
  read: FileText,
  search: Search,
  shell: Terminal,
  tool: Wrench,
  skill: BookOpen,
  memory: Brain,
  goal: Target,
  question: HelpCircle,
  procedure: Settings2,
  schedule: Clock,
  message: MessageSquare,
  delegate: GitBranch,
  computer: AppWindow,
};

/** Space between two steps. The icon tile is 34px wide with 12px to its text. */
export const TRACE_ITEM_GAP = "0.875rem";

export function ToolCallIcon({ type }: { type: AggregatedOperation["type"] }) {
  const Icon = TOOL_ICONS[type] ?? Wrench;
  return <Icon className="size-4.5 shrink-0" aria-hidden="true" />;
}

export function TraceMarker({ type }: { type: AggregatedOperation["type"] }) {
  return (
    <span className="flex size-8.5 items-center justify-center rounded-xl bg-fill text-mute">
      <ToolCallIcon type={type} />
    </span>
  );
}

export function TraceRow({ marker, children }: { marker: ReactNode; children: ReactNode }) {
  return (
    <div data-trace-row className="relative z-[1] grid min-w-0 grid-cols-[2.125rem_minmax(0,1fr)] items-start gap-x-3">
      <div className="relative z-[1] flex justify-center">{marker}</div>
      <div className="min-h-8.5 min-w-0 pt-1.5">{children}</div>
    </div>
  );
}

export function TraceConnector() {
  return <div className="pointer-events-none absolute top-9.5 bottom-1 left-4 w-0.5 bg-line" aria-hidden="true" />;
}
