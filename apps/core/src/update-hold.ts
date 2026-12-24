/**
 * What this core says about an update of OpenArena: whether a match is loaded
 * or running, whether the emergency banner is up, and whether an event is in
 * progress. The desktop app reads it from every heartbeat and never installs
 * against it. What is not sure counts as in progress.
 */

import { bracketView, isPracticeMatch, says, type EventSettings, type MatchState, type OpenArenaState } from '@openarena/domain';

export interface UpdateHold {
  /** A match is loaded or running, or a robot bench test runs. */
  match: boolean;
  emergency: boolean;
  /** none: the Events home. before: in setup, or ahead of its first day with no schedule. */
  event: 'none' | 'before' | 'inProgress' | 'finished';
  /** The newest backup has everything in the open event, or no event is open. */
  backedUp: boolean;
}

export interface HoldFacts {
  /** No event is open, and none failed to open. */
  home: boolean;
  /** The open event's settings once its setup is complete, or null. */
  event: Pick<EventSettings, 'startDate' | 'endDate' | 'timeZone'> | null;
  benchRunning: boolean;
  backedUp: boolean;
  now: Date;
}

const ON_FIELD: readonly MatchState[] = ['loaded', 'running'];
const OVER: readonly MatchState[] = ['posted', 'aborted'];
/** States with work left. A scheduled one may stay behind for good, such as a third final. */
const OPEN: readonly MatchState[] = ['loaded', 'running', 'scoring', 'underReview', 'committed', 'replayPending'];

/** The day on the event's clock, as 2027-03-13. */
function dayThere(now: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

const dayMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);

function progressOf(state: OpenArenaState, f: HoldFacts): UpdateHold['event'] {
  if (f.home) return 'none';
  const real = Object.values(state.matches.byKey).filter((r) => !isPracticeMatch(r.match));
  const started = real.length > 0 || state.schedule.publishedLevels.length > 0;
  if (!f.event) return started ? 'inProgress' : 'before';
  if (state.playoffs.bracket.published && bracketView(state)?.done && !real.some((r) => OPEN.includes(r.state))) return 'finished';
  const today = dayMs(dayThere(f.now, f.event.timeZone));
  // A whole day after the last one, so an evening that runs past midnight is still the event.
  if (today > dayMs(f.event.endDate) + 86_400_000 && real.every((r) => OVER.includes(r.state))) return 'finished';
  if (started) return 'inProgress';
  return today < dayMs(f.event.startDate) ? 'before' : 'inProgress';
}

export const updateHold = (state: OpenArenaState, f: HoldFacts): UpdateHold => ({
  match: f.benchRunning || Object.values(state.matches.byKey).some((r) => ON_FIELD.includes(r.state)),
  emergency: state.alerts.emergency !== null,
  event: progressOf(state, f),
  backedUp: f.home || f.backedUp,
});

/** Why an update may not start now, or null. `asked`: an admin chose it, which only an event in progress gives way to. */
export function updateRefusal(hold: UpdateHold, asked: boolean): string | null {
  if (hold.match) return says('update.match');
  if (hold.emergency) return says('update.emergency');
  return hold.event === 'inProgress' && !asked ? says('update.event') : null;
}
