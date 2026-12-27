/**
 * The core's time on this page. The desk may run on a second computer whose clock differs, so every clock, estimate,
 * and warning here goes by the core, never by this computer. The state poll brings the core's time to the second; when
 * it does not fit, somebody set one of the two clocks and the core is asked for its exact time.
 */

import { endAfter } from './link.js';

let offset = 0;
/** The core's exact time was read at least once. */
let measured = false;
let measuring = false;

/** An answer of the core gave its time, at least to a second or two. */
let known = false;
export const coreTimeKnown = (): boolean => known;

/** The core's time, in ms. */
export const coreNow = (): number => Date.now() + offset;

/** How far the core's clock was set since a match started, by its start. It comes with the exact time, so the two always fit. */
let moved: Record<string, number> = {};

/** When a match started by the core's clock as it is now, in ms. */
export const startMs = (startedAt: string): number => Date.parse(startedAt) + (moved[startedAt] ?? 0);

/** How far the answer's whole second may lie behind the time this page counts, with the way here. */
const FITS_MS = { ahead: 500, behind: 2500 };
/** An answer that took longer says too little about the time. */
const SLOW_MS = 2000;
/** An answer is never this late, so a clock was set. */
const ROUGH_MS = 5000;

/** Call with the core's time from each state answer. Reads the exact time at the start, and again after a clock was set. */
export async function followCore(answeredAt: number): Promise<void> {
  const behind = coreNow() - answeredAt;
  if (measuring || (measured && !(behind < -FITS_MS.ahead || behind > FITS_MS.behind))) return;
  // The state answer is right to a second or two: far better than another computer's own clock while the exact time is read.
  if (Number.isFinite(answeredAt) && (!measured || Math.abs(behind) > ROUGH_MS)) offset = answeredAt + 500 - Date.now();
  known ||= Number.isFinite(answeredAt);
  measuring = true;
  try {
    const sent = Date.now();
    const tick = performance.now();
    const res = await fetch('/api/time', { cache: 'no-store', signal: endAfter(SLOW_MS) });
    const { now, moved: by } = (await res.json()) as { now: number; moved?: Record<string, number> };
    const took = performance.now() - tick;
    if (!Number.isFinite(now) || took > SLOW_MS) return;
    offset = now - (sent + took / 2);
    moved = by ?? {};
    measured = true;
  } catch {
    // The next state answer asks again.
  } finally {
    measuring = false;
  }
}
