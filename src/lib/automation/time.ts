/** The owner's time zone, used for "today" boundaries and for display. */
export const OWNER_TZ = process.env.OWNER_TIMEZONE || "America/Chicago";

/** Offset (ms) of a time zone from UTC at a given instant. */
function tzOffsetMs(at: Date, tz: string): number {
  const parts = new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(at);
  const n = (t: string) => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(n("year"), n("month") - 1, n("day"), n("hour"), n("minute"), n("second"));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Midnight at the start of the owner's current day, as a UTC instant. Handles DST changes. */
export function startOfOwnerDay(now = new Date(), tz = OWNER_TZ): Date {
  const local = new Date(now.getTime() + tzOffsetMs(now, tz));
  const midnightLocalAsUtc = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate());
  // The offset at midnight can differ from now's on a DST day; correct with the offset at the candidate instant.
  let guess = midnightLocalAsUtc - tzOffsetMs(now, tz);
  guess = midnightLocalAsUtc - tzOffsetMs(new Date(guess), tz);
  return new Date(guess);
}

export function daysAgo(n: number, now = new Date()): Date {
  return new Date(now.getTime() - n * 86_400_000);
}

/** "3 min ago", "in 12 min", "2 h ago", "5 d ago". */
export function relativeTime(d: Date | null | undefined, now = new Date()): string {
  if (!d) return "";
  const diff = d.getTime() - now.getTime();
  const abs = Math.abs(diff);
  const fmt = (v: number, u: string) => (diff < 0 ? `${v} ${u} ago` : `in ${v} ${u}`);
  if (abs < 45_000) return diff < 0 ? "just now" : "in a moment";
  if (abs < 3_600_000) return fmt(Math.round(abs / 60_000), "min");
  if (abs < 86_400_000) return fmt(Math.round(abs / 3_600_000), "h");
  return fmt(Math.round(abs / 86_400_000), "d");
}

/** "Dec 7, 2:05 PM" in the owner's zone. */
export function ownerTime(d: Date | null | undefined, tz = OWNER_TZ): string {
  if (!d) return "";
  return new Intl.DateTimeFormat("en-US", { timeZone: tz, month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(d);
}
