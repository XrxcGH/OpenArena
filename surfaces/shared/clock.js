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
 * @typedef {{ id: string, label: string, startSec: number, endSec: number, robotPhase: 'auto' | 'teleop' | null }} Period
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
 * @param {Timing | null} timing The season's periods and clock axis, or null when no season is loaded.
 * @param {{ state: string, startedAt: string | null, period: string | null }} record The match record from public state.
 * @param {number} nowMs The core's clock, in ms since the epoch.
 * @returns {ClockView}
 */
export function clockView(timing, record, nowMs) {
  const started = record.startedAt ? Date.parse(record.startedAt) : NaN;
  const elapsed = Number.isFinite(started) ? (nowMs - started) / 1000 : 0;

  if (!timing || timing.periods.length === 0) {
    // No season: count up from the start so the screen still moves.
    const running = record.state === 'running';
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
    return { text: '0:00', seconds: 0, phase: 'stopped', periodId: null, periodLabel: '', robotPhase: null, skipText: null };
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
