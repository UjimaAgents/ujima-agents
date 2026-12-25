import { describe, expect, it } from "vitest";
import {
  OFFLINE_SEND_BLOCKED,
  connectionAfterStreamError,
  connectionNotice,
  connectionStatusOverride,
  sendBlockedReason,
} from "./connection-status";

describe("connection status", () => {
  it("treats a retrying EventSource as reconnecting and a closed one as offline", () => {
    expect(connectionAfterStreamError(0)).toBe("reconnecting");
    expect(connectionAfterStreamError(2)).toBe("offline");
  });

  it("shows nothing while connected", () => {
    expect(connectionNotice("connected")).toBeUndefined();
    expect(connectionNotice("connecting")).toBeUndefined();
    expect(connectionStatusOverride("connected")).toBeUndefined();
  });

  it("warns amber while reconnecting without blocking sends", () => {
    expect(connectionNotice("reconnecting")?.variant).toBe("warning");
    expect(connectionStatusOverride("reconnecting")).toEqual({ variant: "idle", label: "Reconnecting…" });
    expect(sendBlockedReason("reconnecting")).toBeUndefined();
  });

  it("blocks sends when offline because messages are not queued", () => {
    expect(connectionNotice("offline")).toMatchObject({ variant: "error", title: OFFLINE_SEND_BLOCKED });
    expect(sendBlockedReason("offline")).toBe("Offline — reconnect to send");
    expect(connectionStatusOverride("offline")).toEqual({ variant: "error", label: "Offline" });
  });
});
