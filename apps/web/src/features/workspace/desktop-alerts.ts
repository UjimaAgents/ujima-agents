const STORAGE_KEY = "ujima:desktopAlerts";

export interface DesktopAlert {
  id: string;
  kind: "approval" | "question";
  /** Name of the agent or workflow that waits. */
  from: string;
  open: () => void;
}

export function desktopAlertsSupported(): boolean {
  return typeof Notification !== "undefined";
}

export function desktopAlertsEnabled(): boolean {
  return (
    desktopAlertsSupported() &&
    Notification.permission === "granted" &&
    window.localStorage.getItem(STORAGE_KEY) === "on"
  );
}

/** Returns the new state. Call it only from a click, because it can ask for permission. */
export async function setDesktopAlerts(on: boolean): Promise<boolean> {
  if (on && desktopAlertsSupported() && (await Notification.requestPermission()) === "granted") {
    window.localStorage.setItem(STORAGE_KEY, "on");
  } else {
    window.localStorage.removeItem(STORAGE_KEY);
  }
  return desktopAlertsEnabled();
}

/** Returns a function that takes the current list and alerts for each entry the last list did not have. */
export function createDesktopAlerts(): (alerts: DesktopAlert[]) => void {
  let known = new Set<string>();
  return (alerts) => {
    const added = alerts.filter((alert) => !known.has(alert.id));
    known = new Set(alerts.map((alert) => alert.id));
    if (added.length === 0 || document.hasFocus() || !desktopAlertsEnabled()) return;
    for (const alert of added) show(alert);
  };
}

function show({ id, kind, from, open }: DesktopAlert): void {
  // Anyone who sees the screen can read this, so it never says what was asked.
  const [title, awaited] =
    kind === "approval" ? ["Approval needed", "approval"] : ["Question for you", "answer"];
  try {
    const notification = new Notification(title, {
      body: `${from} is waiting for your ${awaited}.`,
      tag: id,
    });
    notification.onclick = () => {
      window.focus();
      notification.close();
      open();
    };
  } catch {
    // Chrome on Android has the class but only lets a service worker use it.
  }
}
