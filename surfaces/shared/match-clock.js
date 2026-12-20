// @ts-check
/**
 * The match clock for surfaces, read from the season pack. Mirrors
 * readClock in @fieldside/domain; a core test checks the two agree.
 */

/**
 * @typedef {{ id: string, label: string, startSec: number, endSec: number }} Period
 * @typedef {{ direction: 'up' | 'down', playSeconds: number, skipsPeriods?: string[] }} ClockAxis
 * @typedef {{ id: string, atSec: number | null, label: string, optional?: boolean }} Cue
 * @typedef {{ periods: Period[], clockAxis: ClockAxis, sounds?: Cue[] }} ClockPack
 */

/** @param {ClockPack} pack */
export function matchLength(pack) {
  return pack.periods.reduce((m, p) => Math.max(m, p.endSec), 0);
}

/**
 * @param {ClockPack} pack
 * @param {number} elapsedMs
 */
export function readClock(pack, elapsedMs) {
  const length = matchLength(pack);
  const elapsedSec = Math.max(0, elapsedMs / 1000);
  const ended = elapsedSec >= length;
  const period = ended ? null : (pack.periods.find((p) => elapsedSec >= p.startSec && elapsedSec < p.endSec) ?? null);
  const skips = new Set(pack.clockAxis.skipsPeriods ?? []);
  let skipped = 0;
  for (const p of pack.periods) if (skips.has(p.id)) skipped += Math.max(0, Math.min(elapsedSec, p.endSec) - p.startSec);
  const counted = Math.min(pack.clockAxis.playSeconds, Math.max(0, Math.min(elapsedSec, length) - skipped));
  const displaySec = pack.clockAxis.direction === 'down' ? pack.clockAxis.playSeconds - counted : counted;
  const held = period !== null && skips.has(period.id);
  return { elapsedSec, period, displaySec, held, periodRemainingSec: period ? period.endSec - elapsedSec : 0, ended };
}

/**
 * Timed cues with fromSec < atSec <= toSec.
 * @param {ClockPack} pack
 * @param {number} fromSec
 * @param {number} toSec
 */
export function cuesBetween(pack, fromSec, toSec) {
  return (pack.sounds ?? []).filter((s) => s.atSec !== null && s.atSec > fromSec && s.atSec <= toSec).sort((a, b) => Number(a.atSec) - Number(b.atSec));
}

/** @param {number} sec */
export function formatClock(sec) {
  const whole = Math.max(0, Math.ceil(sec - 1e-9));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
