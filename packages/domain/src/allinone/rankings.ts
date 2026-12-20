/**
 * Rankings from committed results, by the season pack's ranking rules and
 * tiebreakers. Tiebreakers are pack data, never code: this file only knows
 * the kinds of key a pack may name.
 */

import type { SeasonPack, Tiebreaker } from '@openarena/schemas';
import type { MatchResult, RankingRow, Standings } from '../results.js';
import { seededRandom } from './random.js';
import { compareTeamNumbers } from './teams.js';

interface Acc {
  team: string;
  counted: number;
  wins: number;
  losses: number;
  ties: number;
  rp: number;
  sums: Record<string, number>;
  maxes: Record<string, number>;
}

const round6 = (x: number) => Math.round(x * 1e6) / 1e6;

/** The random draw value for a team: fixed by the event's seed, so every recompute gives the same order. */
export function randomDraw(seed: string, team: string): number {
  return round6(seededRandom(`${seed}|${team}`)());
}

function keyValue(tb: Tiebreaker, acc: Acc, rankingScore: number, seed: string): number {
  const k = tb.key;
  switch (k.kind) {
    case 'rankingScore':
      return rankingScore;
    case 'average':
      return acc.counted === 0 ? 0 : round6((acc.sums[k.aggregate] ?? 0) / acc.counted);
    case 'total':
      return acc.sums[k.aggregate] ?? 0;
    case 'max':
      return acc.maxes[k.aggregate] ?? 0;
    case 'random':
      return randomDraw(seed, acc.team);
  }
}

/**
 * Standings over `results` (the caller passes the qualification results that
 * count) for every team in `teams`. Surrogate appearances do not count when
 * the pack says so; a disqualified team counts 0 for every key in that match.
 */
export function computeStandings(
  pack: Pick<SeasonPack, 'ranking' | 'scoringSchema'>,
  results: ReadonlyArray<MatchResult>,
  teams: ReadonlyArray<string>,
  options: { seed: string; asOfMatch: string | null; official: boolean },
): Standings {
  const rules = pack.ranking;
  const aggregateIds = pack.scoringSchema.aggregates.map((a) => a.id);
  const accs = new Map<string, Acc>();
  const accFor = (team: string): Acc => {
    let a = accs.get(team);
    if (!a) {
      a = { team, counted: 0, wins: 0, losses: 0, ties: 0, rp: 0, sums: {}, maxes: {} };
      for (const id of aggregateIds) {
        a.sums[id] = 0;
        a.maxes[id] = 0;
      }
      accs.set(team, a);
    }
    return a;
  };
  for (const t of teams) accFor(t);

  for (const r of results) {
    for (const side of r.sides) {
      for (const team of side.teams) {
        if (rules.excludeSurrogate && side.surrogates.includes(team)) continue;
        const a = accFor(team);
        a.counted += 1;
        const dq = side.disqualified.includes(team) && rules.dqCountsZero;
        if (r.result) {
          if (dq) a.losses += 1;
          else if (r.result.tie) a.ties += 1;
          else if (r.result.winner === side.id) a.wins += 1;
          else a.losses += 1;
        }
        if (dq) continue;
        a.rp += Object.values(side.rankingPoints).reduce((x, y) => x + y, 0);
        for (const id of aggregateIds) {
          const v = side.aggregates[id] ?? 0;
          a.sums[id] = (a.sums[id] ?? 0) + v;
          if (v > (a.maxes[id] ?? 0)) a.maxes[id] = v;
        }
      }
    }
  }

  const rows = [...accs.values()].map((a) => {
    const rankingScore = rules.method === 'averageRp' ? (a.counted === 0 ? 0 : round6(a.rp / a.counted)) : a.rp;
    const tiebreakers: Record<string, number> = {};
    for (const tb of rules.tiebreakers) tiebreakers[tb.id] = keyValue(tb, a, rankingScore, options.seed);
    const row: RankingRow = { rank: 0, team: a.team, matchesCounted: a.counted, wins: a.wins, losses: a.losses, ties: a.ties, rankingScore, tiebreakers };
    return row;
  });

  rows.sort((x, y) => {
    if (rules.tiebreakers.length === 0 || rules.tiebreakers[0]!.key.kind !== 'rankingScore') {
      if (x.rankingScore !== y.rankingScore) return y.rankingScore - x.rankingScore;
    }
    for (const tb of rules.tiebreakers) {
      const dx = x.tiebreakers[tb.id] ?? 0;
      const dy = y.tiebreakers[tb.id] ?? 0;
      if (dx !== dy) return tb.order === 'asc' ? dx - dy : dy - dx;
    }
    return compareTeamNumbers(x.team, y.team);
  });
  rows.forEach((r, i) => (r.rank = i + 1));
  return { asOfMatch: options.asOfMatch, official: options.official, rows, randomSeed: options.seed };
}

/** Which tiebreaker separated a row from the one above it, in words, for the standings screen. */
export function separatedBy(pack: Pick<SeasonPack, 'ranking'>, above: RankingRow, row: RankingRow): string | null {
  if (above.rankingScore !== row.rankingScore) return null;
  for (const tb of pack.ranking.tiebreakers) {
    if (tb.key.kind === 'rankingScore') continue;
    if ((above.tiebreakers[tb.id] ?? 0) !== (row.tiebreakers[tb.id] ?? 0)) return tb.label;
  }
  return null;
}
