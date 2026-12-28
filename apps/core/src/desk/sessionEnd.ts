export const SESSION_MAX_MS = 16 * 3600_000;

/** Local midnight after `t`, in this computer's time zone. */
export function nextLocalMidnight(t: Date): Date {
  const d = new Date(t.getTime());
  d.setHours(24, 0, 0, 0);
  return d;
}

/** The formatter's wall clock at `ms`, as if it were UTC. */
function wallAsUtc(fmt: Intl.DateTimeFormat, ms: number): number {
  const parts: Record<string, number> = {};
  for (const p of fmt.formatToParts(new Date(ms))) if (p.type !== 'literal') parts[p.type] = Number(p.value);
  return Date.UTC(parts.year!, parts.month! - 1, parts.day!, parts.hour!, parts.minute!, parts.second!);
}

/** The next midnight after `t` in the IANA time zone `tz`. Throws a RangeError for an unknown zone. */
function nextMidnightIn(t: Date, tz: string): Date {
  const fmt = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' });
  const offset = (ms: number) => wallAsUtc(fmt, ms) - Math.floor(ms / 1000) * 1000;
  const wall = new Date(wallAsUtc(fmt, t.getTime()));
  const wallMidnight = Date.UTC(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate() + 1);
  let utc = wallMidnight - offset(wallMidnight);
  // Once more, for a day that changes its offset (daylight saving time).
  utc = wallMidnight - offset(utc);
  return new Date(utc);
}

/** The next midnight after `t` in the event's time zone (this computer's when absent or unknown). */
export function eventMidnight(t: Date, tz?: string | null): Date {
  if (tz) {
    try {
      return nextMidnightIn(t, tz);
    } catch {
      // An unknown time zone falls back to this computer's.
    }
  }
  return nextLocalMidnight(t);
}

/** Midnight at the event, or 16 hours, whichever is first. */
export function sessionExpiry(start: Date, tz?: string | null): Date {
  return new Date(Math.min(eventMidnight(start, tz).getTime(), start.getTime() + SESSION_MAX_MS));
}
