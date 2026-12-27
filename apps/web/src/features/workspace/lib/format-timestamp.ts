const DAY = 24 * 60 * 60 * 1000;

const timeFormatter = new Intl.DateTimeFormat(undefined, {
  hour: "numeric",
  minute: "2-digit",
});

export function formatTimestamp(iso: string, reference = new Date()): string {
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return "unknown";

  const date = new Date(parsed);
  const days = differenceInCalendarDays(reference, date);
  const time = timeFormatter.format(date);

  if (days <= 0) return time;
  if (days === 1) return `Yesterday, ${time}`;
  if (days < 7) return `${days} days ago, ${time}`;
  if (days < 30) {
    const weeks = Math.floor(days / 7);
    return `${weeks} week${weeks === 1 ? "" : "s"} ago, ${time}`;
  }
  if (days < 365) {
    const months = Math.floor(days / 30);
    return `${months} month${months === 1 ? "" : "s"} ago, ${time}`;
  }
  const years = Math.floor(days / 365);
  return `${years} year${years === 1 ? "" : "s"} ago, ${time}`;
}

/** The time alone, for a list that already names the day. */
export const clockTime = (iso: string) => timeFormatter.format(new Date(iso));

/** Today, Yesterday or the date. */
export function dayLabel(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return "Unknown date";
  const now = new Date();
  const dayDiff = differenceInCalendarDays(now, parsed);
  if (dayDiff <= 0) return "Today";
  if (dayDiff === 1) return "Yesterday";
  return new Intl.DateTimeFormat(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
    year: parsed.getFullYear() === now.getFullYear() ? undefined : "numeric",
  }).format(parsed);
}

function differenceInCalendarDays(later: Date, earlier: Date): number {
  const start = new Date(later.getFullYear(), later.getMonth(), later.getDate()).getTime();
  const end = new Date(earlier.getFullYear(), earlier.getMonth(), earlier.getDate()).getTime();
  return Math.round((start - end) / DAY);
}
