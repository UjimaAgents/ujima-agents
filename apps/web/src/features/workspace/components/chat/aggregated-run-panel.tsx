import { useState, type Dispatch, type ReactNode, type SetStateAction } from "react";
import type { AggregatedOperation } from "./trace-types";
import { Markdown } from "../markdown";
import { Chip } from "@/components/ui/parts";
import { TerminalPane } from "./terminal-pane";
import { SkillReadPane } from "./skill-read-pane";
import { UnifiedDiffView } from "./unified-diff-view";
import { ExpandableOutput } from "./expandable-output";
import { Chevron, ExpandableRow, ToolPane } from "./primitives";
import { computerTitle, isTestCommand, messageTitle, summarizeSteps } from "./step-words";
import { TRACE_ITEM_GAP, TraceConnector, TraceMarker, TraceRow } from "./trace-layout";

function DiffStat({ additions, deletions }: { additions: number; deletions: number }) {
  if (!additions && !deletions) return null;
  return (
    <span className="shrink-0 font-bold tabular-nums">
      {additions ? <span className="text-good-ink">+{additions}</span> : null}{" "}
      {deletions ? <span className="text-bad-ink">-{deletions}</span> : null}
    </span>
  );
}

interface DetailItem {
  key: string;
  val: string;
}

interface DetailSection {
  title?: string;
  items?: DetailItem[];
  listItems?: string[];
  content?: string;
}

function keyValue(line: string): DetailItem | null {
  const colon = line.indexOf(":");
  const key = line.slice(0, colon).trim();
  return colon > 0 && key && key.length < 40 ? { key, val: line.slice(colon + 1).trim() } : null;
}

/** Splits a tool's text into parts ("Arguments:", "Result:") of key and value lines, lists or plain text. */
function parseDetail(detail: string): DetailSection[] {
  return detail
    .split(/\n\n+/)
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      let lines = part.split("\n");
      const first = lines[0].trim();
      const title = first.endsWith(":") && lines.length > 1 ? first.slice(0, -1).trim() : undefined;
      if (title !== undefined) lines = lines.slice(1);
      const items = lines.map(keyValue);
      if (items.every((item) => item !== null)) return { title, items };
      if (lines.every((line) => line.trim().startsWith("-"))) {
        return { title, listItems: lines.map((line) => line.trim().replace(/^-\s*/, "")) };
      }
      // A single "Query: something" whose value runs over more lines.
      const colon = part.indexOf(":");
      if (title === undefined && colon > 0 && colon < 40 && !part.slice(0, colon).includes("\n")) {
        return { items: [{ key: part.slice(0, colon).trim(), val: part.slice(colon + 1).trim() }] };
      }
      return { title, content: lines.join("\n").trim() };
    });
}

const TARGET_KEYS = ["task", "key", "procedure", "query", "name", "prompt", "message", "command", "commandline", "cmd"];

/** Takes the target and the status out of the detail, so the header can say them. */
function splitDetail(detail: string) {
  let target: string | undefined;
  let status: string | undefined;
  const sections = parseDetail(detail).flatMap((section) => {
    if (!section.items) return [section];
    const items = [...section.items];
    const take = (keys: string[]) => {
      const index = items.findIndex((item) => keys.includes(item.key.toLowerCase()));
      return index < 0 ? undefined : items.splice(index, 1)[0].val;
    };
    target = take(TARGET_KEYS) ?? target;
    status = take(["status"]) ?? status;
    return items.length ? [{ ...section, items }] : [];
  });
  return { sections, target, status };
}

const STATUS_TONES: Record<string, "good" | "bad"> = {
  completed: "good",
  success: "good",
  done: "good",
  ok: "good",
  true: "good",
  failed: "bad",
  error: "bad",
  cancelled: "bad",
};

function sentenceCase(value: string): string {
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function StatusChip({ status }: { status: string }) {
  return (
    <Chip tone={STATUS_TONES[status.toLowerCase()] ?? "neutral"}>{sentenceCase(status.replace(/[_-]/g, " "))}</Chip>
  );
}

function DetailValue({ name, value }: { name: string; value: string }) {
  const change = value.split("->").map((part) => part.trim());
  if (change.length === 2 && change[0] && change[1]) {
    return (
      <span className="inline-flex items-center gap-1.5">
        <StatusChip status={change[0]} />
        <span className="text-faint">→</span>
        <StatusChip status={change[1]} />
      </span>
    );
  }
  if (/status|state/i.test(name) || /^(true|false|in_progress|completed|failed|success|running|pending)$/i.test(value)) {
    return <StatusChip status={value} />;
  }
  return <code className="rounded-lg bg-fill px-1.5 py-0.5 font-mono text-label break-all">{value}</code>;
}

export function TraceMarkdown({ content, tone = "text-mute" }: { content: string; tone?: string }) {
  return <Markdown content={content} className={`trace-step-text ${tone}`} />;
}

function PrettyToolDetail({ sections }: { sections: DetailSection[] }) {
  if (sections.length === 0) return null;

  return (
    <div className="space-y-2 select-text">
      {sections.map(({ title, items, listItems, content }, index) => (
        <div key={index} className="space-y-1.5">
          {title && !/^(arguments|result|recalled|input|output)$/i.test(title) ? (
            <p className="text-label font-bold text-mute">{title}</p>
          ) : null}
          {items ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {items.map(({ key, val }, itemIndex) =>
                val.length > 50 || val.includes("\n") ? (
                  <ToolPane key={itemIndex} className="w-full" title={key}>
                    {val}
                  </ToolPane>
                ) : (
                  <DetailValue key={itemIndex} name={key} value={val} />
                ),
              )}
            </div>
          ) : null}
          {listItems ? (
            <ul className="list-disc space-y-1 pl-5">
              {listItems.map((item, itemIndex) => (
                <li key={itemIndex}>
                  <TraceMarkdown content={item} />
                </li>
              ))}
            </ul>
          ) : null}
          {content ? <TraceMarkdown content={content} /> : null}
        </div>
      ))}
    </div>
  );
}

function recordValue(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : undefined;
}

function records(value: unknown): Record<string, unknown>[] | undefined {
  return Array.isArray(value)
    ? value.map(recordValue).filter((item): item is Record<string, unknown> => Boolean(item))
    : undefined;
}

function stringValue(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

function isUuidLike(value: string | undefined): boolean {
  if (!value) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());
}

function cleanMessageMeta(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed || isUuidLike(trimmed)) return undefined;
  return trimmed;
}

function normalizeToolInput(op: AggregatedOperation): Record<string, unknown> | undefined {
  const input = recordValue(op.toolInput);
  const nested = recordValue(input?.input);
  return nested ?? input;
}

interface Step {
  /** Present tense while it runs: "Reads vat.js". */
  title: string;
  trailing?: ReactNode;
  body?: ReactNode;
}

function baseName(path = ""): string {
  return path.replace(/[\\/]+$/, "").split(/[\\/]/).pop() || path;
}

function clip(value: string): string {
  return value.length > 40 ? `${value.slice(0, 40)}…` : value;
}

function Body({ children }: { children: ReactNode }) {
  return <div className="trace-step-text space-y-2 text-sub leading-relaxed text-mute">{children}</div>;
}

function statusChip(status: string | undefined): ReactNode {
  return status ? <StatusChip status={status} /> : null;
}

const FAILED = <span className="font-bold text-bad-ink">Failed</span>;

function delegateStep(op: AggregatedOperation): Step {
  const input = normalizeToolInput(op) ?? {};
  const rawResult = recordValue(op.toolResult) ?? {};
  const result = recordValue(rawResult.result) ?? rawResult;
  const action = stringValue(input.action) ?? "start";
  const inputItems = records(input.tasks) ?? records(input.delegates) ?? [input];
  const resultItems =
    records(result.details) ?? records(result.results) ?? (Object.keys(result).length > 0 ? [result] : []);
  const itemCount = Math.max(inputItems.length, resultItems.length, 1);
  const items = Array.from({ length: itemCount }, (_, index) => {
    const task = inputItems[index] ?? inputItems[0] ?? {};
    const outcome = resultItems.find((item) => item.delegate_index === index) ?? resultItems[index] ?? {};
    return {
      target: stringValue(task.target) ?? stringValue(task.to) ?? stringValue(outcome.agent),
      task: stringValue(task.task) ?? stringValue(task.message),
      mode: stringValue(task.mode) ?? stringValue(task.kind),
      status: stringValue(outcome.status),
      reply: stringValue(outcome.reply_content),
    };
  });
  const target = itemCount === 1 ? items[0]?.target : undefined;
  const titles: Record<string, string> = {
    start: target ? `Delegated to ${target}` : `Delegated ${itemCount} tasks`,
    status: "Checked the delegated work",
    join: "Waited for delegated work",
    wait: "Waited for delegated work",
    read: "Read delegated work",
    stop: "Stopped delegated work",
    send: "Messaged the delegate",
  };

  return {
    title: titles[action === "spawn" || action === "start_many" ? "start" : action] ?? "Updated delegated work",
    trailing: statusChip(stringValue(result.status) ?? (op.status === "success" ? "completed" : op.status)),
    body: (
      <Body>
        {items.map((item, index) => (
          <div key={index} className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate font-bold text-ink">{item.target ?? `Task ${index + 1}`}</span>
              {item.mode ? <span className="shrink-0 text-label text-faint">{item.mode}</span> : null}
              {item.status ? <span className="ml-auto shrink-0">{statusChip(item.status)}</span> : null}
            </div>
            {item.task ? <p className="whitespace-pre-wrap">{item.task}</p> : null}
            {item.reply ? <p className="whitespace-pre-wrap text-faint">{item.reply}</p> : null}
          </div>
        ))}
        {items.every((item) => !item.task && !item.reply) && op.detail ? (
          <PrettyToolDetail sections={splitDetail(op.detail).sections} />
        ) : null}
      </Body>
    ),
  };
}

function goalStep(op: AggregatedOperation): Step {
  const input = normalizeToolInput(op) ?? {};
  const rawResult = recordValue(op.toolResult) ?? {};
  const result = recordValue(rawResult.result) ?? rawResult;
  const goal = recordValue(result.goal) ?? {};
  const action = stringValue(input.action) ?? "";
  const title = stringValue(input.title) ?? stringValue(goal.title);
  const tasks = records(input.tasks) ?? records(result.tasks) ?? [];
  const plan = stringValue(input.plan_markdown) ?? stringValue(input.description) ?? stringValue(goal.description);
  const verb =
    op.toolName === "goal.start"
      ? "Started"
      : { create: "Created", start: "Resumed", resume: "Resumed", pause: "Paused", stop: "Stopped" }[action] ?? "Updated";
  const noun = op.toolName === "goal.task.update" ? "goal task" : "goal";

  return {
    title: title ? `${verb} ${noun} ${title}` : `${verb} ${noun}`,
    trailing: statusChip(
      stringValue(goal.status) ?? stringValue(result.status) ?? (op.status === "success" ? undefined : op.status),
    ),
    body: (
      <Body>
        {plan ? <p className="line-clamp-4 whitespace-pre-wrap">{plan}</p> : null}
        {tasks.map((task, index) => {
          const assignee = stringValue(task.assignee_id) ?? stringValue(task.assigneeId);
          return (
            <div key={index} className="flex min-w-0 items-center gap-2">
              <span className="truncate text-ink">{stringValue(task.title) ?? `Task ${index + 1}`}</span>
              {assignee ? <span className="shrink-0 text-label text-faint">{assignee}</span> : null}
              <span className="ml-auto shrink-0">{statusChip(stringValue(task.status))}</span>
            </div>
          );
        })}
        {!plan && tasks.length === 0 && op.detail ? <PrettyToolDetail sections={splitDetail(op.detail).sections} /> : null}
      </Body>
    ),
  };
}

function questionStep(op: AggregatedOperation): Step {
  const input = normalizeToolInput(op) ?? {};
  const question = stringValue(input.question_text) ?? stringValue(input.questionText);
  const options = Array.isArray(input.options)
    ? input.options.filter((option): option is string => typeof option === "string" && option.trim().length > 0)
    : [];

  return {
    title: op.status === "running" ? "Asks a question" : "Asked a question",
    trailing: statusChip(
      stringValue(recordValue(op.toolResult)?.status) ?? (op.status === "success" ? undefined : op.status),
    ),
    body: (
      <Body>
        {question ? <p className="whitespace-pre-wrap text-ink">{question}</p> : null}
        {options.length > 0 ? (
          <ol className="list-decimal space-y-1 pl-5">
            {options.map((option, index) => {
              const label = option.replace(/\s*\(Recommended\)\s*$/i, "");
              return (
                <li key={index} className="whitespace-pre-wrap">
                  {label}
                  {label !== option ? <span className="ml-2 text-label font-bold text-faint">Recommended</span> : null}
                </li>
              );
            })}
          </ol>
        ) : null}
      </Body>
    ),
  };
}

const TARGET_LABELS: Record<string, string> = {
  "channel.dm": "Recipient",
  "channel.post": "Channel",
  "channel.reply": "Reply",
  "memory.recall": "Query",
};

function memoryEntries(result: Record<string, unknown> | undefined): string[] {
  return (records(result?.entries) ?? [])
    .map((entry) => stringValue(entry.value) ?? stringValue(entry.content))
    .filter((value): value is string => Boolean(value));
}

/** Messages and memory. */
function messageStep(op: AggregatedOperation): Step {
  const input = normalizeToolInput(op);
  const result = recordValue(op.toolResult);
  const tool = op.toolName ?? "";
  const isMemory = tool.startsWith("memory.");
  const recall = tool === "memory.recall";
  const target = isMemory
    ? stringValue(input?.query) ?? stringValue(input?.key_prefix) ?? stringValue(input?.key)
    : cleanMessageMeta(stringValue(input?.member_id)) ??
      cleanMessageMeta(stringValue(input?.channel_id)) ??
      cleanMessageMeta(stringValue(input?.message_id));
  const text = recall
    ? undefined
    : ["message", "content", "text", "body", "value", "note", "reason"]
        .map((key) => stringValue(input?.[key]))
        .find(Boolean) ??
      stringValue(result?.message) ??
      stringValue(result?.error);
  const recalled = recall ? memoryEntries(result) : [];
  const label = TARGET_LABELS[tool] ?? (isMemory ? "Key" : "Target");

  return {
    title: messageTitle(op) ?? (tool || "Tool"),
    trailing: op.status === "success" ? null : statusChip(op.status),
    body:
      target || text || recall ? (
        <Body>
          {target ? (
            <p className="text-faint">
              {label}: {target}
            </p>
          ) : null}
          {text ? <p className="whitespace-pre-wrap">{text}</p> : null}
          {recalled.map((item, index) => (
            <p key={index}>{item}</p>
          ))}
          {recall && recalled.length === 0 ? <p className="text-faint">No matching memories found.</p> : null}
        </Body>
      ) : null,
  };
}

/** Procedures, schedules and every other tool: the header comes from the tool's text. */
function otherStep(op: AggregatedOperation): Step {
  const tool = (op.toolName ?? op.type).toLowerCase();
  const { sections, target, status } = splitDetail(op.detail ?? "");
  let title: string;
  if (op.type === "procedure") {
    const verb = tool.includes("add") ? "Added" : tool.includes("remove") ? "Removed" : tool.includes("view") ? "Viewed" : "Updated";
    title = `${verb} ${target ? clip(target) : "a procedure"}`;
  } else if (op.type === "schedule") {
    title = `Updated ${target ? clip(target) : "the schedule"}`;
  } else {
    const name = tool.split(".").pop() ?? tool;
    title = target ? `${sentenceCase(name)} ${clip(target)}` : `Used ${name}`;
  }
  return {
    title,
    trailing: statusChip(status) ?? (op.status === "failed" ? FAILED : null),
    body: sections.length ? (
      <Body>
        <PrettyToolDetail sections={sections} />
      </Body>
    ) : null,
  };
}

export function describeStep(op: AggregatedOperation): Step {
  const running = op.status === "running";
  const failed = op.status === "failed" ? FAILED : null;
  const name = baseName(op.file);
  switch (op.type) {
    case "edit":
    case "delete":
      return {
        title: `${op.type === "delete" ? (running ? "Deletes" : "Deleted") : running ? "Edits" : "Edited"} ${name}`,
        trailing: failed ?? <DiffStat additions={op.additions} deletions={op.deletions} />,
        body: op.body ? (
          <ExpandableOutput storageKey={`op:${op.id}:diff`}>
            <p className="pb-1 font-mono text-label break-all text-faint">{op.file}</p>
            <UnifiedDiffView text={op.body} />
          </ExpandableOutput>
        ) : null,
      };
    case "read":
      return {
        title: `${running ? "Reads" : "Read"} ${name}`,
        trailing: failed ?? (op.lines ? `lines ${op.lines}` : null),
        body: op.body ? (
          <ToolPane title={op.file} storageKey={`op:${op.id}:read`}>
            {op.body}
          </ToolPane>
        ) : null,
      };
    case "search":
      return {
        title: `${running ? "Searches" : "Searched"} for ${op.query}${op.file ? ` in ${name}` : ""}`,
        trailing: failed,
      };
    case "shell":
      return {
        title: `${running ? "Runs" : "Ran"} ${isTestCommand(op.command) ? "the tests" : op.command?.trim() || "a command"}`,
        trailing: failed,
        body: op.terminal ? <TerminalPane {...op.terminal} storageKey={`op:${op.id}:shell`} /> : null,
      };
    case "skill":
      return { title: `${running ? "Reads" : "Read"} skill ${op.skillRead?.skillName ?? ""}` };
    case "computer": {
      const { content, error } = (op.toolResult ?? {}) as { content?: string; error?: string };
      // The rest of the text is for the model.
      const text = error ?? content?.match(/<app_window>\n([\s\S]*?)\n?<\/app_window>/)?.[1] ?? content;
      return {
        title: computerTitle(op),
        trailing: failed,
        body: text ? (
          <ToolPane title={String(op.toolInput?.app ?? "Result")} storageKey={`op:${op.id}:computer`}>
            {text}
          </ToolPane>
        ) : null,
      };
    }
    case "memory":
    case "message":
      return messageStep(op);
    case "delegate":
      return delegateStep(op);
    case "goal":
      return goalStep(op);
    case "question":
      return questionStep(op);
    default:
      return otherStep(op);
  }
}

/** A memory or message step that stands alone, outside a run's list. */
export function SemanticToolPane({ op }: { op: AggregatedOperation }) {
  const step = messageStep(op);
  return (
    <ExpandableRow expanded header={step.title} trailing={step.trailing}>
      {step.body}
    </ExpandableRow>
  );
}

/** The folded line. With `now`, it says what the agent does while it works. */
export function StepsLine({
  operations,
  actorName,
  open,
  onToggle,
  now = false,
}: {
  operations: AggregatedOperation[];
  actorName?: string;
  now?: boolean;
  open: boolean;
  onToggle: () => void;
}) {
  const current = now ? operations.findLast((op) => op.status === "running") : undefined;
  const { text, failed } = summarizeSteps(operations);
  const words = current ? describeStep(current).title : text;

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      className="trace-step-text flex max-w-full items-center gap-1.5 text-left text-sub leading-snug text-mute hover:text-ink"
    >
      <span className="min-w-0 break-words">
        {actorName ? <span className="font-bold text-ink">{actorName} </span> : null}
        {actorName ? words.charAt(0).toLowerCase() + words.slice(1) : words}
        {failed ? (
          <>
            , <span className="font-bold text-bad-ink">{failed} failed</span>
          </>
        ) : null}
      </span>
      {open ? null : (
        <DiffStat
          additions={operations.reduce((sum, op) => sum + op.additions, 0)}
          deletions={operations.reduce((sum, op) => sum + op.deletions, 0)}
        />
      )}
      <Chevron open={open} />
    </button>
  );
}

/** The steps with their output folded below. */
export function StepList({
  operations,
  autoOpen = false,
  expandedState: [expanded, setExpanded],
}: {
  operations: AggregatedOperation[];
  autoOpen?: boolean;
  /** Held by the caller, so it outlives a closed list. */
  expandedState: [Record<string, boolean>, Dispatch<SetStateAction<Record<string, boolean>>>];
}) {
  const toggle = (id: string, open: boolean) => (e: React.MouseEvent) => {
    e.stopPropagation();
    setExpanded((prev) => ({ ...prev, [id]: !open }));
  };

  return operations.map((op, index) => {
    const last = index === operations.length - 1;
    const open = expanded[op.id] ?? (autoOpen && (op.status === "running" || last));
    const step = op.type === "skill" && op.skillRead ? null : describeStep(op);
    return (
      <div key={op.id} className="relative" style={{ paddingBottom: last ? 0 : TRACE_ITEM_GAP }}>
        <TraceRow marker={<TraceMarker type={op.type} />}>
          {step ? (
            <ExpandableRow
              expanded={open}
              onToggle={step.body ? toggle(op.id, open) : undefined}
              header={step.title}
              trailing={step.trailing}
            >
              {step.body}
            </ExpandableRow>
          ) : (
            <SkillReadPane {...op.skillRead!} status={op.status} />
          )}
        </TraceRow>
        {last ? null : <TraceConnector />}
      </div>
    );
  });
}

export function AggregatedRunPanel({
  operations,
  actorName,
  autoOpen = false,
}: {
  operations: AggregatedOperation[];
  actorName?: string;
  autoOpen?: boolean;
}) {
  const [isOpen, setIsOpen] = useState<boolean | undefined>();
  const expandedState = useState<Record<string, boolean>>({});
  const panelOpen = isOpen ?? autoOpen;

  return (
    <div className={`min-w-0 ${panelOpen ? "w-full basis-full" : ""}`}>
      <StepsLine now operations={operations} actorName={actorName} open={panelOpen} onToggle={() => setIsOpen(!panelOpen)} />
      {panelOpen ? (
        // Inside a step row the list reaches back under the parent's icon.
        <div className="mt-3.5 animate-in in-data-trace-row:-ml-11.5">
          <StepList operations={operations} autoOpen={autoOpen} expandedState={expandedState} />
        </div>
      ) : null}
    </div>
  );
}
