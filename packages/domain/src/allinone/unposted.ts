/**
 * What the public may see while a committed result waits for the desk to post
 * it: the state with that result, and everything that follows from it, left
 * out. Worked out from the full state each time; nothing is stored.
 */

import type { SeasonPack } from '@openarena/schemas';
import type { MatchResult, Standings } from '../results.js';
import type { OpenArenaState } from '../state.js';
import { isPracticeMatch } from '../match.js';
import { unpostedPlayoffMatches, withoutPlayoffResults } from './playoffs.js';
import { computeStandings } from './rankings.js';

/** Standings over the committed qualification `results`, for every team listed or scheduled. */
export function qualificationStandings(state: Pick<OpenArenaState, 'matches' | 'teams'>, results: Readonly<Record<string, MatchResult>>, pack: SeasonPack, seed: string): Standings {
  const quals = state.matches.order.filter((k) => state.matches.byKey[k]!.match.level === 'qualification');
  const counted = quals.filter((k) => results[k]);
  const teams = [...new Set([...state.teams.order, ...quals.flatMap((k) => state.matches.byKey[k]!.match.sides.flatMap((s) => s.teams))])];
  return computeStandings(pack, counted.map((k) => results[k]!), teams, { seed, asOfMatch: counted.at(-1) ?? null, official: true });
}

/**
 * Matches committed and still on their field, waiting for the desk to post
 * them. A field system's results, practice, and a match the field has moved on
 * from without a post (an earlier version allowed it) never wait.
 */
export function unpostedMatches(state: OpenArenaState): ReadonlySet<string> {
  if (state.mode.fieldMode !== 'allInOne') return new Set();
  const waits = (k: string | null): k is string => {
    const record = k === null ? undefined : state.matches.byKey[k];
    return record?.state === 'committed' && !isPracticeMatch(record.match);
  };
  return new Set(Object.values(state.matches.onField).filter(waits));
}

/** The state without the results that wait for the post, and without the rankings, bracket moves, and matches that came of them. The same state when none waits. */
export function withoutUnposted(state: OpenArenaState, pack: SeasonPack | null): OpenArenaState {
  const waiting = unpostedMatches(state);
  if (waiting.size === 0) return state;
  const results = Object.fromEntries(Object.entries(state.scoring.results).filter(([k]) => !waiting.has(k)));
  let next: OpenArenaState = { ...state, scoring: { ...state.scoring, results } };
  if ([...waiting].some((k) => state.matches.byKey[k]!.match.level === 'qualification')) {
    const standings = pack ? qualificationStandings(state, results, pack, state.event.settings?.eventKey ?? state.meta.eventKey ?? '') : null;
    next = { ...next, rankings: { standings: standings?.asOfMatch ? standings : null } };
  }
  return withoutPlayoffResults(next, waiting, unpostedPlayoffMatches(state, waiting));
}
