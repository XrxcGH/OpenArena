/**
 * The playoff bracket: the pack's playoff format, in its order. The trailing
 * entries that share the last entry's two slots are the finals (F1, F2, ...);
 * every other entry is a playoff match numbered in list order (M1, M2, ...).
 * Attempt 2 and later of an entry is a tie replay. The bracket moves only on a
 * committed or posted result. The format's `finals` rule says when the finals end.
 */

import { formatMatchKey, type MatchOutcome } from '@openarena/event-log';
import type { BracketMatch, PlayoffFormat, PlayoffTiebreaker, SlotRef } from '@openarena/schemas';
import { LAST_FINAL, type MatchLevel, type MatchState } from '../match.js';
import type { MatchResult } from '../results.js';
import { emptyPlayoffs, type OpenArenaState, type PlayoffsSlice } from '../state.js';
import { selectionView, type AllianceView, type SelectionClock } from './alliance-selection.js';
import { PLAYOFF_SAYS } from './playoff-says.js';

export type BracketColumn = 'upper' | 'lower' | 'finals';
export type SeriesStatus = 'waiting' | 'scheduled' | 'onField' | 'decided' | 'tied' | 'notNeeded';

const sameRefs = (a: BracketMatch, b: BracketMatch) => JSON.stringify([a.red, a.blue]) === JSON.stringify([b.red, b.blue]);

/** The final group: the trailing entries that share the last entry's two slots. */
export function finalGroup(format: Pick<PlayoffFormat, 'matches'>): string[] {
  const last = format.matches[format.matches.length - 1];
  if (!last) return [];
  const out: string[] = [];
  for (let i = format.matches.length - 1; i >= 0 && sameRefs(format.matches[i]!, last); i -= 1) out.unshift(format.matches[i]!.id);
  return out;
}

/** Level and set of a bracket entry: playoff k for the k-th entry outside the finals, final j inside them. */
export function seriesSlot(format: Pick<PlayoffFormat, 'matches'>, id: string): { level: Extract<MatchLevel, 'playoff' | 'final'>; set: number } {
  const finals = finalGroup(format);
  const j = finals.indexOf(id);
  if (j >= 0) return { level: 'final', set: j + 1 };
  const others = format.matches.filter((m) => !finals.includes(m.id));
  return { level: 'playoff', set: others.findIndex((m) => m.id === id) + 1 };
}

export function seriesTitle(format: Pick<PlayoffFormat, 'matches'>, id: string): string {
  const s = seriesSlot(format, id);
  if (s.level === 'playoff') return `Playoff match ${s.set}`;
  return s.set > LAST_FINAL ? `Overtime ${s.set - LAST_FINAL}` : `Final ${s.set}`;
}

export function seriesShort(format: Pick<PlayoffFormat, 'matches'>, id: string): string {
  const s = seriesSlot(format, id);
  if (s.level === 'playoff') return `M${s.set}`;
  return s.set > LAST_FINAL ? `OT${s.set - LAST_FINAL}` : `F${s.set}`;
}

/** Finals for the final group; lower when a slot comes from a loss, or from a lower entry's winner; else upper. */
export function bracketColumn(format: Pick<PlayoffFormat, 'matches'>, id: string): BracketColumn {
  if (finalGroup(format).includes(id)) return 'finals';
  const seen = new Set<string>();
  const lower = (entryId: string): boolean => {
    if (seen.has(entryId)) return false;
    seen.add(entryId);
    const m = format.matches.find((x) => x.id === entryId);
    if (!m) return false;
    return [m.red, m.blue].some((ref) => 'loserOf' in ref || ('winnerOf' in ref && lower(ref.winnerOf)));
  };
  return lower(id) ? 'lower' : 'upper';
}

/** Who won a playoff match: with dqLoses, a side with a disqualified team loses (both sides: a tie). */
export function playoffMatchOutcome(result: Pick<MatchResult, 'sides' | 'result'>, dqLosesForAlliance: boolean): 'red' | 'blue' | 'tie' | null {
  if (dqLosesForAlliance) {
    const dq = (id: string) => (result.sides.find((s) => s.id === id)?.disqualified.length ?? 0) > 0;
    const red = dq('red');
    const blue = dq('blue');
    if (red && blue) return 'tie';
    if (red) return 'blue';
    if (blue) return 'red';
  }
  const flag = result.result;
  if (!flag) return null;
  if (flag.tie || flag.winner === null) return 'tie';
  return flag.winner === 'red' || flag.winner === 'blue' ? flag.winner : null;
}

/** Who won a committed playoff match: its stored outcome first, then its disqualifications and its score. */
export function playoffWinner(result: Pick<MatchResult, 'sides' | 'result' | 'outcome'>, dqLosesForAlliance: boolean): 'red' | 'blue' | 'tie' | null {
  return result.outcome ? playoffMatchOutcome({ sides: [], result: result.outcome }, false) : playoffMatchOutcome(result, dqLosesForAlliance);
}

/**
 * The outcome to store with a bracket match's result when a disqualification
 * or one of the season's tiebreakers, not the score, decided it. Undefined
 * when the score decided it, when a tie stands or is replayed, and for a
 * match outside the bracket. Everyone else reads the stored outcome.
 */
export function playoffOutcome(slice: PlayoffsSlice | undefined, matchKey: string, result: Pick<MatchResult, 'sides' | 'result'>, tiebreakers: readonly PlayoffTiebreaker[] = []): MatchOutcome | undefined {
  const series = slice?.bracket.matchSeries[matchKey];
  if (!slice || !series) return undefined;
  const decided = playoffMatchOutcome(result, slice.bracket.dqLosesForAlliance);
  if (decided === null) return undefined;
  if (decided === playoffMatchOutcome(result, false)) {
    const format = slice.bracket.format;
    const disqualified = slice.bracket.dqLosesForAlliance && result.sides.some((s) => s.disqualified.length > 0);
    if (decided !== 'tie' || disqualified || !format || tieStands(format, series.seriesId)) return undefined;
    return tiebreak(result, tiebreakers);
  }
  return { winner: decided === 'tie' ? null : decided, tie: decided === 'tie', reason: 'disqualification' };
}

/** The first tiebreaker the two alliances are not level on, or undefined when they are level on all of them. */
function tiebreak(result: Pick<MatchResult, 'sides'>, tiebreakers: readonly PlayoffTiebreaker[]): MatchOutcome | undefined {
  const of = (side: string, t: PlayoffTiebreaker) => result.sides.find((s) => s.id === side)?.aggregates[t.aggregate] ?? 0;
  const t = tiebreakers.find((x) => of('red', x) !== of('blue', x));
  return t ? { winner: of('red', t) > of('blue', t) ? 'red' : 'blue', tie: false, reason: 'tiebreak', criterion: t.label } : undefined;
}

/** True for a final whose tie counts for neither alliance: no tiebreaker and no replay. Overtime is not one. */
function tieStands(format: PlayoffFormat, seriesId: string): boolean {
  return format.finals?.tiesStand === true && finalGroup(format).includes(seriesId) && !format.matches.find((m) => m.id === seriesId)?.overtime;
}

/**
 * The bracket with its season's finals rule. An earlier version saved a
 * bracket without one and played every finals to two wins with ties replayed.
 * `formats` are the event's season's: the one with the same id gives the rule
 * and any overtime. Without it the bracket keeps the old rule. The same state when there is nothing to add.
 */
export function withPlayoffRules(state: OpenArenaState, formats: readonly PlayoffFormat[] = []): OpenArenaState {
  const format = state.playoffs?.bracket.format;
  if (!format || format.finals || format.kind === 'singleElimination') return state;
  const season = formats.find((f) => f.id === format.id);
  const later = finalGroup(format).slice(1);
  const matches = season?.finals?.endsWhen === 'secondLoss' ? format.matches.map((m) => (later.includes(m.id) ? { ...m, ifNeeded: true } : m)) : format.matches;
  const overtime = season?.matches.filter((m) => m.overtime) ?? [];
  const next: PlayoffFormat = { ...format, finals: season?.finals ?? { endsWhen: 'twoWins' }, matches: [...matches, ...overtime] };
  return { ...state, playoffs: { ...state.playoffs, bracket: { ...state.playoffs.bracket, format: next } } };
}

/** Adds the outcome to results a log or snapshot from before it was stored left without one. The same state when none is missing. */
export function withPlayoffOutcomes(state: OpenArenaState): OpenArenaState {
  let results = state.scoring.results;
  for (const key of Object.keys(state.playoffs?.bracket.matchSeries ?? {})) {
    const r = results[key];
    const outcome = r && !r.outcome ? playoffOutcome(state.playoffs, key, r) : undefined;
    if (r && outcome) results = { ...results, [key]: { ...r, outcome } };
  }
  return results === state.scoring.results ? state : { ...state, scoring: { ...state.scoring, results } };
}

export type PlayoffWrite =
  /** A match still scheduled for an entry the bracket does not need. */
  | { kind: 'drop'; seriesId: string; matchKey: string }
  | { kind: 'advance'; seriesId: string; winner: number; loser: number; matchKey: string }
  | { kind: 'schedule'; seriesId: string; matchKey: string; level: Extract<MatchLevel, 'playoff' | 'final'>; set: number; number: number; red: number; blue: number };

const DONE: readonly MatchState[] = ['committed', 'posted'];

/** Match keys of an entry's attempts, in published order. */
function attemptsOf(state: OpenArenaState, slice: PlayoffsSlice, seriesId: string): string[] {
  return state.matches.order.filter((k) => slice.bracket.matchSeries[k]?.seriesId === seriesId);
}

/** A finished attempt's outcome, or null while it is not committed. */
function attemptOutcome(state: OpenArenaState, slice: PlayoffsSlice, key: string): 'red' | 'blue' | 'tie' | null {
  const record = state.matches.byKey[key];
  const result = state.scoring.results[key];
  if (!record || !result || !DONE.includes(record.state)) return null;
  return playoffWinner(result, slice.bracket.dqLosesForAlliance);
}

type Decided = Map<string, { winner: number; loser: number }>;

/** The alliance with two wins among these entries, or null. */
function twoWins(decided: Decided, ids: readonly string[]): number | null {
  const wins = new Map<number, number>();
  for (const id of ids) {
    const d = decided.get(id);
    if (d) wins.set(d.winner, (wins.get(d.winner) ?? 0) + 1);
  }
  return [...wins].find(([, w]) => w >= 2)?.[0] ?? null;
}

/** True while an if-needed final still has to be played, by the format's finals rule. */
function stillNeeded(format: PlayoffFormat, decided: Decided): boolean {
  if (format.kind === 'singleElimination') return true;
  if (format.finals?.endsWhen !== 'secondLoss') return twoWins(decided, finalGroup(format)) === null;
  const losses = new Map<number, number>();
  for (const d of decided.values()) losses.set(d.loser, (losses.get(d.loser) ?? 0) + 1);
  return Array.from({ length: format.alliances }, (_, i) => i + 1).filter((a) => (losses.get(a) ?? 0) < 2).length > 1;
}

function resolveRef(ref: SlotRef, decided: Decided): number | null {
  if ('seed' in ref) return ref.seed;
  if ('winnerOf' in ref) return decided.get(ref.winnerOf)?.winner ?? null;
  return decided.get(ref.loserOf)?.loser ?? null;
}

interface EntryPlan {
  entry: BracketMatch;
  red: number | null;
  blue: number | null;
  status: 'decided' | 'tied' | 'notNeeded' | 'blocked' | 'ready';
}

const SETTLED: ReadonlySet<EntryPlan['status']> = new Set(['decided', 'tied', 'notNeeded']);

/** Each entry's slots and whether it may be played, from the decided entries and the finals whose tie stands. */
function planEntries(format: PlayoffFormat, decided: Decided, tied: ReadonlySet<string>): EntryPlan[] {
  const finals = finalGroup(format);
  const out: EntryPlan[] = [];
  format.matches.forEach((entry) => {
    const red = resolveRef(entry.red, decided);
    const blue = resolveRef(entry.blue, decided);
    if (decided.has(entry.id)) return out.push({ entry, red, blue, status: 'decided' });
    if (tied.has(entry.id)) return out.push({ entry, red, blue, status: 'tied' });
    const earlierSettled = out.every((p) => SETTLED.has(p.status));
    if (finals.includes(entry.id) && !earlierSettled) return out.push({ entry, red, blue, status: 'blocked' });
    if (entry.ifNeeded && earlierSettled && !stillNeeded(format, decided)) return out.push({ entry, red, blue, status: 'notNeeded' });
    if (entry.ifNeeded && !earlierSettled) return out.push({ entry, red, blue, status: 'blocked' });
    out.push({ entry, red, blue, status: red !== null && blue !== null ? 'ready' : 'blocked' });
  });
  return out;
}

/** The entries the log advanced. */
function decidedOf(slice: PlayoffsSlice): Decided {
  const decided: Decided = new Map(slice.bracket.advanced.map((a) => [a.seriesId, { winner: a.winner, loser: a.loser }]));
  const format = slice.bracket.format;
  if (format?.finals?.endsWhen !== 'secondLoss') return decided;
  // An earlier version played on after the second loss. A champion it crowned, by two wins, stays; otherwise a final past the end counts for nothing.
  const finals = finalGroup(format);
  if (twoWins(decided, finals) !== null) return decided;
  const kept: Decided = new Map([...decided].filter(([id]) => !finals.includes(id)));
  for (const id of finals) {
    const d = decided.get(id);
    if (d && stillNeeded(format, kept)) kept.set(id, d);
  }
  return kept;
}

/** Finals whose last attempt was committed as a tie that stands. */
function tiedOf(state: OpenArenaState, slice: PlayoffsSlice, format: PlayoffFormat): Set<string> {
  const stands = (id: string) => {
    const last = tieStands(format, id) ? attemptsOf(state, slice, id).at(-1) : undefined;
    return last !== undefined && attemptOutcome(state, slice, last) === 'tie';
  };
  return new Set(format.matches.map((m) => m.id).filter(stands));
}

/**
 * What the bracket should write now: advances for committed results, then
 * matches whose slots are known, and scheduled matches it does not need.
 * Applying them and calling again gives [].
 */
export function playoffWrites(state: OpenArenaState): PlayoffWrite[] {
  const slice = state.playoffs ?? emptyPlayoffs();
  const format = slice.bracket.format;
  if (!slice.bracket.published || !format) return [];
  const writes: PlayoffWrite[] = [];
  const decided = decidedOf(slice);
  const tied = tiedOf(state, slice, format);
  for (const entry of format.matches) {
    if (decided.has(entry.id)) continue;
    // A final played after the bracket ended (an earlier version scheduled it) decides nothing.
    if (entry.ifNeeded && !stillNeeded(format, decided)) continue;
    const key = attemptsOf(state, slice, entry.id).at(-1);
    if (!key) continue;
    const outcome = attemptOutcome(state, slice, key);
    const sides = slice.bracket.matchSeries[key]!;
    if (outcome !== 'red' && outcome !== 'blue') continue;
    const winner = outcome === 'red' ? sides.red : sides.blue;
    const loser = outcome === 'red' ? sides.blue : sides.red;
    writes.push({ kind: 'advance', seriesId: entry.id, winner, loser, matchKey: key });
    decided.set(entry.id, { winner, loser });
  }
  for (const plan of planEntries(format, decided, tied)) {
    const attempts = attemptsOf(state, slice, plan.entry.id);
    if (plan.status === 'notNeeded') {
      for (const matchKey of attempts) if (['scheduled', 'replayPending'].includes(state.matches.byKey[matchKey]?.state ?? '')) writes.push({ kind: 'drop', seriesId: plan.entry.id, matchKey });
    }
    if (plan.status !== 'ready') continue;
    const last = attempts.at(-1);
    const slot = seriesSlot(format, plan.entry.id);
    const schedule = (n: number) =>
      writes.push({ kind: 'schedule', seriesId: plan.entry.id, matchKey: formatMatchKey({ level: slot.level, set: slot.set, number: n }), level: slot.level, set: slot.set, number: n, red: plan.red!, blue: plan.blue! });
    if (!last) schedule(1);
    else if (format.tiesReplay && attemptOutcome(state, slice, last) === 'tie') schedule(attempts.length + 1);
  }
  return writes;
}

/** The state as if the matches in `held` had no result yet and moved nothing. Matches scheduled from them go too, when named in `drop`. */
export function withoutPlayoffResults(state: OpenArenaState, held: ReadonlySet<string>, drop: ReadonlySet<string> = new Set()): OpenArenaState {
  const slice = state.playoffs;
  if (!slice || ![...held].some((k) => slice.bracket.matchSeries[k])) return state;
  const keep = <T>(map: Record<string, T>): Record<string, T> => Object.fromEntries(Object.entries(map).filter(([k]) => !drop.has(k)));
  return {
    ...state,
    matches: { ...state.matches, byKey: keep(state.matches.byKey), order: state.matches.order.filter((k) => !drop.has(k)) },
    scoring: { ...state.scoring, results: Object.fromEntries(Object.entries(state.scoring.results).filter(([k]) => !held.has(k))) },
    playoffs: { ...slice, bracket: { ...slice.bracket, matchSeries: keep(slice.bracket.matchSeries), advanced: slice.bracket.advanced.filter((a) => !held.has(a.matchKey)) } },
  };
}

/** Matches on the schedule only because of a result in `held`: the next ones in the bracket, or a tie's replay. One already on a field is not among them. */
export function unpostedPlayoffMatches(state: OpenArenaState, held: ReadonlySet<string>): ReadonlySet<string> {
  const before = withoutPlayoffResults(state, held);
  const slice = before.playoffs;
  const format = slice?.bracket.format;
  if (before === state || !slice || !format) return new Set();
  const out = new Set<string>();
  for (const plan of planEntries(format, decidedOf(slice), tiedOf(before, slice, format))) {
    let afterHeld = false;
    for (const k of attemptsOf(before, slice, plan.entry.id)) {
      if (before.matches.byKey[k]!.state === 'scheduled' && (afterHeld || plan.status === 'blocked')) out.add(k);
      afterHeld ||= held.has(k);
    }
  }
  return out;
}

export interface SeriesView {
  seriesId: string;
  title: string;
  short: string;
  /** The pack's own label. */
  label: string;
  column: BracketColumn;
  red: number | null;
  blue: number | null;
  redFrom: string;
  blueFrom: string;
  status: SeriesStatus;
  matchKeys: string[];
  replays: number;
  scores: { red: number; blue: number } | null;
  winner: number | null;
  /** Set when a disqualification or a tiebreaker, not the score, decided the series. */
  decidedBy: MatchOutcome['reason'] | null;
  /** What broke the tie, such as "major foul points". Only when `decidedBy` is `tiebreak`. */
  criterion?: string;
}

export interface BracketView {
  formatId: string;
  label: string;
  kind: PlayoffFormat['kind'];
  columns: BracketColumn[];
  series: SeriesView[];
  champion: number | null;
  finalist: number | null;
  places: Array<{ place: number; alliance: number }>;
  done: boolean;
}

const ON_FIELD: readonly MatchState[] = ['loaded', 'running', 'scoring', 'underReview', 'aborted'];

function fromLine(format: PlayoffFormat, ref: SlotRef): string {
  if ('seed' in ref) return PLAYOFF_SAYS.fromSeed(ref.seed);
  if ('winnerOf' in ref) return PLAYOFF_SAYS.fromWinner(seriesTitle(format, ref.winnerOf));
  return PLAYOFF_SAYS.fromLoser(seriesTitle(format, ref.loserOf));
}

/** The bracket as it stands, for the desk and the screens; null before it is published. */
export function bracketView(state: OpenArenaState): BracketView | null {
  const slice = state.playoffs ?? emptyPlayoffs();
  const format = slice.bracket.format;
  if (!slice.bracket.published || !format) return null;
  const decided = decidedOf(slice);
  const plans = planEntries(format, decided, tiedOf(state, slice, format));
  // Overtime is on the bracket only once it is scheduled: most finals never need it.
  const shown = plans.filter((p) => !p.entry.overtime || attemptsOf(state, slice, p.entry.id).length > 0);
  const series: SeriesView[] = shown.map((p) => {
    const id = p.entry.id;
    const keys = attemptsOf(state, slice, id);
    const last = keys.at(-1);
    const record = last ? state.matches.byKey[last] : undefined;
    const result = last ? state.scoring.results[last] : undefined;
    let status: SeriesStatus = 'waiting';
    if (p.status === 'decided' || p.status === 'tied' || p.status === 'notNeeded') status = p.status;
    // Committed with no result here: its score waits for the desk to post it.
    else if (record) status = ON_FIELD.includes(record.state) || (record.state === 'committed' && !result) ? 'onField' : 'scheduled';
    const score = (side: string) => result?.sides.find((s) => s.id === side)?.score ?? 0;
    return {
      seriesId: id,
      title: seriesTitle(format, id),
      short: seriesShort(format, id),
      label: p.entry.label,
      column: bracketColumn(format, id),
      red: last ? slice.bracket.matchSeries[last]!.red : p.red,
      blue: last ? slice.bracket.matchSeries[last]!.blue : p.blue,
      redFrom: fromLine(format, p.entry.red),
      blueFrom: fromLine(format, p.entry.blue),
      status,
      matchKeys: keys,
      replays: Math.max(0, keys.length - 1),
      scores: result ? { red: score('red'), blue: score('blue') } : null,
      winner: decided.get(id)?.winner ?? null,
      decidedBy: status === 'decided' ? (result?.outcome?.reason ?? null) : null,
      ...(status === 'decided' && result?.outcome?.criterion ? { criterion: result.outcome.criterion } : {}),
    };
  });
  const settled = plans.every((p) => SETTLED.has(p.status));
  const lastDecided = [...plans].reverse().find((p) => p.status === 'decided');
  const last = settled && lastDecided ? decided.get(lastDecided.entry.id)! : null;
  const champion = last?.winner ?? null;
  const finalist = last?.loser ?? null;
  const places: Array<{ place: number; alliance: number }> = [];
  if (champion !== null && finalist !== null) {
    places.push({ place: 1, alliance: champion }, { place: 2, alliance: finalist });
    for (let a = 1; a <= format.alliances; a += 1) {
      if (a === champion || a === finalist) continue;
      const out = [...plans].reverse().find((p) => p.status === 'decided' && decided.get(p.entry.id)!.loser === a);
      if (out?.entry.loserPlace !== undefined) places.push({ place: out.entry.loserPlace, alliance: a });
    }
    places.sort((x, y) => x.place - y.place || x.alliance - y.alliance);
  }
  const columns = (['upper', 'lower', 'finals'] as const).filter((c) => series.some((s) => s.column === c));
  return { formatId: format.id, label: format.label, kind: format.kind, columns, series, champion, finalist, places, done: champion !== null };
}

export interface PublicPlayoffs {
  selection: {
    status: PlayoffsSlice['selection']['status'];
    picksPerAlliance: number;
    alliances: Array<Pick<AllianceView, 'alliance' | 'captain' | 'picks' | 'backup' | 'lineup'>>;
    onClock: SelectionClock | null;
    last: { team: string; alliance: number; response: 'accepted' | 'declined' } | null;
  };
  bracket: BracketView | null;
  /** Alliance numbers on each side of every playoff match, by match key. */
  byMatch: Record<string, { red: number; blue: number }>;
}

/** What the screens may show: team numbers and alliance numbers only. Null before selection starts. */
export function publicPlayoffs(state: OpenArenaState): PublicPlayoffs | null {
  const slice = state.playoffs ?? emptyPlayoffs();
  const view = selectionView(slice);
  if (!view) return null;
  const last = view.last;
  return {
    selection: {
      status: slice.selection.status,
      picksPerAlliance: slice.selection.picksPerAlliance,
      alliances: view.alliances.map((a) => ({ alliance: a.alliance, captain: a.captain, picks: a.picks, backup: a.backup, lineup: a.lineup })),
      onClock: slice.selection.status === 'open' ? view.onClock : null,
      last: last ? { team: last.team, alliance: last.alliance, response: last.response } : null,
    },
    bracket: bracketView(state),
    byMatch: Object.fromEntries(Object.entries(slice.bracket.matchSeries).map(([k, v]) => [k, { red: v.red, blue: v.blue }])),
  };
}
