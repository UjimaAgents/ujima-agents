import { shellInvocationDisplayLine } from "@ujima/shared/browser";
import type { ApprovalCardData } from "./components/chat/approval-card";

export type ApprovalResolution = "allow_once" | "allow_always" | "allow_family" | "reject";

/** A label split so the concrete scope (command, file, tool) can render as code. */
export interface ScopedLabel {
  before: string;
  code?: string;
  after?: string;
}

export function scopedLabelText(label: ScopedLabel): string {
  return `${label.before}${label.code ? `\`${label.code}\`` : ""}${label.after ?? ""}`;
}

const MAX_CODE_LENGTH = 48;

function clip(value: string): string {
  const single = value.replace(/\s+/g, " ").trim();
  return single.length > MAX_CODE_LENGTH ? `${single.slice(0, MAX_CODE_LENGTH - 1)}…` : single;
}

function baseName(path: string): string {
  const trimmed = path.replace(/[\\/]+$/, "");
  const parts = trimmed.split(/[\\/]/);
  return parts[parts.length - 1] || trimmed || path;
}

type ScopeSource = Pick<ApprovalCardData, "shellScope" | "filesystemScope" | "connectorScope" | "computerScope">;

/**
 * Button labels that name exactly what each grant covers. Mirrors the
 * grant canonicalisation in `@ujima/shared` approval-scope:
 * - shell: always = same command + args in this directory; family = same
 *   program with any args in this directory.
 * - filesystem: always = this exact read/write; family = any read/write of
 *   this path.
 * - connector: always = this tool with the same arguments; family = this
 *   tool for the rest of the current run (session grant, not persistent).
 */
export function approvalOptionLabels(data: ScopeSource): Record<ApprovalResolution, ScopedLabel> {
  const once: ScopedLabel = { before: "Allow once" };
  const reject: ScopedLabel = { before: "Reject" };

  if (data.computerScope) {
    const { kind, name } = data.computerScope;
    return {
      allow_once: { before: kind === "press" ? "Yes, press it" : "Allow for this task" },
      allow_always: { before: `Always allow ${name}` },
      allow_family: { before: "Allow for this task" },
      reject: kind === "press" ? { before: "No" } : reject,
    };
  }

  if (data.shellScope) {
    const dir = baseName(data.shellScope.cwd);
    const program = data.shellScope.command.trim();
    return {
      allow_once: once,
      allow_always: {
        before: "Always allow ",
        code: clip(shellInvocationDisplayLine(data.shellScope)),
        after: ` in ${dir}`,
      },
      allow_family: { before: "Always allow all ", code: clip(program), after: ` commands in ${dir}` },
      reject,
    };
  }

  if (data.filesystemScope) {
    const file = clip(baseName(data.filesystemScope.resourcePath));
    const isWrite = data.filesystemScope.action === "write";
    return {
      allow_once: once,
      allow_always: isWrite
        ? { before: "Always allow this exact edit to ", code: file }
        : { before: "Always allow this read of ", code: file },
      allow_family: isWrite
        ? { before: "Always allow any edit to ", code: file }
        : { before: "Always allow reading ", code: file },
      reject,
    };
  }

  if (data.connectorScope) {
    const tool = clip(data.connectorScope.toolName);
    return {
      allow_once: once,
      allow_always: { before: "Always allow ", code: tool, after: " with these arguments" },
      allow_family: { before: "Allow ", code: tool, after: " for the rest of this run" },
      reject,
    };
  }

  return {
    allow_once: once,
    allow_always: { before: "Always allow this exact action" },
    allow_family: { before: "Always allow actions of this type" },
    reject,
  };
}

/** Whether the resolution leaves a standing grant (shown in Settings → Policies). */
export function isPersistentGrant(resolution: ApprovalResolution, data: ScopeSource): boolean {
  if (resolution === "allow_always") return true;
  return resolution === "allow_family" && !data.connectorScope && !data.computerScope;
}
