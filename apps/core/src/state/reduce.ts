/**
 * The pure reducer: state = events.reduce(reduce, initialState()).
 *
 * Composed from one slice reducer per top-level key so lanes own separate
 * files. Slices must be pure and JSON-only, so replaying the same log gives
 * byte-identical canonical JSON.
 */

import { canonicalize, type AnyEnvelope } from '@openarena/event-log';
import { initialState, type OpenArenaState } from '@openarena/domain';
import { alertsSlice } from './slices/alerts.js';
import { matchesSlice } from './slices/matches.js';
import { metaSlice } from './slices/meta.js';
import { modeSlice } from './slices/mode.js';
import { rankingsSlice } from './slices/rankings.js';
import { robotSlice } from './slices/robot.js';
import { scoringSlice } from './slices/scoring.js';
import { eventSlice } from './slices/event.js';
import { teamsSlice } from './slices/teams.js';
import { scheduleSlice } from './slices/schedule.js';
import { opsSlice } from './slices/ops.js';
import { practiceSlice } from './slices/practice.js';
import { playoffsSlice } from './slices/playoffs.js';

type Slices = { [K in keyof OpenArenaState]: (slice: OpenArenaState[K], ev: AnyEnvelope) => OpenArenaState[K] };

export const SLICES: Slices = {
  meta: metaSlice,
  mode: modeSlice,
  matches: matchesSlice,
  scoring: scoringSlice,
  rankings: rankingsSlice,
  alerts: alertsSlice,
  robot: robotSlice,
  event: eventSlice,
  teams: teamsSlice,
  schedule: scheduleSlice,
  ops: opsSlice,
  practice: practiceSlice,
  playoffs: playoffsSlice,
};

export function reduce(state: OpenArenaState, ev: AnyEnvelope): OpenArenaState {
  const next = { ...state };
  for (const key of Object.keys(SLICES) as Array<keyof OpenArenaState>) {
    (next as Record<string, unknown>)[key] = (SLICES[key] as (s: unknown, e: AnyEnvelope) => unknown)(state[key], ev);
  }
  return next;
}

export function replay(events: Iterable<AnyEnvelope>, from: OpenArenaState = initialState()): OpenArenaState {
  let state = from;
  for (const ev of events) state = reduce(state, ev);
  return state;
}

/** Canonical JSON of the state, for replay checks and snapshots. */
export function stateDigestInput(state: OpenArenaState): string {
  return canonicalize(state);
}
