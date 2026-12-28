// @ts-check
/**
 * How a screen uses the core's message of every second: whether it came in
 * time, and whether the screen shows what the core has. Pure.
 */

/** @typedef {import('./client.js').Beat} Beat */

/** A screen whose last good beat is older than this shows that it lost the core. */
export const OLD_BEAT_MS = 5000;

/** Whether a beat sat on its way too long, so it proves nothing. @param {Beat} beat @param {number} nowMs The core's time. */
export const isLate = (beat, nowMs) => nowMs - beat.now > OLD_BEAT_MS;

/** An emergency the core has and the screen does not. Only the core's own state takes one away. @param {any} state @param {Beat} beat */
export function missedEmergency(state, beat) {
  const up = state.alerts?.emergency;
  const has = beat.emergency;
  return has && (up?.kind !== has.kind || up?.message !== has.message) ? has : null;
}

/** What the core has and the screen does not, as one key, or '' when they are the same. An older core names nothing. @param {any} state @param {Beat} beat */
export function behind(state, beat) {
  if (!beat.fields) return '';
  const up = state.alerts?.emergency ?? null;
  const other = beat.fields.filter((f) => {
    const mine = state.matches?.onField?.[f.fieldId] ?? null;
    const r = mine === null ? undefined : state.matches.byKey?.[mine];
    return mine !== f.matchKey || (r?.state ?? null) !== f.state || (r?.startedAt ?? null) !== f.startedAt;
  });
  const emergency = Boolean(up) !== Boolean(beat.emergency);
  return other.length > 0 || emergency ? JSON.stringify([other, emergency]) : '';
}
