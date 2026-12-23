/**
 * A time by the event's clock, in the computer's own 12 or 24 hour style, so
 * every page reads the same. The weekday, when asked, stays in English like
 * the rest of the page. Empty when there is no time. Tests give a `locale`.
 */
export function timeOf(at: string | number | Date, timeZone: string | undefined, withDay = false, locale?: string): string {
  const t = new Date(at);
  if (Number.isNaN(t.getTime())) return '';
  const zone = timeZone ? { timeZone } : {};
  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit', ...zone }).format(t);
  return withDay ? `${new Intl.DateTimeFormat('en-US', { weekday: 'short', ...zone }).format(t)} ${time}` : time;
}

/** The date by the event's clock, as "Mon, Dec 28". Empty when there is no time. */
export function dateOf(at: string | number, timeZone: string | undefined): string {
  const t = new Date(at);
  return Number.isNaN(t.getTime()) ? '' : new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric', ...(timeZone ? { timeZone } : {}) }).format(t);
}

/** When a match starts: the time, with the date before it when that is not today by the event's clock. */
export function startOf(at: string | number, timeZone: string | undefined, now: number, locale?: string): string {
  const day = dateOf(at, timeZone);
  return `${day && day !== dateOf(now, timeZone) ? `${day}, ` : ''}${timeOf(at, timeZone, false, locale)}`;
}

/** Minutes of the day as "09:05", the way a time box holds them. */
export const clock = (min: number): string => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

/** The date and the minute of the day, by the event's clock. */
export function eventNow(timeZone: string | undefined, now: Date): { date: string; min: number } {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', { hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', ...(timeZone ? { timeZone } : {}) })
      .formatToParts(now)
      .map((x) => [x.type, x.value]),
  );
  return { date: `${p.year}-${p.month}-${p.day}`, min: Number(p.hour) * 60 + Number(p.minute) };
}

/** The instant of a date and time typed on the event's clock ("2027-03-13T09:00"), or undefined when it is not one. */
export function eventTimeToIso(local: string, timeZone: string | undefined): string | undefined {
  const wall = Date.parse(`${local}Z`);
  if (!local || Number.isNaN(wall)) return undefined;
  const offsetAt = (ms: number): number => {
    const there = eventNow(timeZone, new Date(ms));
    return Date.parse(`${there.date}T${clock(there.min)}Z`) - ms;
  };
  // The second look settles a time close to a clock change.
  return new Date(wall - offsetAt(wall - offsetAt(wall))).toISOString();
}

/** A time to the second by the event's clock, for records. With the date when asked. Empty when there is no time. */
export function stampOf(at: string | number | Date, timeZone: string | undefined, withDate = false, locale?: string): string {
  const t = new Date(at);
  if (Number.isNaN(t.getTime())) return '';
  const zone = timeZone ? { timeZone } : {};
  return withDate ? t.toLocaleString(locale, zone) : t.toLocaleTimeString(locale, zone);
}
