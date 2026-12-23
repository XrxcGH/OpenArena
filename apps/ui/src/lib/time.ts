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

/** A time to the second by the event's clock, for records. With the date when asked. Empty when there is no time. */
export function stampOf(at: string | number | Date, timeZone: string | undefined, withDate = false, locale?: string): string {
  const t = new Date(at);
  if (Number.isNaN(t.getTime())) return '';
  const zone = timeZone ? { timeZone } : {};
  return withDate ? t.toLocaleString(locale, zone) : t.toLocaleTimeString(locale, zone);
}
