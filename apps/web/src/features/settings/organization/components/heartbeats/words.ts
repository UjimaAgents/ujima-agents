/** A cron rule in words, or the rule itself when there are no short words for it. */
export function cronWords(cron: string): string {
  const [minute, hour, day, month, weekday, extra] = cron.trim().split(/\s+/);
  if (extra || weekday === undefined || day !== "*" || month !== "*") return cron;
  if (hour === "*" && weekday === "*") {
    if (minute === "0") return "Every hour";
    const every = /^\*\/(\d+)$/.exec(minute);
    return every ? `Every ${every[1]} minutes` : cron;
  }
  if (!/^\d+$/.test(minute) || !/^\d+$/.test(hour)) return cron;
  const at = `at ${hour.padStart(2, "0")}:${minute.padStart(2, "0")}`;
  if (weekday === "*") return `Every day ${at}`;
  if (weekday === "1-5") return `Every workday ${at}`;
  const name = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"][Number(weekday) % 7];
  return /^[0-7]$/.test(weekday) ? `Every ${name} ${at}` : cron;
}

const dayNumber = (date: Date) => Math.round(new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime() / 86_400_000);

/** "today 09:21", "tomorrow 09:00", "Monday 17:40" or "3 December 09:21". */
export function when(iso: string): string {
  const date = new Date(iso);
  const days = dayNumber(date) - dayNumber(new Date());
  const day =
    days === 0
      ? "today"
      : days === 1
        ? "tomorrow"
        : days === -1
          ? "yesterday"
          : Math.abs(days) < 7
            ? date.toLocaleDateString("en-GB", { weekday: "long" })
            : date.toLocaleDateString("en-GB", { day: "numeric", month: "long" });
  return `${day} ${date.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
}
