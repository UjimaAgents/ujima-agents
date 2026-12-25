"use client";

import { useEffect, useState } from "react";
import { SocketEventNames, type SocketEventName } from "@ujima/shared/browser";
import { clientApiUrl } from "@/lib/client-api";
import { parseStreamEnvelope } from "./conversation-transport";

const LIVE_EVENT = "ujima:workspace-live-event";
const READY_EVENT = "ujima:workspace-ready";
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

/** Runs each time the stream opens. Events sent before that are lost, so load again. */
export function subscribeWorkspaceReady(listener: () => void): () => void {
  window.addEventListener(READY_EVENT, listener);
  return () => window.removeEventListener(READY_EVENT, listener);
}

/** Opens the organization's event stream and republishes it to this page's subscribers. */
export function openWorkspaceLiveStream(
  organizationId: string,
  onProblem: (problem: string | null) => void,
): () => void {
  let source: EventSource;
  let retryTimer: number | undefined;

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
        window.dispatchEvent(new Event(READY_EVENT));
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
