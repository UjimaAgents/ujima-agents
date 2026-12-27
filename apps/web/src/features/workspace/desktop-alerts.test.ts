import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createDesktopAlerts, desktopAlertsEnabled, setDesktopAlerts, type DesktopAlert } from "./desktop-alerts";

const shown: { title: string; options: NotificationOptions; onclick?: () => void }[] = [];
const requestPermission = vi.fn();

class FakeNotification {
  static permission = "default";
  static requestPermission = requestPermission;
  onclick?: () => void;
  close = () => undefined;
  constructor(readonly title: string, readonly options: NotificationOptions) {
    shown.push(this);
  }
}

describe("desktop alerts", () => {
  const storage = new Map<string, string>();
  let focused = false;
  const open = vi.fn();
  const alert = (id: string, kind: DesktopAlert["kind"] = "approval"): DesktopAlert => ({
    id,
    kind,
    from: "Ana",
    open,
  });

  beforeEach(() => {
    shown.length = 0;
    storage.clear();
    focused = false;
    open.mockClear();
    FakeNotification.permission = "default";
    requestPermission.mockReset().mockImplementation(async () => (FakeNotification.permission = "granted"));
    vi.stubGlobal("Notification", FakeNotification);
    vi.stubGlobal("document", { hasFocus: () => focused });
    vi.stubGlobal("window", {
      focus: vi.fn(),
      localStorage: {
        getItem: (key: string) => storage.get(key) ?? null,
        setItem: (key: string, value: string) => storage.set(key, value),
        removeItem: (key: string) => storage.delete(key),
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("is off, and asks for nothing, until it is turned on", async () => {
    createDesktopAlerts()([alert("a")]);
    expect(shown).toEqual([]);
    expect(requestPermission).not.toHaveBeenCalled();

    expect(await setDesktopAlerts(true)).toBe(true);
    expect(desktopAlertsEnabled()).toBe(true);
    expect(await setDesktopAlerts(false)).toBe(false);
    expect(desktopAlertsEnabled()).toBe(false);
  });

  it("stays off when the browser refuses", async () => {
    requestPermission.mockImplementation(async () => (FakeNotification.permission = "denied"));
    expect(await setDesktopAlerts(true)).toBe(false);
    expect(desktopAlertsEnabled()).toBe(false);
  });

  it("alerts once for each new request, only while the tab is not in front", async () => {
    await setDesktopAlerts(true);
    const update = createDesktopAlerts();
    update([alert("a")]);
    update([alert("a"), alert("b", "question")]);
    expect(shown.map((item) => [item.title, item.options.body, item.options.tag])).toEqual([
      ["Approval needed", "Ana is waiting for your approval.", "a"],
      ["Question for you", "Ana is waiting for your answer.", "b"],
    ]);

    shown[1]?.onclick?.();
    expect(open).toHaveBeenCalledOnce();

    focused = true;
    update([alert("c")]);
    focused = false;
    update([alert("c")]);
    expect(shown).toHaveLength(2);
  });
});
