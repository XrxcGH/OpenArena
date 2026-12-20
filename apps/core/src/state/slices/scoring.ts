import type { AnyEnvelope, ScoreCorrected, ScoreFinal } from '@fieldside/event-log';
import type { MatchBreakdown, MatchResult, ScoringSlice } from '@fieldside/domain';

function toResult(ev: AnyEnvelope, data: ScoreFinal, supersedes?: string): MatchResult {
  const pack = (data.pack ?? {}) as { breakdown?: MatchBreakdown };
  return {
    matchKey: data.matchKey,
    eventId: ev.id,
    official: data.official,
    source: ev.source,
    sides: data.sides.map((s) => ({ id: s.id, teams: s.teams, score: s.score, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {} })),
    ...(data.result ? { result: data.result } : {}),
    breakdown: pack.breakdown ?? { sides: {}, field: {} },
    committedAt: ev.at,
    ...(supersedes ? { supersedes } : {}),
  };
}

/** Results and corrections. Scorer entries, disputes, and cards are filled in by the scoring lane. */
export function scoringSlice(slice: ScoringSlice, ev: AnyEnvelope): ScoringSlice {
  if (ev.type === 'score.final') {
    const data = ev.data as unknown as ScoreFinal;
    return { ...slice, results: { ...slice.results, [data.matchKey]: toResult(ev, data) } };
  }
  if (ev.type === 'score.corrected') {
    const data = ev.data as unknown as ScoreCorrected;
    const before = slice.results[data.matchKey];
    const after = toResult(ev, data, data.supersedes);
    return {
      ...slice,
      results: { ...slice.results, [data.matchKey]: after },
      corrections: [
        ...slice.corrections,
        {
          matchKey: data.matchKey,
          eventId: ev.id,
          supersedes: data.supersedes,
          reason: data.reason,
          byRole: ev.by ?? 'unknown',
          at: ev.at,
          beforeScores: Object.fromEntries((before?.sides ?? []).map((s) => [s.id, s.score])),
          afterScores: Object.fromEntries(after.sides.map((s) => [s.id, s.score])),
          secondConfirmation: false,
        },
      ],
    };
  }
  return slice;
}
