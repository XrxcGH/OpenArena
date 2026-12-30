/** Best of the day: the highest score and the biggest climb in the rankings, from posted results only. */

import type { SeasonPack } from '@openarena/schemas';
import { isPlayoffLevel, isPracticeMatch } from '../match.js';
import type { OpenArenaState } from '../state.js';
import { qualificationStandings } from './unposted.js';

/** Before this many posted matches a best says little. */
export const BEST_FROM_MATCHES = 6;
/** So many matches with the same highest score are named. */
const NAMED = 3;

export interface BestOfDay {
  /** The day it is about, from midnight to midnight. */
  day: { from: number; to: number };
  high: { score: number; playoff: boolean; sides: Array<{ matchKey: string; side: string; teams: string[] }>; more: number };
  climb: { team: string; from: number; to: number } | null;
}

/** Whether this is about the day it is now: in the morning the one of the day before is over. */
export const bestIsToday = (best: Pick<BestOfDay, 'day'> | null | undefined, now: number): boolean => best != null && now >= best.day.from && now < best.day.to;

/** `state` holds posted results only (withoutUnposted). Null while there is too little to say. */
export function bestOfDay(state: OpenArenaState, pack: SeasonPack | null, day: { from: number; to: number }): BestOfDay | null {
  const { results, disputes } = state.scoring;
  const posted = Object.values(state.matches.byKey)
    .filter((r) => r.state === 'posted' && !isPracticeMatch(r.match) && results[r.match.matchKey])
    .sort((a, b) => (a.postedSeq ?? 0) - (b.postedSeq ?? 0));
  const at = (r: (typeof posted)[number]) => Date.parse(r.postedAt ?? '');
  const today = posted.filter((r) => at(r) >= day.from && at(r) < day.to);
  if (today.length < BEST_FROM_MATCHES) return null;

  const open = new Set(disputes.filter((d) => d.state === 'disputed').map((d) => d.matchKey));
  const clean = today.filter((r) => {
    const res = results[r.match.matchKey]!;
    return !open.has(r.match.matchKey) && !res.cards?.length && res.sides.every((s) => s.disqualified.length === 0);
  });
  const all = clean.flatMap((r) => results[r.match.matchKey]!.sides.map((s) => ({ matchKey: r.match.matchKey, side: s.id, teams: s.teams, score: s.score, playoff: isPlayoffLevel(r.match.level) })));
  if (all.length === 0) return null;
  const score = Math.max(...all.map((s) => s.score));
  const best = all.filter((s) => s.score === score);
  return {
    day,
    high: { score, playoff: best.some((s) => s.playoff), sides: best.slice(0, NAMED).map(({ matchKey, side, teams }) => ({ matchKey, side, teams })), more: Math.max(0, best.length - NAMED) },
    climb: pack ? climbOf(state, pack, posted, day.from) : null,
  };
}

/** From the rank at the start of the day. On the first day: from the first moment when every team had played. */
function climbOf(state: OpenArenaState, pack: SeasonPack, posted: ReadonlyArray<OpenArenaState['matches']['byKey'][string]>, from: number): BestOfDay['climb'] {
  const quals = posted.filter((r) => r.match.level === 'qualification');
  const keys = (list: typeof quals) => list.map((r) => r.match.matchKey);
  let before = keys(quals.filter((r) => Date.parse(r.postedAt ?? '') < from));
  if (before.length === 0) {
    const wait = new Set(Object.values(state.matches.byKey).filter((r) => r.match.level === 'qualification').flatMap((r) => r.match.sides.flatMap((s) => s.teams)));
    const n = quals.findIndex((r) => {
      for (const s of r.match.sides) for (const t of s.teams) wait.delete(t);
      return wait.size === 0;
    });
    if (n < 0) return null;
    before = keys(quals.slice(0, n + 1));
  }
  const ranks = (list: string[]) => qualificationStandings(state, Object.fromEntries(list.map((k) => [k, state.scoring.results[k]!])), pack, state.event.settings?.eventKey ?? state.meta.eventKey ?? '').rows.filter((r) => r.matchesCounted > 0);
  const was = new Map(ranks(before).map((r) => [r.team, r.rank]));
  const moved = ranks(keys(quals)).flatMap((r) => (was.has(r.team) ? [{ team: r.team, from: was.get(r.team)!, to: r.rank }] : []));
  const top = moved.sort((a, b) => b.from - b.to - (a.from - a.to) || a.to - b.to)[0];
  return top && top.from > top.to ? top : null;
}
