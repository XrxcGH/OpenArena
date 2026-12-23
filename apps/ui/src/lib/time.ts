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
