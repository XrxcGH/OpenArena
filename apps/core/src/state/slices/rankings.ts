import type { AnyEnvelope, RankingsUpdated } from '@openarena/event-log';
import type { RankingRow, RankingsSlice } from '@openarena/domain';

interface RowPack {
  rankingScore?: number;
  matchesCounted?: number;
  tiebreakers?: Record<string, number>;
}

/** The last published standings. The core computes them after every commit and correction and writes `rankings.updated`. */
export function rankingsSlice(slice: RankingsSlice, ev: AnyEnvelope): RankingsSlice {
  if (ev.type !== 'rankings.updated') return slice;
  const data = ev.data as unknown as RankingsUpdated;
  const rows: RankingRow[] = data.rows.map((r) => {
    const p = (r.pack ?? {}) as RowPack;
    return {
      rank: r.rank,
      team: r.team,
      matchesCounted: p.matchesCounted ?? 0,
      wins: r.record?.wins ?? 0,
      losses: r.record?.losses ?? 0,
      ties: r.record?.ties ?? 0,
      rankingScore: p.rankingScore ?? 0,
      tiebreakers: { ...(p.tiebreakers ?? {}) },
    };
  });
  return { standings: { asOfMatch: data.asOfMatch, official: data.official, rows, randomSeed: ev.eventKey } };
}
