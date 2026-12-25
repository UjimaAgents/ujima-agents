/**
 * Live state of the conversation's event stream (SSE).
 *
 * - connecting: first connection attempt, nothing to show yet.
 * - connected: stream open.
 * - reconnecting: the browser lost the stream and is retrying on its own.
 * - offline: the stream closed for good; only a manual reconnect recovers it.
 */
export type StreamConnection = "connecting" | "connected" | "reconnecting" | "offline";

/** `EventSource.CLOSED` — inlined so this module stays testable outside a browser. */
const EVENT_SOURCE_CLOSED = 2;

export function connectionAfterStreamError(readyState: number): StreamConnection {
  return readyState === EVENT_SOURCE_CLOSED ? "offline" : "reconnecting";
}

/**
 * Messages are POSTed directly and are not queued while offline, so the
 * composer blocks sending instead of promising a delivery it can't make.
 */
export const OFFLINE_SEND_BLOCKED = "Offline — reconnect to send";

export function sendBlockedReason(connection: StreamConnection): string | undefined {
  return connection === "offline" ? OFFLINE_SEND_BLOCKED : undefined;
}

export interface ConnectionNoticeCopy {
  variant: "warning" | "error";
  title: string;
  body: string;
}

export function connectionNotice(connection: StreamConnection): ConnectionNoticeCopy | undefined {
  if (connection === "reconnecting") {
    return {
      variant: "warning",
      title: "Reconnecting…",
      body: "New replies will appear once Ujima is back. Your draft is kept.",
    };
  }
  if (connection === "offline") {
    return {
      variant: "error",
      title: OFFLINE_SEND_BLOCKED,
      body: "Lost the connection to Ujima. Your draft is kept. Check that Ujima is running, then reconnect.",
    };
  }
  return undefined;
}

/** Header status for a conversation, given the stream state. */
export function connectionStatusOverride(
  connection: StreamConnection,
): { variant: "idle" | "error"; label: string } | undefined {
  if (connection === "reconnecting") return { variant: "idle", label: "Reconnecting…" };
  if (connection === "offline") return { variant: "error", label: "Offline" };
  return undefined;
}
