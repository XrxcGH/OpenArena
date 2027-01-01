/**
 * The pure reducer: state = events.reduce(reduce, initialState()).
 *
 * Composed from one slice reducer per top-level key so lanes own separate
 * files. Slices must be pure and JSON-only, so replaying the same log gives
 * byte-identical canonical JSON.
 */

import { canonicalize, type AnyEnvelope, type MatchLoaded } from '@openarena/event-log';
import { afterHold, clocksStand, initialState, nextMatchState, wasStarted, withCorrectedBracket, withNewLineup, withPlayoffOutcomes, withPlayoffRules, type OpenArenaState } from '@openarena/domain';
import type { PlayoffFormat } from '@openarena/schemas';
import { BUILTIN_PACKS } from '../allinone/packs.js';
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
import { pitsSlice } from './slices/pits.js';
import { callsSlice } from './slices/calls.js';
import { holdSlice } from './slices/hold.js';
import { crewSlice } from './slices/crew.js';

/** `crew` is folded apart from these: it needs the matches, and an event without one has no such key. `stops` comes from no log. */
type Key = Exclude<keyof OpenArenaState, 'crew' | 'stops' | 'breaks'>;
type Slices = { [K in Key]: (slice: OpenArenaState[K], ev: AnyEnvelope, format: PlayoffFormat | null) => OpenArenaState[K] };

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
  pits: pitsSlice,
  hold: holdSlice,
  calls: callsSlice,
};

/** The playoff formats of the event's season, for a bracket saved without its finals rule. */
const seasonFormats = (state: OpenArenaState) => BUILTIN_PACKS.find((p) => p.packId === state.event?.settings?.seasonPackId)?.playoffFormats;

/** A match that was started is a replay at every later load. An earlier version forgot it at the second one. */
function stillReplay(state: OpenArenaState, ev: AnyEnvelope): AnyEnvelope {
  const d = ev.data as unknown as MatchLoaded;
  const record = state.matches.byKey[d.matchKey];
  return d.isReplay || !record || !wasStarted(record) || !nextMatchState(record.state, 'load').ok ? ev : { ...ev, data: { ...ev.data, isReplay: true } };
}

export function reduce(state: OpenArenaState, ev: AnyEnvelope): OpenArenaState {
  if (ev.type === 'match.loaded') ev = stillReplay(state, ev);
  const next = { ...state };
  const format = state.playoffs?.bracket.format ?? null;
  for (const key of Object.keys(SLICES) as Key[]) {
    (next as Record<string, unknown>)[key] = (SLICES[key] as (s: unknown, e: AnyEnvelope, f: PlayoffFormat | null) => unknown)(state[key], ev, format);
  }
  if (ev.type === 'desk.hold.ended' && state.hold) next.matches = { ...next.matches, byKey: afterHold(next.matches.byKey, state.hold.from ?? state.hold.at, ev.at) };
  // Worked out from the banner's own line, so the banner never waits for it, and a restart reads the same.
  if (ev.type === 'emergency.raised' && next.playoffs) next.playoffs = clocksStand(next.playoffs, ev.at);
  const crew = crewSlice(state.crew, ev, state.matches);
  if (crew) next.crew = crew;
  // A bracket an earlier version published names no finals rule; it is worked out here.
  if (ev.type === 'playoff.bracket.published') return withPlayoffRules(next, seasonFormats(next));
  if (ev.type === 'alliances.final' || ev.type === 'alliances.lineup.set') return withNewLineup(next, ev);
  // A log from before the outcome was stored names no disqualification that decided a playoff match; it is worked out here.
  if (ev.type === 'score.final') return withPlayoffOutcomes(next);
  if (ev.type !== 'score.corrected') return next;
  // A correction that changes who won takes the old winner back; the bracket events after it name the new one.
  const corrected = withPlayoffOutcomes(next);
  return ev.source === 'openarena' ? withCorrectedBracket(state, corrected, (ev.data as unknown as { matchKey: string }).matchKey) : corrected;
}

export function replay(events: Iterable<AnyEnvelope>, from: OpenArenaState = initialState()): OpenArenaState {
  // The same for a snapshot from before they were stored.
  let state = withPlayoffOutcomes(withPlayoffRules(from, seasonFormats(from)));
  for (const ev of events) state = reduce(state, ev);
  return state;
}

/** Canonical JSON of the state, for replay checks and snapshots. */
export function stateDigestInput(state: OpenArenaState): string {
  return canonicalize(state);
}
