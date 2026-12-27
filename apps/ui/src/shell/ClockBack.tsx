/** A running match whose start lies in the future: somebody set the computer clock back while no core ran, so no match clock is right, and it may not end by itself. */

import { andList, matchName, type OpenArenaState } from '@openarena/domain';
import { startMs } from '../lib/coreClock.js';

/** More than two clocks that read a moment apart. */
const AHEAD_MS = 5000;

/** `now` is the time of the core, which wrote the start. Without it there is nothing to compare, so no warning. */
export function clockBackSays(state: Pick<OpenArenaState, 'matches'>, now = NaN): string | null {
  const names = Object.values(state.matches.byKey)
    .filter((r) => r.state === 'running' && startMs(r.startedAt ?? '') > now + AHEAD_MS)
    .map((r) => matchName(r.match));
  if (names.length === 0) return null;
  return `The clock of the OpenArena computer was set back while ${andList(names)} ran, so the match clock is wrong and the match may not end by itself. Time it by hand, and end or stop it on Matches.`;
}

export function ClockBackNotice({ state, now }: { state: OpenArenaState; now: number | undefined }) {
  const says = clockBackSays(state, now);
  return says ? (
    <div className="desk-status-card" role="alert">
      <span className="badge err">Clock set back</span>
      <span>{says}</span>
    </div>
  ) : null;
}
