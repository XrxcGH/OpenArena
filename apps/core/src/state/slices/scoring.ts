import type { AnyEnvelope, DeskPracticeClosed, DeskSettingsApplied, DeskScoreDispute, DeskScoreDqMarked, DeskScoreFoulsChecked, DeskScoreStationLost, EventModeSet, MatchLoaded, ScoreCorrected, ScoreFinal, ScoreReviewDecided, ScoreScorerCommitted } from '@openarena/event-log';
import { HEAD_REFEREE_STATION, RECOUNT_TOLD, correctionChanges, setOver, withRecount, type CommitPack, type EntryValue, type MatchBreakdown, type MatchResult, type ScoringSlice, type StationEntry } from '@openarena/domain';

/** The private `pack` of `score.scorer.committed` as OpenArena writes it. */
export interface StationPack {
  stationId: string;
  /** The tablet's own id, so a tablet whose storage was cleared starts a fresh sequence. */
  device: string;
  seq: number;
  flat: Record<string, EntryValue>;
  enteredAt: string;
  /** Sent with Send final: this station is done with the match. Absent on a working entry. */
  final?: true;
  /** On a head referee entry: a foul count changed, so Fouls checked no longer holds. */
  foulsChanged?: true;
  /** On a head referee entry: the newest foul taps counted in it, so one sent again counts once. Absent before beta 9. */
  taps?: string[];
  /** On a head referee entry: the values this entry set, also when one is the same as before. Absent before beta 9. */
  set?: string[];
}

export const seqKey = (stationId: string, device: string) => `${stationId}|${device}`;

function toResult(ev: AnyEnvelope, data: ScoreFinal, supersedes?: string): MatchResult {
  const pack = (data.pack ?? {}) as Partial<CommitPack> & { breakdown?: MatchBreakdown };
  return {
    matchKey: data.matchKey,
    eventId: ev.id,
    official: data.official,
    source: ev.source,
    sides: data.sides.map((s) => ({
      id: s.id,
      teams: s.teams,
      score: s.score,
      disqualified: [...(pack.dq?.[s.id] ?? [])],
      surrogates: [...(pack.surrogates?.[s.id] ?? [])],
      rankingPoints: { ...(pack.rp?.[s.id] ?? {}) },
      aggregates: { ...(pack.aggregates?.[s.id] ?? {}) },
    })),
    ...(data.result ? { result: data.result } : {}),
    ...(data.outcome ? { outcome: data.outcome } : {}),
    breakdown: pack.breakdown ?? { sides: {}, field: {} },
    committedAt: ev.at,
    ...(supersedes ? { supersedes } : {}),
    ...(pack.cards ? { cards: pack.cards } : {}),
    ...(pack.playedScores ? { playedScores: pack.playedScores } : {}),
  };
}

function withoutMatch<T>(map: Record<string, T>, matchKey: string): Record<string, T> {
  if (!(matchKey in map)) return map;
  const next = { ...map };
  delete next[matchKey];
  return next;
}

/** The slice with Fouls checked cleared for a match, and with `marks` its disqualification marks too. A log without them gives the same state as before. */
function clearReferee(slice: ScoringSlice, matchKey: string, marks: boolean): ScoringSlice {
  const next = { ...slice };
  if (slice.foulsChecked) next.foulsChecked = withoutMatch(slice.foulsChecked, matchKey);
  if (marks && slice.dqMarks) next.dqMarks = withoutMatch(slice.dqMarks, matchKey);
  return next;
}

/** Scorer entries, committed results, corrections, disputes, and held entries. */
export function scoringSlice(slice: ScoringSlice, ev: AnyEnvelope): ScoringSlice {
  switch (ev.type) {
    case 'score.scorer.committed': {
      const data = ev.data as unknown as ScoreScorerCommitted;
      const p = data.pack as unknown as StationPack;
      if (p.foulsChanged === true) slice = clearReferee(slice, data.matchKey, false);
      const byStation = slice.entries[data.matchKey] ?? {};
      const returns = slice.returns?.[data.matchKey] ?? 0;
      // The order of the log says whether a scorer's value is newer than the head referee's.
      const finalReturns = p.final === true ? returns : byStation[p.stationId]?.finalReturns;
      const order = p.stationId === HEAD_REFEREE_STATION ? { over: setOver(p.flat ?? {}, Array.isArray(p.set) ? p.set : undefined, byStation) } : returns > 0 ? { returns, ...(finalReturns ? { finalReturns } : {}) } : {};
      const entry: StationEntry = { matchKey: data.matchKey, stationId: p.stationId, side: data.side, rev: data.rev, seq: p.seq, values: {}, flat: { ...p.flat }, enteredAt: p.enteredAt, ...(p.final === true ? { final: true as const } : {}), ...(typeof p.device === 'string' ? { device: p.device } : {}), ...(Array.isArray(p.taps) ? { taps: p.taps } : {}), ...order };
      const entries = { ...slice.entries, [data.matchKey]: { ...byStation, [p.stationId]: entry } };
      // An entry written without tablet delivery fields (an older or imported log) keeps no sequence.
      if (typeof p.device !== 'string' || typeof p.seq !== 'number' || !Number.isFinite(p.seq)) return { ...slice, entries };
      const key = seqKey(p.stationId, p.device);
      return { ...slice, entries, stationSeq: { ...slice.stationSeq, [key]: Math.max(slice.stationSeq[key] ?? 0, p.seq) } };
    }
    case 'desk.score.stationLost': {
      const d = ev.data as unknown as DeskScoreStationLost;
      return { ...slice, lost: { ...slice.lost, [d.matchKey]: { ...(slice.lost[d.matchKey] ?? {}), [d.stationId]: d.reason } } };
    }
    case 'desk.score.dqMarked': {
      const d = ev.data as unknown as DeskScoreDqMarked;
      const others = (slice.dqMarks?.[d.matchKey] ?? []).filter((t) => t !== d.team);
      return { ...clearReferee(slice, d.matchKey, false), dqMarks: { ...(slice.dqMarks ?? {}), [d.matchKey]: d.marked ? [...others, d.team] : others } };
    }
    case 'desk.score.foulsChecked': {
      const d = ev.data as unknown as DeskScoreFoulsChecked;
      if (!d.checked) return clearReferee(slice, d.matchKey, false);
      return { ...slice, foulsChecked: { ...(slice.foulsChecked ?? {}), [d.matchKey]: { byRole: d.byRole, at: ev.at } } };
    }
    case 'match.loaded': {
      // A replay is scored fresh.
      const d = ev.data as unknown as MatchLoaded;
      if (!d.isReplay) return slice;
      return { ...clearReferee(slice, d.matchKey, true), entries: withoutMatch(slice.entries, d.matchKey), lost: withoutMatch(slice.lost, d.matchKey), returned: withoutMatch(slice.returned ?? {}, d.matchKey) };
    }
    case 'score.review.started':
      return { ...slice, returned: withoutMatch(slice.returned ?? {}, (ev.data as { matchKey: string }).matchKey) };
    case 'score.review.decided': {
      const d = ev.data as unknown as ScoreReviewDecided;
      // Played or scored again, the fouls need another look. A send back keeps the disqualification marks.
      if (d.decision === 'replay' || d.decision === 'returned') slice = clearReferee(slice, d.matchKey, d.decision === 'replay');
      if (d.decision !== 'returned') return { ...slice, returned: withoutMatch(slice.returned ?? {}, d.matchKey) };
      // Sent back to the scorers: every station is working again, so no entry still counts as sent final.
      const returned = { ...(slice.returned ?? {}), [d.matchKey]: typeof d.reason === 'string' ? d.reason : '' };
      const returns = { ...(slice.returns ?? {}), [d.matchKey]: (slice.returns?.[d.matchKey] ?? 0) + 1 };
      const byStation = slice.entries[d.matchKey];
      if (!byStation) return { ...slice, returned, returns };
      const reopened: Record<string, StationEntry> = {};
      for (const [stationId, entry] of Object.entries(byStation)) {
        const { final: _final, ...rest } = entry;
        reopened[stationId] = rest;
      }
      return { ...slice, returned, returns, entries: { ...slice.entries, [d.matchKey]: reopened } };
    }
    case 'event.mode.set': {
      const d = ev.data as unknown as EventModeSet;
      if (d.fieldMode !== 'linked') return slice;
      const held = [...slice.held];
      const entries: ScoringSlice['entries'] = {};
      for (const [matchKey, byStation] of Object.entries(slice.entries)) {
        if (slice.results[matchKey]) entries[matchKey] = byStation;
        else held.push(...Object.values(byStation));
      }
      return { ...slice, entries, held };
    }
    case 'score.final': {
      const data = ev.data as unknown as ScoreFinal;
      return { ...clearReferee(slice, data.matchKey, true), ...(ev.by ? { committedBy: { ...(slice.committedBy ?? {}), [data.matchKey]: ev.by } } : {}), results: { ...slice.results, [data.matchKey]: toResult(ev, data) } };
    }
    case 'score.corrected': {
      const data = ev.data as unknown as ScoreCorrected & { secondConfirmation?: boolean };
      const before = slice.results[data.matchKey];
      const after = toResult(ev, data, data.supersedes);
      const out = after.sides.flatMap((s) => s.disqualified);
      const wasThere = [...new Set([...(before?.wasThere ?? []), ...(before?.sides ?? []).flatMap((s) => s.disqualified).filter((t) => !out.includes(t))])];
      if (wasThere.length > 0) after.wasThere = wasThere;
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
            changes: correctionChanges(before, after),
            secondConfirmation: data.secondConfirmation === true,
          },
        ],
      };
    }
    case 'desk.settings.applied': {
      const { recount, event, reason } = ev.data as unknown as DeskSettingsApplied;
      if (!recount) return slice;
      const level = event?.find((x) => x.key === 'event.tier')?.to;
      const done = { at: ev.at, eventId: ev.id, says: recount.says, reason: reason ?? '', ...(typeof level === 'string' ? { level } : {}), moves: recount.moves };
      return { ...slice, results: withRecount(slice.results, recount.matches), recounts: [...(slice.recounts ?? []), done] };
    }
    case 'desk.config.changed': {
      const d = ev.data as { section?: unknown; eventId?: unknown };
      if (d.section !== RECOUNT_TOLD || !slice.recounts) return slice;
      return { ...slice, recounts: slice.recounts.map((r) => (r.eventId === d.eventId ? { ...r, told: true as const } : r)) };
    }
    case 'desk.practice.closed': {
      // A discarded practice match takes its entries and score with it. Station sequences stay, so tablets stay in order.
      const d = ev.data as unknown as DeskPracticeClosed;
      if (d.outcome !== 'discarded') return slice;
      return { ...clearReferee(slice, d.matchKey, true), ...(slice.committedBy ? { committedBy: withoutMatch(slice.committedBy, d.matchKey) } : {}), entries: withoutMatch(slice.entries, d.matchKey), results: withoutMatch(slice.results, d.matchKey), lost: withoutMatch(slice.lost, d.matchKey) };
    }
    case 'desk.score.dispute': {
      const d = ev.data as unknown as DeskScoreDispute;
      return { ...slice, disputes: [...slice.disputes, { matchKey: d.matchKey, team: d.team, state: d.state, at: ev.at }] };
    }
    default:
      return slice;
  }
}
