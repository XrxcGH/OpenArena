/**
 * The playoff bracket: the pack's playoff format, in its order. The trailing
 * entries that share the last entry's two slots are the finals (F1, F2, ...);
 * every other entry is a playoff match numbered in list order (M1, M2, ...).
 * Attempt 2 and later of an entry is a tie replay. The bracket moves only on a
 * committed or posted result.
 */

import { formatMatchKey, type MatchOutcome } from '@openarena/event-log';
import type { BracketMatch, PlayoffFormat, SlotRef } from '@openarena/schemas';
import type { MatchLevel, MatchState } from '../match.js';
import type { MatchResult } from '../results.js';
import { emptyPlayoffs, type OpenArenaState, type PlayoffsSlice } from '../state.js';
import { selectionView, type AllianceView, type SelectionClock } from './alliance-selection.js';
import { PLAYOFF_SAYS } from './playoff-says.js';

export type BracketColumn = 'upper' | 'lower' | 'finals';
export type SeriesStatus = 'waiting' | 'scheduled' | 'onField' | 'decided' | 'notNeeded';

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
  return s.level === 'final' ? `Final ${s.set}` : `Playoff match ${s.set}`;
}

export function seriesShort(format: Pick<PlayoffFormat, 'matches'>, id: string): string {
  const s = seriesSlot(format, id);
  return s.level === 'final' ? `F${s.set}` : `M${s.set}`;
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

/**
 * The outcome to store with a bracket match's result when a disqualification,
 * not the score, decided it. Undefined when the score decided it, and for a
 * match outside the bracket. Everyone else reads the stored outcome.
 */
export function playoffOutcome(slice: PlayoffsSlice | undefined, matchKey: string, result: Pick<MatchResult, 'sides' | 'result'>): MatchOutcome | undefined {
  if (!slice?.bracket.matchSeries[matchKey]) return undefined;
  const decided = playoffMatchOutcome(result, slice.bracket.dqLosesForAlliance);
  if (decided === null || decided === playoffMatchOutcome(result, false)) return undefined;
  return { winner: decided === 'tie' ? null : decided, tie: decided === 'tie', reason: 'disqualification' };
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
  return playoffMatchOutcome(result, slice.bracket.dqLosesForAlliance);
}

/**
 * True while an if-needed entry still has to be played. A double elimination
 * final group is a series: it ends when one alliance has won most of its
 * entries, whatever either alliance lost before the finals.
 */
function stillNeeded(format: PlayoffFormat, decided: Map<string, { winner: number; loser: number }>, entryId: string): boolean {
  const finals = finalGroup(format);
  if (format.kind === 'doubleElimination' && finals.includes(entryId)) {
    const groupWins = new Map<number, number>();
    for (const id of finals) {
      const d = decided.get(id);
      if (d) groupWins.set(d.winner, (groupWins.get(d.winner) ?? 0) + 1);
    }
    const majority = Math.floor(finals.length / 2) + 1;
    return ![...groupWins.values()].some((w) => w >= majority);
  }
  const wins = new Map<number, number>();
  const losses = new Map<number, number>();
  for (const d of decided.values()) {
    wins.set(d.winner, (wins.get(d.winner) ?? 0) + 1);
    losses.set(d.loser, (losses.get(d.loser) ?? 0) + 1);
  }
  if (format.kind === 'bestOf') return ![...wins.values()].some((w) => w >= 2);
  if (format.kind === 'doubleElimination') return Array.from({ length: format.alliances }, (_, i) => i + 1).filter((a) => (losses.get(a) ?? 0) < 2).length > 1;
  return true;
}

function resolveRef(ref: SlotRef, decided: Map<string, { winner: number; loser: number }>): number | null {
  if ('seed' in ref) return ref.seed;
  if ('winnerOf' in ref) return decided.get(ref.winnerOf)?.winner ?? null;
  return decided.get(ref.loserOf)?.loser ?? null;
}

interface EntryPlan {
  entry: BracketMatch;
  red: number | null;
  blue: number | null;
  status: 'decided' | 'notNeeded' | 'blocked' | 'ready';
}

/** Each entry's slots and whether it may be played, from the decided entries. */
function planEntries(format: PlayoffFormat, decided: Map<string, { winner: number; loser: number }>): EntryPlan[] {
  const finals = finalGroup(format);
  const out: EntryPlan[] = [];
  format.matches.forEach((entry) => {
    const red = resolveRef(entry.red, decided);
    const blue = resolveRef(entry.blue, decided);
    if (decided.has(entry.id)) return out.push({ entry, red, blue, status: 'decided' });
    const earlierSettled = out.every((p) => p.status === 'decided' || p.status === 'notNeeded');
    if (finals.includes(entry.id) && !earlierSettled) return out.push({ entry, red, blue, status: 'blocked' });
    if (entry.ifNeeded && earlierSettled && !stillNeeded(format, decided, entry.id)) return out.push({ entry, red, blue, status: 'notNeeded' });
    if (entry.ifNeeded && !earlierSettled) return out.push({ entry, red, blue, status: 'blocked' });
    out.push({ entry, red, blue, status: red !== null && blue !== null ? 'ready' : 'blocked' });
  });
  return out;
}

function decidedOf(slice: PlayoffsSlice): Map<string, { winner: number; loser: number }> {
  return new Map(slice.bracket.advanced.map((a) => [a.seriesId, { winner: a.winner, loser: a.loser }]));
}

/**
 * What the bracket should write now: advances for committed results, then
 * matches whose slots are known. Applying them and calling again gives [].
 */
export function playoffWrites(state: OpenArenaState): PlayoffWrite[] {
  const slice = state.playoffs ?? emptyPlayoffs();
  const format = slice.bracket.format;
  if (!slice.bracket.published || !format) return [];
  const writes: PlayoffWrite[] = [];
  const decided = decidedOf(slice);
  for (const entry of format.matches) {
    if (decided.has(entry.id)) continue;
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
  for (const plan of planEntries(format, decided)) {
    if (plan.status !== 'ready') continue;
    const attempts = attemptsOf(state, slice, plan.entry.id);
    const last = attempts.at(-1);
    const slot = seriesSlot(format, plan.entry.id);
    const schedule = (n: number) =>
      writes.push({ kind: 'schedule', seriesId: plan.entry.id, matchKey: formatMatchKey({ level: slot.level, set: slot.set, number: n }), level: slot.level, set: slot.set, number: n, red: plan.red!, blue: plan.blue! });
    if (!last) schedule(1);
    else if (format.tiesReplay && attemptOutcome(state, slice, last) === 'tie') schedule(attempts.length + 1);
  }
  return writes;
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
  /** Set when a disqualification, not the score, decided the series. */
  decidedBy: 'disqualification' | null;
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
  const plans = planEntries(format, decided);
  const series: SeriesView[] = plans.map((p) => {
    const id = p.entry.id;
    const keys = attemptsOf(state, slice, id);
    const last = keys.at(-1);
    const record = last ? state.matches.byKey[last] : undefined;
    const result = last ? state.scoring.results[last] : undefined;
    let status: SeriesStatus = 'waiting';
    if (p.status === 'decided') status = 'decided';
    else if (p.status === 'notNeeded') status = 'notNeeded';
    else if (record) status = ON_FIELD.includes(record.state) ? 'onField' : 'scheduled';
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
    };
  });
  const settled = plans.every((p) => p.status === 'decided' || p.status === 'notNeeded');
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
