export interface OpenAIResponsesRequestBody extends Record<string, unknown> {
  stream?: unknown;
  background?: unknown;
}

export interface OpenAIResponsesStreamEvent extends Record<string, unknown> {
  type?: string;
}

export function shouldUseOpenAIResponsesSocket(
  request: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1],
): { url: URL; body: OpenAIResponsesRequestBody } | null {
  const url = new URL(request instanceof Request ? request.url : String(request));
  if (init?.method !== 'POST' || !url.pathname.endsWith('/responses')) return null;
  if (typeof init.body !== 'string') return null;
  const body = safeParseOpenAIResponsesBody(init.body);
  if (!body || body.stream !== true) return null;
  return { url, body };
}

export function stripOpenAIResponsesTransportFields(body: OpenAIResponsesRequestBody): Record<string, unknown> {
  const { stream: _stream, background: _background, ...payload } = body;
  return payload;
}

export function parseOpenAIResponsesEvent(text: string): OpenAIResponsesStreamEvent | null {
  try {
    const value = JSON.parse(text) as OpenAIResponsesStreamEvent;
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}

const TERMINAL_EVENTS = new Set([
  'response.completed',
  'response.done',
  'response.incomplete',
  'response.failed',
  'error',
]);

/** The last event of a response, successful or not. */
export function isOpenAIResponsesTerminalEvent(event: OpenAIResponsesStreamEvent): boolean {
  return TERMINAL_EVENTS.has(event.type ?? '');
}

/**
 * The server's own words for a failure, from an error body or a failed stream
 * event. Codex and the proxies in front of it don't agree on the shape.
 */
export function openAIResponsesErrorMessage(value: unknown): string | undefined {
  if (typeof value === 'string') return value.trim() || undefined;
  if (!value || typeof value !== 'object') return undefined;
  const record = value as Record<string, unknown>;
  const reason = ['error', 'response', 'message', 'detail', 'title']
    .map((key) => openAIResponsesErrorMessage(record[key]))
    .find(Boolean);
  const reset = resetText(record);
  const text = reset ? [reason?.replace(/\.$/, ''), reset].filter(Boolean).join('. ') : reason;
  if (typeof record.code !== 'string') return text;
  return text ? `${record.code}: ${text}` : record.code;
}

/** When a used up plan works again, in the time of this computer. */
function resetText({ resets_at: at, resets_in_seconds: seconds }: Record<string, unknown>): string | undefined {
  const resetsAt = typeof at === 'number' ? at * 1000 : typeof seconds === 'number' ? Date.now() + seconds * 1000 : NaN;
  if (Number.isNaN(resetsAt)) return undefined;
  const time = new Date(resetsAt).toLocaleString('en', { month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  return `It resets on ${time}`;
}

function safeParseOpenAIResponsesBody(body: string): OpenAIResponsesRequestBody | null {
  try {
    const value = JSON.parse(body) as OpenAIResponsesRequestBody;
    return value && typeof value === 'object' ? value : null;
  } catch {
    return null;
  }
}
