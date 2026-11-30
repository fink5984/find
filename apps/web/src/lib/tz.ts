/**
 * Wall-clock ⇄ UTC conversion in an arbitrary IANA timezone using only Intl (no library).
 * Auction times are edited as local time *of the auction*, not of the browser.
 */

function partsInZone(date: Date, timeZone: string): Record<string, number> {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const out: Record<string, number> = {};
  for (const p of fmt.formatToParts(date)) if (p.type !== "literal") out[p.type] = Number(p.value);
  return out;
}

/** Offset (ms) of `timeZone` from UTC at the instant `date`. */
function offsetAt(date: Date, timeZone: string): number {
  const p = partsInZone(date, timeZone);
  const asUtc = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour! % 24, p.minute!, p.second!);
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

/** "2026-12-03T19:00" in Asia/Jerusalem → "2026-12-03T17:00:00.000Z". Null for empty/invalid input. */
export function zonedInputToIso(value: string, timeZone: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number) as [number, number, number, number, number];
  const naive = Date.UTC(y, mo - 1, d, h, mi);
  // Two passes handle offsets that differ either side of a DST change.
  let guess = naive - offsetAt(new Date(naive), timeZone);
  guess = naive - offsetAt(new Date(guess), timeZone);
  return new Date(guess).toISOString();
}

/** ISO instant → "YYYY-MM-DDTHH:mm" wall time in `timeZone` (for <input type="datetime-local">). */
export function isoToZonedInput(iso: string | null | undefined, timeZone: string): string {
  if (!iso) return "";
  const p = partsInZone(new Date(iso), timeZone);
  const pad = (n: number | undefined) => String(n ?? 0).padStart(2, "0");
  return `${p.year}-${pad(p.month)}-${pad(p.day)}T${pad((p.hour ?? 0) % 24)}:${pad(p.minute)}`;
}

export const COMMON_TIMEZONES = ["Asia/Jerusalem", "Europe/London", "Europe/Paris", "America/New_York", "America/Los_Angeles", "UTC"] as const;
