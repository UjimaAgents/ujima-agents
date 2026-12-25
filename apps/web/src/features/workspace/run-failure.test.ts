import { describe, expect, it } from "vitest";
import {
  RUN_FAILURE_FALLBACK,
  failureNeedsProviderSettings,
  resolveRetryContent,
  runFailureMessage,
  runStatusPresentation,
} from "./run-failure";

describe("runStatusPresentation", () => {
  it("shows cancelled runs as a neutral badge, not an error", () => {
    expect(runStatusPresentation("cancelled")).toEqual({ variant: "offline", label: "Cancelled" });
    expect(runStatusPresentation("failed")).toEqual({ variant: "error", label: "Failed" });
  });

  it("labels waiting states in plain words", () => {
    expect(runStatusPresentation("waiting_for_approval").label).toBe("Waiting for approval");
  });
});

describe("runFailureMessage", () => {
  it("uses the backend summary when present", () => {
    expect(runFailureMessage({ summary: "Anthropic rejected the API key." })).toBe("Anthropic rejected the API key.");
  });

  it("falls back to actionable copy when the summary is blank", () => {
    expect(runFailureMessage({ summary: "  " })).toBe(RUN_FAILURE_FALLBACK);
  });
});

describe("failureNeedsProviderSettings", () => {
  it("links to provider settings only for provider-config failures", () => {
    expect(failureNeedsProviderSettings("auth")).toBe(true);
    expect(failureNeedsProviderSettings("not_configured")).toBe(true);
    expect(failureNeedsProviderSettings("model_not_found")).toBe(true);
    expect(failureNeedsProviderSettings("unreachable")).toBe(false);
    expect(failureNeedsProviderSettings("rate_limited")).toBe(false);
    expect(failureNeedsProviderSettings(undefined)).toBe(false);
  });
});

describe("resolveRetryContent", () => {
  const messages = [
    { id: "m1", senderId: "me", content: "first ask", createdAt: "2026-11-10T10:00:00.000Z" },
    { id: "m2", senderId: "ava", content: "reply", createdAt: "2026-11-10T10:01:00.000Z" },
    { id: "m3", senderId: "me", content: "second ask", createdAt: "2026-11-10T10:02:00.000Z" },
    { id: "m4", senderId: "me", content: "after the run", createdAt: "2026-11-10T10:09:00.000Z" },
  ];

  it("re-sends the message that started the run", () => {
    expect(
      resolveRetryContent({ sourceMessageId: "m1", startedAt: "2026-11-10T10:03:00.000Z" }, messages, "me"),
    ).toBe("first ask");
  });

  it("falls back to the user's latest message before the run started", () => {
    expect(resolveRetryContent({ startedAt: "2026-11-10T10:03:00.000Z" }, messages, "me")).toBe("second ask");
  });

  it("skips pending messages and returns undefined when nothing matches", () => {
    expect(
      resolveRetryContent({ startedAt: "" }, [{ id: "t", senderId: "me", content: "x", pending: true }], "me"),
    ).toBeUndefined();
    expect(resolveRetryContent(undefined, messages, "me")).toBeUndefined();
    expect(resolveRetryContent({ startedAt: "" }, messages, undefined)).toBeUndefined();
  });
});
