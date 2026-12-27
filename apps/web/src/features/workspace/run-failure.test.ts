import { describe, expect, it } from "vitest";
import {
  RUN_FAILURE_FALLBACK,
  runFailureAction,
  ownRequest,
  resolveRetryMessage,
  runFailureMessage,
} from "./run-failure";

describe("runFailureMessage", () => {
  it("uses the backend summary when present", () => {
    expect(runFailureMessage({ summary: "Anthropic rejected the API key." })).toBe("Anthropic rejected the API key.");
  });

  it("falls back to actionable copy when the summary is blank", () => {
    expect(runFailureMessage({ summary: "  " })).toBe(RUN_FAILURE_FALLBACK);
  });
});

describe("runFailureAction", () => {
  it("opens the fix for the failing provider or agent", () => {
    expect(runFailureAction({ errorCode: "auth" }, "openai-codex")?.href).toBe("/settings/organization?tab=providers&provider=openai-codex");
    expect(runFailureAction({ errorCode: "not_configured" })?.href).toBe("/settings/organization?tab=providers&add=1");
    expect(runFailureAction({ errorCode: "model_not_found", agentId: "Team Lead" })?.href).toBe("/settings/organization?tab=agents&agent=Team%20Lead");
    expect(runFailureAction({ errorCode: "no_credit" }, "openai", "OpenRouter has no credit left.")).toEqual({
      label: "Add credit", href: "https://openrouter.ai/settings/credits",
    });
    expect(runFailureAction({ errorCode: "no_credit" }, "openai")?.href).toContain("platform.openai.com");
    expect(runFailureAction({ errorCode: "unreachable" })).toBeUndefined();
    expect(runFailureAction({ errorCode: "rate_limited" })).toBeUndefined();
    expect(runFailureAction({})).toBeUndefined();
  });
});

describe("resolveRetryMessage", () => {
  const messages = [
    { id: "m1", senderId: "me", content: "first ask", createdAt: "2026-11-10T10:00:00.000Z" },
    { id: "m2", senderId: "ava", content: "reply", createdAt: "2026-11-10T10:01:00.000Z" },
    { id: "m3", senderId: "me", content: "second ask", createdAt: "2026-11-10T10:02:00.000Z" },
    { id: "m4", senderId: "me", content: "after the run", createdAt: "2026-11-10T10:09:00.000Z" },
  ];

  it("offers a finished run again only when your own message started it", () => {
    expect(ownRequest({ sourceMessageId: "m1" }, messages, "me")?.content).toBe("first ask");
    expect(ownRequest({ sourceMessageId: "m2" }, messages, "me")).toBeUndefined();
    expect(ownRequest({}, messages, "me")).toBeUndefined();
  });

  it("re-sends the message that started the run", () => {
    expect(
      resolveRetryMessage({ sourceMessageId: "m1", startedAt: "2026-11-10T10:03:00.000Z" }, messages, "me")?.content,
    ).toBe("first ask");
  });

  it("falls back to the user's latest message before the run started", () => {
    expect(resolveRetryMessage({ startedAt: "2026-11-10T10:03:00.000Z" }, messages, "me")?.content).toBe("second ask");
  });

  it("skips pending messages and returns undefined when nothing matches", () => {
    expect(
      resolveRetryMessage({ startedAt: "" }, [{ id: "t", senderId: "me", content: "x", pending: true }], "me"),
    ).toBeUndefined();
    expect(resolveRetryMessage(undefined, messages, "me")).toBeUndefined();
    expect(resolveRetryMessage({ startedAt: "" }, messages, undefined)).toBeUndefined();
  });
});
