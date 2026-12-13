/**
 * Time helpers: parse a user-supplied schedule time. If the string has no
 * offset (e.g. "2026-12-24T18:00"), it is interpreted in the given IANA time zone.
 */

const HAS_OFFSET = /(Z|[+-]\d{2}:?\d{2})$/i;

/** Offset (in minutes) of `timeZone` relative to UTC at the given instant. */
function tzOffsetMinutes(date: Date, timeZone: string): number {
  const dtf = new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
  const parts = Object.fromEntries(dtf.formatToParts(date).map((p) => [p.type, p.value]));
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return Math.round((asUtc - date.getTime()) / 60000);
}

export function parseScheduleTime(input: string, timeZone: string): Date {
  const s = input.trim().replace(" ", "T");
  if (HAS_OFFSET.test(s)) {
    const d = new Date(s);
    if (Number.isNaN(d.getTime())) throw new Error(`Ungültige Zeitangabe: ${input}`);
    return d;
  }
  const m = s.match(/^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) throw new Error(`Ungültige Zeitangabe: ${input} (erwartet z.B. 2026-12-24T18:00 oder ISO 8601 mit Offset)`);
  const [, y, mo, d, h = "00", mi = "00", se = "00"] = m;
  const naiveUtc = Date.UTC(+y, +mo - 1, +d, +h, +mi, +se);
  // Two passes handle DST transitions correctly in almost all cases.
  let guess = naiveUtc - tzOffsetMinutes(new Date(naiveUtc), timeZone) * 60000;
  guess = naiveUtc - tzOffsetMinutes(new Date(guess), timeZone) * 60000;
  return new Date(guess);
}

export function formatInZone(date: Date | string, timeZone: string): string {
  const d = typeof date === "string" ? new Date(date) : date;
  return new Intl.DateTimeFormat("de-CH", {
    timeZone,
    dateStyle: "medium",
    timeStyle: "short",
  }).format(d) + ` (${timeZone})`;
}
