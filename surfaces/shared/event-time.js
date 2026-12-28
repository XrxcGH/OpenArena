// @ts-check
/**
 * Times of day by the event's clock, on a screen set to any time zone. The
 * zone comes with the public state; until then, and with an older core, times
 * follow the screen's own zone.
 */

/** @type {string | undefined} */
let zone;

/** Takes the event's time zone. One this browser does not know changes nothing. @param {unknown} timeZone */
export function setEventZone(timeZone) {
  const next = typeof timeZone === 'string' && timeZone ? timeZone : undefined;
  if (next === zone) return;
  try {
    new Intl.DateTimeFormat([], { timeZone: next });
    zone = next;
  } catch {
    zone = undefined;
  }
}

/** Up to a whole minute, so a time on a screen is never over already. @param {number} ms */
export const wholeMinute = (ms) => Math.ceil(ms / 60_000 - 1e-6) * 60_000;

/** A formatter on the event's clock. @param {string | []} locale @param {Intl.DateTimeFormatOptions} options */
export const eventFormat = (locale, options) => new Intl.DateTimeFormat(locale, { ...options, timeZone: zone });

/** A time of day in the screen's own style. @param {number} ms @param {boolean} [seconds] */
export const timeText = (ms, seconds = false) => eventFormat([], { hour: 'numeric', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) }).format(ms);

/** Asked for every match to come, and a new formatter costs far more than a date. @type {{ zone: string | undefined, format: Intl.DateTimeFormat } | null} */
let days = null;

/** The date by the event's clock, as "Mon, Dec 28". @param {number} ms */
function dayText(ms) {
  if (!days || days.zone !== zone) days = { zone, format: eventFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' }) };
  return days.format.format(ms);
}

/** The date of a time on a later day, or an empty text. @param {number | null} ms @param {number} nowMs */
export function laterDay(ms, nowMs) {
  if (ms === null || ms <= nowMs) return '';
  const day = dayText(ms);
  return day === dayText(nowMs) ? '' : day;
}
