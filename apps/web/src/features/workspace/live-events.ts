"use client";

import { useEffect, useState } from "react";
import { SocketEventNames, type SocketEventName } from "@ujima/shared/browser";
import { clientApiUrl } from "@/lib/client-api";
import { parseStreamEnvelope } from "./conversation-transport";

const LIVE_EVENT = "ujima:workspace-live-event";
const RECONNECT_EVENT = "ujima:workspace-reconnect";
const RETRY_MS = 3_000;

export interface WorkspaceLiveEventDetail {
  event: SocketEventName;
  payload: unknown;
}

export function isRunEvent(event: SocketEventName): boolean {
  return (
    event === SocketEventNames.runStarted ||
    event === SocketEventNames.runUpdated ||
    event === SocketEventNames.runCompleted
  );
}

export function subscribeWorkspaceLiveEvents(
  listener: (detail: WorkspaceLiveEventDetail) => void,
): () => void {
  const handleEvent = (event: Event) => {
    const detail = (event as CustomEvent<WorkspaceLiveEventDetail>).detail;
    if (detail) listener(detail);
  };
  window.addEventListener(LIVE_EVENT, handleEvent);
  return () => window.removeEventListener(LIVE_EVENT, handleEvent);
}

/** Runs after the stream comes back. Events sent while it was down are lost, so reload. */
export function subscribeWorkspaceReconnect(listener: () => void): () => void {
  window.addEventListener(RECONNECT_EVENT, listener);
  return () => window.removeEventListener(RECONNECT_EVENT, listener);
}

/** Opens the organization's event stream and republishes it to this page's subscribers. */
export function openWorkspaceLiveStream(
  organizationId: string,
  onProblem: (problem: string | null) => void,
): () => void {
  let source: EventSource;
  let retryTimer: number | undefined;
  let seenReady = false;

  const connect = () => {
    source = new EventSource(
      clientApiUrl(`/api/notifications/stream?organizationId=${encodeURIComponent(organizationId)}`),
    );
    source.onerror = () => {
      // The browser retries by itself unless the stream closed for good.
      if (source.readyState !== EventSource.CLOSED) return;
      onProblem("Live notifications disconnected. Retrying…");
      window.clearTimeout(retryTimer);
      retryTimer = window.setTimeout(connect, RETRY_MS);
    };
    source.onmessage = (message) => {
      const envelope = parseStreamEnvelope(message.data);
      if (envelope?.type === "ready") {
        onProblem(null);
        if (seenReady) window.dispatchEvent(new Event(RECONNECT_EVENT));
        seenReady = true;
      } else if (envelope?.type === "error") {
        console.warn("[notifications] server stream error", envelope.message);
        onProblem(envelope.message || "Live notifications are unavailable.");
      } else if (envelope?.type === "socket") {
        window.dispatchEvent(
          new CustomEvent<WorkspaceLiveEventDetail>(LIVE_EVENT, {
            detail: { event: envelope.event, payload: envelope.payload },
          }),
        );
      }
    };
  };
  connect();

  return () => {
    window.clearTimeout(retryTimer);
    source.close();
  };
}

/**
 * Keeps one event stream open for the page. Mount it once per page: components
 * below it listen with `subscribeWorkspaceLiveEvents`.
 */
export function useWorkspaceLiveStream(organizationId: string | undefined): string | null {
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(
    () => (organizationId ? openWorkspaceLiveStream(organizationId, setProblem) : undefined),
    [organizationId],
  );
  return problem;
}
