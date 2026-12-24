/**
 * When each playoff match starts: one after another on its field, in the
 * order they are played, with the field's cycle between them and each
 * alliance's rest. Pure: the core writes the times, and calls again when a
 * match starts or a result is posted.
 */

import type { PlayoffFormat } from '@openarena/schemas';
import type { MatchRecord, OpenArenaState } from '../state.js';
import { emptyPlayoffs } from '../state.js';
import { seriesSlot, type PlayoffWrite } from './playoffs.js';

export interface PlayoffPace {
  /** From one match start to the next on one field. */
  cycleMs: number;
  /** How long the match clock runs. */
  matchMs: number;
  /** A new match starts at least this long from now, so the field and the teams are ready. */
  resetMs: number;
  /** An alliance's rest from the commit of its match (from the end of the match once the result is corrected) to its next start. FTC manual 13.7.2 counts from the end of the match and T406 from the post. */
  restMs: number;
  /** The season's breaks: how long before a bracket entry's first match, by entry id, from the post of the match before it. The bracket's first match has none before it, so its break starts when it is scheduled. */
  breaksMs: Readonly<Record<string, number>>;
}

/** A format's breaks, from the season pack: a bracket published by an earlier version does not carry them. */
export function playoffBreaks(formats: readonly PlayoffFormat[], formatId: string | undefined): Record<string, number> {
  const entries = formats.find((f) => f.id === formatId)?.matches ?? [];
  return Object.fromEntries(entries.flatMap((m) => (m.breakBeforeMin ? [[m.id, m.breakBeforeMin * MINUTE]] : [])));
}

const MINUTE = 60_000;
const waits = (r: MatchRecord | undefined): boolean => r?.state === 'scheduled' || r?.state === 'replayPending';
const isBracket = (r: MatchRecord | undefined): boolean => r?.match.level === 'playoff' || r?.match.level === 'final';

/** Bracket order: the playoff matches by number, then the finals. */
const rank = (m: Pick<MatchRecord['match'], 'level' | 'set'>): number => (m.level === 'final' ? 1000 : 0) + (m.set ?? 0);

/** Each bracket entry's round, by `rank`, counted back from the finals (0): every entry comes one round before the first round that needs its result. */
function roundsOf(format: PlayoffFormat): Map<number, number> {
  const byId = new Map<string, number>();
  const rounds = new Map<number, number>();
  for (const entry of [...format.matches].reverse()) {
    const round = byId.get(entry.id) ?? 0;
    rounds.set(rank(seriesSlot(format, entry.id)), round);
    for (const ref of [entry.red, entry.blue]) {
      const from = 'winnerOf' in ref ? ref.winnerOf : 'loserOf' in ref ? ref.loserOf : null;
      if (from !== null) byId.set(from, Math.max(byId.get(from) ?? 0, round + 1));
    }
  }
  return rounds;
}

/**
 * The match order with a new bracket match in its place: before the first
 * waiting match that comes later in the bracket, because results schedule
 * matches out of turn (M5 and M7, then M6 and M8). A tie's replay goes after
 * the next match on its field when that one is in the same round, so the field
 * plays on while its alliances rest. The next round waits for the replay.
 */
export function placeBracketMatch(order: readonly string[], byKey: Readonly<Record<string, MatchRecord>>, match: MatchRecord['match'], format: PlayoffFormat | null): string[] {
  const waiting = (k: string) => waits(byKey[k]) && isBracket(byKey[k]);
  let i = -1;
  if (match.number > 1 && format) {
    const rounds = roundsOf(format);
    const next = order.findIndex((k) => waiting(k) && byKey[k]!.match.fieldId === match.fieldId);
    if (next >= 0 && rounds.get(rank(byKey[order[next]!]!.match)) === rounds.get(rank(match))) i = next + 1;
  }
  if (i <= 0) i = order.findIndex((k) => waiting(k) && rank(byKey[k]!.match) > rank(match));
  return i < 0 ? [...order, match.matchKey] : [...order.slice(0, i), match.matchKey, ...order.slice(i)];
}

/**
 * The start of every waiting bracket match, in ms, by match key. A match that
 * has a time keeps it or moves later, never earlier: its teams were told that
 * time. A time that moves is a whole minute.
 *
 * `was`: the desk has just changed the pace. A match then also moves earlier,
 * by the time that the change frees, but never into the field reset.
 */
export function playoffStarts(state: OpenArenaState, pace: PlayoffPace, nowMs: number, was?: PlayoffPace): Record<string, number> {
  return walk(state, pace, nowMs, was && walk(state, was, nowMs).least).starts;
}

function walk(state: OpenArenaState, pace: PlayoffPace, nowMs: number, leastBefore?: Record<string, number>): { starts: Record<string, number>; least: Record<string, number> } {
  const { matchSeries: series, format } = (state.playoffs ?? emptyPlayoffs()).bracket;
  const rounds = format ? roundsOf(format) : new Map<number, number>();
  const fieldFree = new Map<string, number>();
  const rested = new Map<number, number>();
  const overs: Array<{ match: MatchRecord['match']; over: number }> = [];
  /** When the last bracket match before this one's round is over, which starts its break. A match of the same round played out of turn does not; each final is a round of its own. */
  const breakFrom = (match: MatchRecord['match']): number => {
    const round = rounds.get(rank(match));
    const sameRound = (m: MatchRecord['match']) => match.level !== 'final' && round !== undefined && rounds.get(rank(m)) === round;
    return Math.max(-Infinity, ...overs.filter((o) => !sameRound(o.match)).map((o) => o.over));
  };
  const later = <K>(map: Map<K, number>, key: K, ms: number) => {
    if (Number.isFinite(ms)) map.set(key, Math.max(map.get(key) ?? -Infinity, ms));
  };
  const plays = (r: MatchRecord, at: number, restFrom = at + pace.matchMs, over = restFrom) => {
    later(fieldFree, r.match.fieldId, at + pace.cycleMs);
    const s = series[r.match.matchKey];
    if (s && Number.isFinite(over)) overs.push({ match: r.match, over });
    for (const alliance of s ? [s.red, s.blue] : []) later(rested, alliance, restFrom + pace.restMs);
  };
  for (const [key, r] of Object.entries(state.matches.byKey)) {
    const planned = Date.parse(r.match.scheduledStart);
    if (r.state === 'loaded') plays(r, series[key] && Number.isFinite(planned) ? Math.max(planned, nowMs) : nowMs);
    else if (!r.startedAt) continue;
    // Stopped and waiting for its replay: only the field needs its time.
    else if (waits(r)) later(fieldFree, r.match.fieldId, Date.parse(r.startedAt) + pace.cycleMs);
    else {
      // A correction carries its own time, which says nothing about when the match was over. The post keeps its time.
      const result = state.scoring.results[key];
      const start = Date.parse(r.startedAt);
      const over = result && !result.supersedes ? Date.parse(result.committedAt) : start + pace.matchMs;
      plays(r, start, over, r.postedAt ? Date.parse(r.postedAt) : over);
    }
  }
  const out: Record<string, number> = {};
  const leasts: Record<string, number> = {};
  for (const key of state.matches.order) {
    const r = state.matches.byKey[key]!;
    const s = series[key];
    if (!s || !waits(r)) continue;
    const planned = Date.parse(r.match.scheduledStart);
    const isNew = !Number.isFinite(planned);
    const pause = r.match.number === 1 ? pace.breaksMs[s.seriesId] : undefined;
    const least = Math.max(isNew ? nowMs + pace.resetMs : nowMs, fieldFree.get(r.match.fieldId) ?? 0, rested.get(s.red) ?? 0, rested.get(s.blue) ?? 0, pause ? Math.max(breakFrom(r.match), isNew && overs.length === 0 ? nowMs : -Infinity) + pause : 0);
    leasts[key] = least;
    const freed = leastBefore?.[key] === undefined ? 0 : leastBefore[key] - least;
    const wanted = freed > 0 ? Math.min(planned, Math.max(planned - freed, nowMs + pace.resetMs)) : planned;
    const at = !isNew && wanted >= least ? (wanted === planned ? planned : Math.ceil(wanted / MINUTE) * MINUTE) : Math.ceil(least / MINUTE) * MINUTE;
    out[key] = at;
    plays(r, at);
  }
  return { starts: out, least: leasts };
}

/** The start of a match the bracket is about to schedule, among the ones already waiting. */
export function newPlayoffStart(state: OpenArenaState, pace: PlayoffPace, nowMs: number, w: Extract<PlayoffWrite, { kind: 'schedule' }>, fieldId: string): number {
  const match: MatchRecord['match'] = { matchKey: w.matchKey, level: w.level, set: w.set, number: w.number, fieldId, scheduledStart: '', sides: [] };
  const record: MatchRecord = { match, state: 'scheduled', isReplay: false, period: null, startedAt: null };
  const slice = state.playoffs ?? emptyPlayoffs();
  const next: OpenArenaState = {
    ...state,
    matches: { ...state.matches, byKey: { ...state.matches.byKey, [w.matchKey]: record }, order: placeBracketMatch(state.matches.order, state.matches.byKey, match, slice.bracket.format) },
    playoffs: { ...slice, bracket: { ...slice.bracket, matchSeries: { ...slice.bracket.matchSeries, [w.matchKey]: { seriesId: w.seriesId, red: w.red, blue: w.blue } } } },
  };
  return playoffStarts(next, pace, nowMs)[w.matchKey]!;
}
