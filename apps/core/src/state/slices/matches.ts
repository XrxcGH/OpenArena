import type { AnyEnvelope, DeskDayTimes, DeskEventSet, DeskFunDrivers, DeskMatchGoalFirst, DeskPracticeClosed, MatchAborted, MatchLoaded, MatchPeriod, MatchScheduled, PlayoffMatchDropped, ScoreReviewDecided, SchedulePublished } from '@openarena/event-log';
import type { PlayoffFormat } from '@openarena/schemas';
import { newestStart, nextMatchState, placeBracketMatch, type MatchAction, type MatchLevel, type MatchRecord, type MatchesSlice } from '@openarena/domain';

const LIFECYCLE: Record<string, MatchAction> = {
  'match.started': 'start',
  'match.ended': 'end',
  'match.aborted': 'abort',
  'match.committed': 'approve',
  'match.posted': 'post',
  'match.unloaded': 'unload',
  'score.review.started': 'beginReview',
  'desk.match.resumed': 'resume',
};

const REVIEW: Record<ScoreReviewDecided['decision'], MatchAction> = { approved: 'approve', returned: 'return', replay: 'replay' };

function schedule(slice: MatchesSlice, m: MatchScheduled, inBracket = false, format: PlayoffFormat | null = null): MatchesSlice {
  const existing = slice.byKey[m.matchKey];
  // Everything the match has had stays, so its start and post numbers are never lost.
  const record: MatchRecord = {
    ...existing,
    match: { matchKey: m.matchKey, level: m.level as MatchLevel, number: m.number, ...(m.set !== undefined ? { set: m.set } : {}), fieldId: m.fieldId, scheduledStart: m.scheduledStart, sides: m.sides, ...(m.fun ?? existing?.match.fun ? { fun: (m.fun ?? existing?.match.fun)! } : {}) },
    state: existing?.state ?? 'scheduled',
    isReplay: existing?.isReplay ?? false,
    period: existing?.period ?? null,
    startedAt: existing?.startedAt ?? null,
  };
  return {
    ...slice,
    byKey: { ...slice.byKey, [m.matchKey]: record },
    order: existing ? slice.order : inBracket ? placeBracketMatch(slice.order, slice.byKey, record.match, format) : [...slice.order, m.matchKey],
  };
}

/** The number of the newest post or start. An event's own seq starts again at 1 in the file that follows a damaged log, so they are counted instead. */
const lastPosted = (slice: MatchesSlice): number => Math.max(0, ...Object.values(slice.byKey).map((r) => r.postedSeq ?? 0));

function move(slice: MatchesSlice, matchKey: string, action: MatchAction, at: string, patch: Partial<MatchRecord> = {}): MatchesSlice {
  const record = slice.byKey[matchKey];
  if (!record) return slice;
  const r = nextMatchState(record.state, action);
  // An event the machine refuses changes nothing; the writer refuses it before logging.
  if (!r.ok) return slice;
  const { heldMs: _heldMs, ...was } = record;
  const next: MatchRecord = { ...was, ...patch, state: r.to, since: at, ...(action === 'approve' ? { savedAt: at } : {}) };
  let onField = slice.onField;
  if (r.to === 'scheduled' || r.to === 'posted') {
    onField = Object.fromEntries(Object.entries(slice.onField).map(([f, k]) => [f, k === matchKey ? null : k]));
  }
  return { ...slice, byKey: { ...slice.byKey, [matchKey]: next }, onField };
}

/** People may have walked away: nobody stands at the robots for sure. */
function askDriversAgain(slice: MatchesSlice): MatchesSlice {
  if (!Object.values(slice.byKey).some((r) => r.state === 'loaded' && r.drivers?.length)) return slice;
  return { ...slice, byKey: Object.fromEntries(Object.entries(slice.byKey).map(([k, r]) => [k, r.state === 'loaded' && r.drivers?.length ? { ...r, drivers: [] } : r])) };
}

/** `format` is the bracket's, which says what round a match is in. */
export function matchesSlice(slice: MatchesSlice, ev: AnyEnvelope, format: PlayoffFormat | null = null): MatchesSlice {
  switch (ev.type) {
    case 'match.scheduled':
      // Only OpenArena's own bracket names the series, and its matches keep the order they are played in.
      return schedule(slice, ev.data as unknown as MatchScheduled, ev.source === 'openarena' && typeof (ev.data as { seriesId?: unknown }).seriesId === 'string', format);
    case 'schedule.published':
      return (ev.data as unknown as SchedulePublished).matches.reduce((s, m) => schedule(s, m), slice);
    case 'desk.event.set':
    case 'desk.day.times': {
      const { starts, changes } = ev.data as unknown as Partial<DeskEventSet & DeskDayTimes>;
      const times = starts ?? changes;
      if (!times) return slice;
      const byKey = { ...slice.byKey };
      for (const { matchKey, scheduledStart } of times) {
        const r = byKey[matchKey];
        // Played matches are only in it after another time zone, which every match on paper follows.
        if (r) byKey[matchKey] = { ...r, match: { ...r.match, scheduledStart } };
      }
      return { ...slice, byKey };
    }
    case 'match.loaded': {
      const data = ev.data as unknown as MatchLoaded;
      const moved = move(slice, data.matchKey, 'load', ev.at, { isReplay: data.isReplay, period: null, startedAt: null });
      if (moved === slice) return slice;
      const { stopped: _stopped, goalFirst: _goalFirst, savedAt: _savedAt, drivers: _drivers, ...record } = moved.byKey[data.matchKey]!;
      const updated = { ...record, match: { ...record.match, fieldId: data.fieldId, sides: data.sides } };
      const { funCanceled, ...next } = moved;
      return { ...next, ...(funCanceled && !record.match.fun ? { funCanceled } : {}), byKey: { ...moved.byKey, [data.matchKey]: updated }, onField: { ...moved.onField, [data.fieldId]: data.matchKey } };
    }
    case 'match.period': {
      const data = ev.data as unknown as MatchPeriod;
      const record = slice.byKey[data.matchKey];
      if (!record || record.state !== 'running') return slice;
      return { ...slice, byKey: { ...slice.byKey, [data.matchKey]: { ...record, period: data.period } } };
    }
    case 'desk.match.driversTold': {
      const { matchKey } = ev.data as { matchKey: string };
      const record = slice.byKey[matchKey];
      if (!record?.stopped) return slice;
      return { ...slice, byKey: { ...slice.byKey, [matchKey]: { ...record, stopped: { ...record.stopped, driversTold: ev.at } } } };
    }
    case 'desk.match.goalFirst': {
      const d = ev.data as unknown as DeskMatchGoalFirst;
      const record = slice.byKey[d.matchKey];
      if (!record || record.startedAt !== d.startedAt) return slice;
      const { goalFirst: _was, ...rest } = record;
      return { ...slice, byKey: { ...slice.byKey, [d.matchKey]: d.first === null ? rest : { ...rest, goalFirst: { side: d.first, by: d.by } } } };
    }
    case 'desk.fun.drivers': {
      const { matchKey, teams } = ev.data as unknown as DeskFunDrivers;
      const record = slice.byKey[matchKey];
      return record ? { ...slice, byKey: { ...slice.byKey, [matchKey]: { ...record, drivers: teams } } } : slice;
    }
    case 'desk.hold.set':
      return askDriversAgain(slice);
    case 'desk.status.card':
      return ['lunch', 'break'].includes((ev.data as { kind: string }).kind) ? askDriversAgain(slice) : slice;
    case 'desk.fun.ended': {
      const { matchKey } = ev.data as { matchKey: string };
      const record = slice.byKey[matchKey];
      if (!record) return slice;
      const { heldMs: _heldMs, ...rest } = record;
      return { ...slice, byKey: { ...slice.byKey, [matchKey]: { ...rest, endedAt: ev.at } } };
    }
    case 'desk.practice.closed': {
      // A discarded practice match leaves every list and screen. The log keeps its events.
      const data = ev.data as unknown as DeskPracticeClosed;
      if (data.outcome !== 'discarded' || !slice.byKey[data.matchKey]) return slice;
      const { match, startedAt } = slice.byKey[data.matchKey]!;
      const byKey = { ...slice.byKey };
      delete byKey[data.matchKey];
      const onField = Object.fromEntries(Object.entries(slice.onField).map(([f, k]) => [f, k === data.matchKey ? null : k]));
      return { ...slice, byKey, order: slice.order.filter((k) => k !== data.matchKey), onField, ...(match.fun && startedAt === null ? { funCanceled: { title: match.fun.title, at: ev.at } } : {}) };
    }
    case 'playoff.match.dropped': {
      // Only a match nobody has played leaves the schedule.
      const { matchKey } = ev.data as unknown as PlayoffMatchDropped;
      const state = slice.byKey[matchKey]?.state;
      if (state !== 'scheduled' && state !== 'replayPending') return slice;
      const { [matchKey]: _dropped, ...byKey } = slice.byKey;
      return { ...slice, byKey, order: slice.order.filter((k) => k !== matchKey) };
    }
    case 'score.review.decided': {
      const data = ev.data as unknown as ScoreReviewDecided;
      return move(slice, data.matchKey, REVIEW[data.decision], ev.at);
    }
    default: {
      const action = LIFECYCLE[ev.type];
      if (!action) return slice;
      const matchKey = (ev.data as { matchKey?: unknown }).matchKey;
      if (typeof matchKey !== 'string') return slice;
      const starts = newestStart(slice) + 1;
      const patch: Partial<MatchRecord> = action === 'start' ? { startedAt: ev.at, startedSeq: starts } : action === 'post' ? { postedAt: ev.at, postedSeq: lastPosted(slice) + 1 } : action === 'end' || action === 'abort' ? { period: null } : {};
      const by = action === 'abort' ? (ev.data as unknown as MatchAborted).stoppedBy : undefined;
      if (by) patch.stopped = { ...by, at: ev.at };
      const moved = move(slice, matchKey, action, ev.at, patch);
      return action === 'start' && moved !== slice ? { ...moved, starts: { ...slice.starts, [slice.byKey[matchKey]!.match.fieldId]: starts } } : moved;
    }
  }
}
