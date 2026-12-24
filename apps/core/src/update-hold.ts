/**
 * What this core says about an update of OpenArena: whether a match is loaded
 * or running, whether the emergency banner is up, and whether an event is in
 * progress. "No event" also means that no event of today is open, no saved
 * match waits for its post, no restore is under way, and no tablet is
 * connected (owner decision H1). A backup is written in one go while nothing
 * else runs, so none is ever under way here. The desktop app reads it from
 * every heartbeat and never installs against it. What is not sure counts as
 * in progress.
 */

import { bracketView, isPracticeMatch, matchName, says, updateWaitsFor, updateWaitsForPost, type EventSettings, type MatchState, type OpenArenaState } from '@openarena/domain';

export interface UpdateHold {
  /** A match is loaded or running, or a robot bench test runs. */
  match: boolean;
  /** What is on the field, by name. Null with `match` false. */
  onField: string | null;
  emergency: boolean;
  /** A restore is staged or running. Nothing gives way to it. */
  restore: boolean;
  /** Why an update that nobody asked for waits, as one short sentence, or null. */
  waits: string | null;
  /** Of every event on this computer. none: the Events home. before: in setup, or ahead of its first day with no schedule. */
  event: 'none' | 'before' | 'inProgress' | 'finished';
  /** The newest backup has everything in the open event, or no event is open. */
  backedUp: boolean;
  /** A stop for an update makes a backup of the open event first. */
  backsUp: boolean;
  /** The last day of the open event is over, or no event is open. */
  lastDayOver: boolean;
  /** When the first day of the next closed event may begin somewhere on earth, in milliseconds, or null. */
  nextStart: number | null;
}

/** The days of an event on this computer that is not open. unknown: it was used in the last days, and its settings cannot be read. */
export type OtherEvent = Pick<EventSettings, 'startDate' | 'endDate' | 'timeZone'> | 'unknown';

export interface HoldFacts {
  /** No event is open, and none failed to open. */
  home: boolean;
  /** The open event's settings once its setup is complete, or null. */
  event: Pick<EventSettings, 'startDate' | 'endDate' | 'timeZone'> | null;
  benchRunning: boolean;
  restore: boolean;
  /** Referee and scorer tablets heard from in the last seconds. */
  tablets: number;
  backedUp: boolean;
  backsUp: boolean;
  /** Every event that is set up and not open. Null: the events folder cannot be read. */
  others: readonly OtherEvent[] | null;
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

const DAY_MS = 86_400_000;
/** A match nobody finished holds the event for this long after its last day. */
const LEFT_OVER_MS = 7 * DAY_MS;
const dayMs = (day: string): number => Date.parse(`${day}T00:00:00Z`);

/** By its dates alone: from its first day until a whole day after its last one. A date that cannot be read counts. */
function onNow(e: OtherEvent, now: Date): boolean {
  if (e === 'unknown') return true;
  const today = dayMs(dayThere(now, e.timeZone));
  return !(today < dayMs(e.startDate) || today > dayMs(e.endDate) + DAY_MS);
}

function progressOf(state: OpenArenaState, f: HoldFacts): UpdateHold['event'] {
  if (f.home) return 'none';
  const real = Object.values(state.matches.byKey).filter((r) => !isPracticeMatch(r.match));
  const started = real.length > 0 || state.schedule.publishedLevels.length > 0;
  if (!f.event) return started ? 'inProgress' : 'before';
  const today = dayMs(dayThere(f.now, f.event.timeZone));
  // On the last day the awards come after the final, so the day itself has to be over too.
  if (today > dayMs(f.event.endDate) && state.playoffs.bracket.published && bracketView(state)?.done && !real.some((r) => OPEN.includes(r.state))) return 'finished';
  // A whole day after the last one, so an evening that runs past midnight is still the event.
  const over = today - dayMs(f.event.endDate);
  if (over > LEFT_OVER_MS || (over > DAY_MS && real.every((r) => OVER.includes(r.state)))) return 'finished';
  if (started) return 'inProgress';
  return today < dayMs(f.event.startDate) ? 'before' : 'inProgress';
}

export function updateHold(state: OpenArenaState, f: HoldFacts): UpdateHold {
  const onField = Object.values(state.matches.byKey).find((r) => ON_FIELD.includes(r.state));
  // An event that is closed for the night is still an event.
  const elsewhere = f.others === null || f.others.some((e) => onNow(e, f.now));
  const starts = (f.others ?? []).flatMap((e) => (e === 'unknown' ? [] : [dayMs(e.startDate) - 14 * 3_600_000])).filter((ms) => ms > f.now.getTime());
  const event = elsewhere ? 'inProgress' : progressOf(state, f);
  const unposted = Object.values(state.matches.byKey).find((r) => r.state === 'committed' && !isPracticeMatch(r.match));
  const waits = unposted ? updateWaitsForPost(matchName(unposted.match)) : event === 'inProgress' ? says('update.event') : f.tablets > 0 ? says('update.tablets') : null;
  return {
    match: onField !== undefined || f.benchRunning,
    onField: onField ? matchName(onField.match) : f.benchRunning ? 'A robot bench test' : null,
    emergency: state.alerts.emergency !== null,
    restore: f.restore,
    waits,
    event,
    backedUp: f.home || f.backedUp,
    backsUp: f.backsUp,
    lastDayOver: f.home || (f.event !== null && dayMs(dayThere(f.now, f.event.timeZone)) > dayMs(f.event.endDate)),
    nextStart: starts.length > 0 ? Math.min(...starts) : null,
  };
}

/** Why an update may not start now, or null. `asked`: an admin chose it. An event, a match without its post, and tablets give way to that. */
export function updateRefusal(hold: UpdateHold, asked: boolean): string | null {
  if (hold.match) return updateWaitsFor(hold.onField ?? 'A match');
  if (hold.emergency) return says('update.emergency');
  if (hold.restore) return says('update.restore');
  return asked ? null : hold.waits;
}
