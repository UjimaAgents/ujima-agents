import { capText } from "./capped-text.js";

function toObject(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  return value as Record<string, unknown>;
}

/**
 * The part of a connector result that a model can use. A page snapshot or an image can be
 * megabytes, so long text is cut and file bytes are left out. The stored result stays whole.
 */
export function capConnectorOutput(output: unknown): unknown {
  const record = toObject(output);
  if (!record || !Array.isArray(record.result)) return output;
  const longTexts = record.result.filter((part) => {
    const { text, resource } = toObject(part) ?? {};
    return String(text ?? toObject(resource)?.text ?? '').length > 1_000;
  }).length;
  return { ...record, result: record.result.map((part) => capContentPart(part, longTexts || 1)) };
}

/** `share` is how many long texts divide the space of this result. */
function capContentPart(part: unknown, share: number): unknown {
  const record = toObject(part);
  if (!record) return part;
  return Object.fromEntries(
    Object.entries(record).map(([key, value]) => {
      if (key === 'text' && typeof value === 'string') {
        return [key, capText(value, 'To see them, call the tool again for a smaller part.', share)];
      }
      if ((key === 'data' || key === 'blob') && typeof value === 'string' && value.length > 1_000) {
        return [key, `[${value.length} characters of file data, not shown]`];
      }
      return [key, key === 'resource' || key === 'source' ? capContentPart(value, share) : value];
    }),
  );
}

export function wrapAttachmentCapture(
  output: unknown,
  attachmentRefs: string[],
): Record<string, unknown> {
  const wrapped: Record<string, unknown> =
    output && typeof output === 'object' && !Array.isArray(output)
      ? { ...(output as Record<string, unknown>) }
      : { value: output };
  wrapped.attachment_refs = attachmentRefs;
  wrapped._attachment_capture_note =
    `${attachmentRefs.length} attachment(s) from this tool result ` +
    `have been captured and are ready to attach to a chat message. ` +
    `Use the refs in \`attachment_refs\` with channel.reply ` +
    `via { refType: "tool_call", value: "<ref>" }. ` +
    `Do NOT save these bytes to disk first.`;
  return wrapped;
}
