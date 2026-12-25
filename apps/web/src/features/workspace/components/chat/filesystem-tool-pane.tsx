import { extractTruncatedJsonString } from "@ujima/shared";
import { looksLikeUnifiedDiff, UnifiedDiffView } from "./unified-diff-view";
import { ToolPane } from "./primitives";

const MAX_BODY_CHARS = 24_384;

function unwrapResultRecord(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.content === "string" ||
    typeof record.body === "string" ||
    typeof record.text === "string" ||
    typeof record.output === "string" ||
    typeof record.diff === "string"
  ) {
    return record;
  }
  const nested = record.result ?? record.data;
  return unwrapResultRecord(nested) ?? record;
}

function extractText(record: Record<string, unknown>): string | undefined {
  const value = record.content ?? record.body ?? record.text ?? record.output ?? record.diff;
  return typeof value === "string" && value.trim() ? value.trimEnd() : undefined;
}

function extractStringField(text: string, field: string): string | undefined {
  const match = text.match(new RegExp(`"${field}"\\s*:\\s*"((?:[^"\\\\]|\\\\.)*)"`));
  if (!match?.[1]) return undefined;
  try {
    return JSON.parse(`"${match[1]}"`) as string;
  } catch {
    return match[1];
  }
}

function looksLikeWrappedResult(text: string): boolean {
  return /"(content|body|text|output|result|data|matches|stdout|stderr|diff)"\s*:/.test(text);
}

function extractFileContent(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return text;
  if (!looksLikeWrappedResult(trimmed)) return text;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    const record = unwrapResultRecord(parsed);
    const content = record ? extractText(record) : undefined;
    return content ?? text;
  } catch {
    return (
      extractStringField(trimmed, "content") ??
      extractStringField(trimmed, "body") ??
      extractStringField(trimmed, "text") ??
      extractStringField(trimmed, "output") ??
      extractStringField(trimmed, "diff") ??
      extractTruncatedJsonString(trimmed, "content") ??
      extractTruncatedJsonString(trimmed, "body") ??
      extractTruncatedJsonString(trimmed, "text") ??
      extractTruncatedJsonString(trimmed, "output") ??
      extractTruncatedJsonString(trimmed, "diff") ??
      text
    );
  }
}

function truncateBody(text: string): string {
  const t = extractFileContent(text).trimEnd();
  if (t.length <= MAX_BODY_CHARS) return t;
  return `${t.slice(0, MAX_BODY_CHARS)}\n\n… (truncated)`;
}

export function FilesystemToolPane({
  className = "",
  action,
  resourcePath,
  meta,
  body,
  bodyTone = "default",
  storageKey,
}: {
  className?: string;
  /** Stable identity — keeps expand/collapse state across virtualized unmounts. */
  storageKey?: string;
  action: "read" | "write";
  resourcePath: string;
  meta?: string;
  body?: string;
  bodyTone?: "default" | "error";
}) {
  const trimmed = body?.trimEnd() ?? "";
  const showBody = action !== "read" && trimmed.length > 0;
  const label = action === "read" ? "Read" : "Change";

  return (
    <ToolPane
      className={className}
      storageKey={storageKey}
      tone={bodyTone}
      title={resourcePath}
      meta={meta ? `${label}, ${meta}` : label}
    >
      {showBody ? looksLikeUnifiedDiff(trimmed) ? <UnifiedDiffView text={trimmed} /> : truncateBody(trimmed) : null}
    </ToolPane>
  );
}
