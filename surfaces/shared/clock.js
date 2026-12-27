// @ts-check
/**
 * The match clock as a screen shows it, worked out from the season's periods
 * and the match's start time. Pure: no DOM and no timers, so tests run it in
 * Node and every surface counts the same way.
 *
 * A clock axis that skips a period (a transition with robots still) freezes
 * the main clock there and shows that period's own countdown instead.
 */

/**
 * @typedef {{ id: string, label: string, scoreLabel?: string, startSec: number, endSec: number, robotPhase: 'auto' | 'teleop' | null }} Period
 * @typedef {{ direction: 'down' | 'up', zeroAt: 'matchEnd' | 'matchStart', playSeconds: number, skipsPeriods?: string[] }} ClockAxis
 * @typedef {{ periods: Period[], clockAxis: ClockAxis }} Timing
 * @typedef {'pre' | 'play' | 'skip' | 'over' | 'stopped'} ClockPhase
 * @typedef {{
 *   text: string,
 *   seconds: number,
 *   phase: ClockPhase,
 *   periodId: string | null,
 *   periodLabel: string,
 *   robotPhase: 'auto' | 'teleop' | null,
 *   skipText: string | null,
 * }} ClockView
 */

/** How far the core's clock was set since a match started, by its start. @type {Record<string, number>} */
let moved = {};

/** Taken with each reading of the core's clock (client.js), so the two always fit. @param {Record<string, number>} [by] */
export function setMoved(by) {
  moved = by ?? {};
}

/**
 * When a match started by the core's clock as it is now, in ms, or NaN. Every clock counts from here. `startedAt`
 * itself stays the name of the run.
 * @param {string | null | undefined} startedAt
 */
export function startMs(startedAt) {
  return startedAt ? Date.parse(startedAt) + (moved[startedAt] ?? 0) : NaN;
}

/** "m:ss" for a whole number of seconds; never negative. @param {number} sec */
export function formatClock(sec) {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** Seconds of the skipped periods that fall before `elapsed`. @param {Timing} timing @param {number} elapsed */
function skippedBefore(timing, elapsed) {
  const skips = new Set(timing.clockAxis.skipsPeriods ?? []);
  let sum = 0;
  for (const p of timing.periods) {
    if (!skips.has(p.id)) continue;
    sum += Math.max(0, Math.min(p.endSec, elapsed) - p.startSec);
  }
  return sum;
}

/** The last second of play. @param {Timing} timing */
export function matchLengthSec(timing) {
  return timing.periods.reduce((max, p) => Math.max(max, p.endSec), 0);
}

/** @param {Timing} timing @param {number} playedSec */
function mainClock(timing, playedSec) {
  const axis = timing.clockAxis;
  const played = Math.min(Math.max(0, playedSec), axis.playSeconds);
  if (axis.direction === 'down') {
    const left = Math.max(0, Math.ceil(axis.playSeconds - played - 1e-9));
    return { text: formatClock(left), seconds: left };
  }
  return { text: formatClock(played), seconds: Math.floor(played) };
}

/**
 * The clock for a match.
 *
 * A stopped (aborted) match shows the time left when it was stopped, from
 * `stoppedAt` (the public `match.aborted` event's time, kept by surface.js).
 * A screen that joined after the stop does not know it, so its text is empty
 * and the screen says Stopped with no time. Never 0:00 for a stop.
 *
 * @param {Timing | null} timing The season's periods and clock axis, or null when no season is loaded.
 * @param {{ state: string, startedAt: string | null, period: string | null }} record The match record from public state.
 * @param {number} nowMs The core's clock, in ms since the epoch.
 * @param {number} [stoppedAt] When the match was stopped, in core ms, if this screen saw it.
 * @returns {ClockView}
 */
export function clockView(timing, record, nowMs, stoppedAt) {
  const started = startMs(record.startedAt);
  const elapsed = Number.isFinite(started) ? (nowMs - started) / 1000 : 0;

  if (!timing || timing.periods.length === 0) {
    // No season: count up from the start so the screen still moves.
    const running = record.state === 'running';
    if (record.state === 'aborted') {
      const known = stoppedAt !== undefined && Number.isFinite(stoppedAt) && Number.isFinite(started);
      const at = known ? Math.max(0, (/** @type {number} */ (stoppedAt) - started) / 1000) : 0;
      return { text: known ? formatClock(at) : '', seconds: Math.floor(at), phase: 'stopped', periodId: record.period, periodLabel: '', robotPhase: null, skipText: null };
    }
    return {
      text: running ? formatClock(elapsed) : '0:00',
      seconds: running ? Math.floor(Math.max(0, elapsed)) : 0,
      phase: running ? 'play' : record.state === 'aborted' ? 'stopped' : record.state === 'loaded' || record.state === 'scheduled' ? 'pre' : 'over',
      periodId: record.period,
      periodLabel: record.period ? record.period.toUpperCase() : '',
      robotPhase: null,
      skipText: null,
    };
  }

  const length = matchLengthSec(timing);
  const skips = new Set(timing.clockAxis.skipsPeriods ?? []);

  if (record.state === 'loaded' || record.state === 'scheduled' || record.state === 'replayPending' || !Number.isFinite(started)) {
    const c = mainClock(timing, 0);
    return { ...c, phase: 'pre', periodId: null, periodLabel: '', robotPhase: null, skipText: null };
  }
  if (record.state === 'aborted') {
    if (stoppedAt === undefined || !Number.isFinite(stoppedAt) || !Number.isFinite(started)) {
      return { text: '', seconds: 0, phase: 'stopped', periodId: null, periodLabel: '', robotPhase: null, skipText: null };
    }
    // The main clock as it read at the stop: time left counting down, time played counting up.
    const t = Math.min(Math.max(0, (stoppedAt - started) / 1000), length);
    const period = timing.periods.find((p) => t >= p.startSec && t < p.endSec) ?? null;
    const c = mainClock(timing, t - skippedBefore(timing, t));
    return { ...c, phase: 'stopped', periodId: period?.id ?? null, periodLabel: period?.label ?? '', robotPhase: null, skipText: null };
  }
  if (record.state !== 'running' || elapsed >= length) {
    const c = mainClock(timing, timing.clockAxis.playSeconds);
    return { ...c, phase: 'over', periodId: null, periodLabel: '', robotPhase: null, skipText: null };
  }

  const t = Math.max(0, elapsed);
  const period = timing.periods.find((p) => t >= p.startSec && t < p.endSec) ?? null;
  const c = mainClock(timing, t - skippedBefore(timing, t));
  if (period && skips.has(period.id)) {
    return {
      ...c,
      phase: 'skip',
      periodId: period.id,
      periodLabel: period.label,
      robotPhase: period.robotPhase,
      skipText: formatClock(Math.ceil(period.endSec - t - 1e-9)),
    };
  }
  return {
    ...c,
    phase: 'play',
    periodId: period?.id ?? null,
    periodLabel: period?.label ?? '',
    robotPhase: period?.robotPhase ?? null,
    skipText: null,
  };
}
