/**
 * The match clock, computed from the season pack's periods and clock axis.
 * Pure: the core's runtime timer, every surface's clock, and the sound cues
 * all read the same numbers from here.
 */

import { matchLengthSec, periodAt, type Period, type SeasonPack, type SoundCue } from '@fieldside/schemas';

export interface ClockReading {
  /** Seconds since match start (fractional). */
  elapsedSec: number;
  /** The period now, or null before the start or after the end. */
  period: Period | null;
  /** Seconds the main clock shows. */
  displaySec: number;
  /** True while the main clock holds for a skipped period (a transition); that period shows its own countdown. */
  held: boolean;
  /** Seconds left in the current period. */
  periodRemainingSec: number;
  ended: boolean;
}

/** Seconds of skipped periods that have passed by `elapsedSec`. */
function skippedSoFar(pack: Pick<SeasonPack, 'periods' | 'clockAxis'>, elapsedSec: number): number {
  const skips = new Set(pack.clockAxis.skipsPeriods ?? []);
  let sum = 0;
  for (const p of pack.periods) {
    if (!skips.has(p.id)) continue;
    sum += Math.max(0, Math.min(elapsedSec, p.endSec) - p.startSec);
  }
  return sum;
}

export function readClock(pack: Pick<SeasonPack, 'periods' | 'clockAxis'>, elapsedMs: number): ClockReading {
  const length = matchLengthSec(pack);
  const elapsedSec = Math.max(0, elapsedMs / 1000);
  const ended = elapsedSec >= length;
  const period = ended ? null : periodAt(pack, elapsedSec);
  const counted = Math.min(pack.clockAxis.playSeconds, Math.max(0, Math.min(elapsedSec, length) - skippedSoFar(pack, elapsedSec)));
  const displaySec = pack.clockAxis.direction === 'down' ? pack.clockAxis.playSeconds - counted : counted;
  const held = period !== null && (pack.clockAxis.skipsPeriods ?? []).includes(period.id);
  return { elapsedSec, period, displaySec, held, periodRemainingSec: period ? period.endSec - elapsedSec : 0, ended };
}

/** Period starts in order, then the end of the match (period null). */
export function periodBoundaries(pack: Pick<SeasonPack, 'periods'>): Array<{ atSec: number; period: string | null }> {
  const sorted = [...pack.periods].sort((a, b) => a.startSec - b.startSec);
  return [...sorted.map((p) => ({ atSec: p.startSec, period: p.id })), { atSec: matchLengthSec(pack), period: null }];
}

/** Timed sound cues with `fromSec < atSec <= toSec`, in order. Event-driven cues (atSec null) never appear here. */
export function soundCuesBetween(pack: Pick<SeasonPack, 'sounds'>, fromSec: number, toSec: number): SoundCue[] {
  return pack.sounds
    .filter((s): s is SoundCue & { atSec: number } => s.atSec !== null && s.atSec > fromSec && s.atSec <= toSec)
    .sort((a, b) => a.atSec - b.atSec);
}

/** 2:30, 0:05. Rounds up so the clock reads 0:00 only at the end. */
export function formatClock(sec: number): string {
  const whole = Math.max(0, Math.ceil(sec - 1e-9));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}
