/** The marks that stop the autopilot, and the page of a ceremony: when each was set, and whether it still counts. */

import { newestStart, type CrowdSettings, type OpenArenaState } from '@openarena/domain';
import { ulidTime, type AnyEnvelope } from '@openarena/event-log';
import { eventMidnight } from './desk/sessionEnd.js';

export interface EventDay {
  from: number;
  to: number;
}

/** From midnight to midnight at the event. */
export function eventDay(now: number, tz: string | null | undefined): EventDay {
  const to = eventMidnight(new Date(now), tz).getTime();
  // 26 hours back is the evening before, also on a day of 23 or 25 hours.
  return { from: eventMidnight(new Date(to - 26 * 3_600_000), tz).getTime(), to };
}

export interface Marks {
  paused: number | null;
  held: number | null;
  ceremony: number | null;
}

/** Every mark ends at midnight. HELD and a ceremony end with the next match that starts, and a ceremony with alliance selection too. */
export function marksOn(s: CrowdSettings, state: Pick<OpenArenaState, 'matches' | 'playoffs'>, raisedAt: number | null, day: EventDay): Marks {
  const today = (at: number | null | undefined): number | null => (at != null && at >= day.from && at < day.to ? at : null);
  const last = newestStart(state.matches.byKey);
  // One of a later day is from before the clock was set back.
  const resumed = s.resumedAt != null && s.resumedAt < day.to ? s.resumedAt : -Infinity;
  const untilStart = (at: number | null, starts = 0) => (last > starts ? null : at);
  const stopped = Math.max(today(s.pausedAt) ?? -Infinity, today(raisedAt) ?? -Infinity);
  const selection = state.playoffs?.selection;
  const ceremony = untilStart(today(s.ceremonyAt), s.ceremonyStarts);
  const picked = ceremony !== null && (selection?.status === 'open' || (selection?.finalEventId != null && ulidTime(selection.finalEventId) >= ceremony));
  return {
    paused: s.autopilot && stopped > resumed ? stopped : null,
    held: untilStart(today(s.heldAt), s.heldStarts),
    ceremony: picked ? null : ceremony,
  };
}

/** When the last emergency message went up, from the log. Reads each line once. */
export class LastRaised {
  #read = 0;
  #at: number | null = null;

  constructor(private readonly recent: () => readonly AnyEnvelope[]) {}

  at(): number | null {
    const events = this.recent();
    if (events.length < this.#read) [this.#read, this.#at] = [0, null];
    for (; this.#read < events.length; this.#read += 1) if (events[this.#read]!.type === 'emergency.raised') this.#at = Date.parse(events[this.#read]!.at);
    return this.#at;
  }
}
