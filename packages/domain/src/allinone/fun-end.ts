/**
 * How a fun match with robots ends by itself, so a forgotten one never holds a
 * field or a screen. Every time comes from the log, so a restart of the core
 * changes none of them.
 */

import { isFunMatch } from '../fun.js';
import type { MatchRecord } from '../state.js';

const MIN = 60_000;
/** How long after LOAD a fun match that never started stays. */
export const FUN_LOADED_MS = 15 * MIN;
/** How long the desk has for SHOW SCORE or END WITHOUT A SCORE after the clock. */
export const FUN_SCORE_MS = 3 * MIN;
/** How long a stopped one stays. */
export const FUN_STOPPED_MS = MIN;

/** Setting up the robots, from LOAD to START. */
export const FUN_SETUP_MS = 4 * MIN;
/** Getting the robots off, and what may go wrong. The next match's robots come onto the field in it too. */
const FUN_AFTER_MS = (1 + 5) * MIN;
/** Selection waits for nobody: a fun match is over this long before it. */
const BEFORE_SELECTION_MS = 2 * MIN;

/** What comes next on the field and cannot wait: a counted match, or the alliance selection. */
export interface FixedThing {
  name: string;
  at: number;
}

/** The latest load and the latest start of a fun match before that. A match loaded in time can still start. @param playMs The match and its result. */
export function funLatest(next: FixedThing, playMs: number, selection = false): { load: number; start: number } {
  const start = next.at - (selection ? BEFORE_SELECTION_MS : 0) - playMs - FUN_AFTER_MS;
  return { load: start - FUN_SETUP_MS, start };
}

/** Shown its score, ended without one, or stopped: the next match may load, and that clears it. */
export const funDone = (r: MatchRecord): boolean => r.state === 'committed' || r.state === 'aborted' || r.endedAt !== undefined;

/** The robots of a fun match nobody saw a driver beside yet. */
export const driversMissing = (r: MatchRecord): string[] => (isFunMatch(r.match) ? r.match.sides.flatMap((s) => s.teams).filter((t) => !r.drivers?.includes(t)) : []);

/** From when the clock of the state it is in counts, in ms. */
const from = (r: MatchRecord): number => Date.parse(r.endedAt ?? r.since ?? '');

/** The matches after a hold that began at `began` ended at `ended`: the clocks of the fun matches stood still. */
export function afterHold(byKey: Record<string, MatchRecord>, began: string, ended: string): Record<string, MatchRecord> {
  if (!Object.values(byKey).some((r) => isFunMatch(r.match))) return byKey;
  return Object.fromEntries(Object.entries(byKey).map(([k, r]) => [k, isFunMatch(r.match) && r.since ? { ...r, heldMs: (r.heldMs ?? 0) + stood(r, began, Date.parse(ended)) } : r]));
}
const stood = (r: MatchRecord, began: string, until: number): number => Math.max(0, until - Math.max(from(r), Date.parse(began)));

/** When OpenArena discards this fun match, in ms, or null while it runs. @param heldAt When the hold that is on now began. */
export function funEndsAt(r: MatchRecord, o: { resultMs: number; now: number; heldAt?: string | null }): number | null {
  // Written, but the core stopped before it was loaded.
  if (r.state === 'scheduled') return 0;
  const wait = r.state === 'running' ? null : r.state === 'loaded' ? FUN_LOADED_MS : r.state === 'aborted' ? FUN_STOPPED_MS : r.state === 'committed' || r.endedAt !== undefined ? o.resultMs : FUN_SCORE_MS;
  const since = from(r);
  return wait === null || !Number.isFinite(since) ? null : since + wait + (r.heldMs ?? 0) + (o.heldAt ? stood(r, o.heldAt, o.now) : 0);
}
