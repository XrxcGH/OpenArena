/**
 * Scorer stations, their entries, and what the head referee panel commits.
 *
 * A breakdown is addressed by flat paths so a station's entry, a difference
 * between two stations, and a head referee adjustment all name the same
 * thing:
 *
 *   s.<side>.<field>             side-scope values
 *   r.<side>.<station>.<field>   robot-scope values (station from the pack, such as red1)
 *   f.<field>.<instance>         shared field elements
 *
 * Head referee values override every station's and settle any difference,
 * until a scorer sends a newer value that is not the same.
 */

import type { MatchResultFlag, SideScore, TeamNumber } from '@openarena/event-log';
import type { ScoringField, SeasonPack } from '@openarena/schemas';
import type { ScorerStationDefinition } from '../event.js';
import type { CommittedCard } from './crew-views.js';
import type { Side } from '../match.js';
import type { CorrectionChange, MatchResult } from '../results.js';
import { computeSideScores, emptyBreakdown, rankingPointsFor, resultFlag, type EntryValue, type MatchBreakdown, type SetOver, type StationEntry } from '../scoring.js';

export type FlatValues = Record<string, EntryValue>;

/** The station id the head referee panel enters under. */
export const HEAD_REFEREE_STATION = 'headReferee';
/** The side value for a station that scores shared field elements. */
export const FIELD_STATION_SIDE = 'field';

export interface PathInfo {
  field: ScoringField;
  /** Side id for side and robot scope; null for field scope. */
  side: string | null;
  /** Pack station id for robot scope. */
  station: string | null;
  instance: number | null;
  /** Plain label, such as "Red: Gears scored in AUTO" or "Planter owner 2". */
  label: string;
  /** The team whose robot this is, for robot scope with a team in that slot; else null. */
  team: TeamNumber | null;
}

function sideLabel(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1);
}

/** Every path a breakdown for these sides has. */
export function allPaths(pack: SeasonPack, sides: ReadonlyArray<{ id: string; teams: TeamNumber[] }>): Map<string, PathInfo> {
  const out = new Map<string, PathInfo>();
  for (const f of pack.scoringSchema.fields) {
    if (f.scope === 'field') {
      const count = f.instances ?? 1;
      for (let i = 0; i < count; i += 1) {
        out.set(`f.${f.id}.${i}`, { field: f, side: null, station: null, instance: i, label: count > 1 ? `${f.label} ${i + 1}` : f.label, team: null });
      }
      continue;
    }
    for (const side of sides) {
      if (f.scope === 'side') out.set(`s.${side.id}.${f.id}`, { field: f, side: side.id, station: null, instance: null, label: `${sideLabel(side.id)}: ${f.label}`, team: null });
      else {
        pack.stations
          .filter((st) => st.startsWith(side.id))
          .forEach((st, i) => {
            const team = side.teams[i];
            out.set(`r.${side.id}.${st}.${f.id}`, {
              field: f,
              side: side.id,
              station: st,
              instance: null,
              label: `${sideLabel(side.id)} ${team ? `team ${team}` : st}: ${f.label}`,
              team: team ?? null,
            });
          });
      }
    }
  }
  return out;
}

/** Paths one scorer station may enter. The head referee may enter every path. */
export function pathsForStation(
  pack: SeasonPack,
  station: Pick<ScorerStationDefinition, 'stationId' | 'side' | 'sides' | 'fields'>,
  sides: ReadonlyArray<{ id: string; teams: TeamNumber[] }>,
): Map<string, PathInfo> {
  const all = allPaths(pack, sides);
  if (station.stationId === HEAD_REFEREE_STATION) return all;
  const out = new Map<string, PathInfo>();
  for (const [path, info] of all) {
    if (info.field.entry === 'headReferee') continue;
    if (station.fields.length > 0 && !station.fields.includes(info.field.id)) continue;
    if (!(station.sides ?? [station.side]).includes(info.side ?? FIELD_STATION_SIDE)) continue;
    out.set(path, info);
  }
  return out;
}

/** One scorer station per side, plus a field station when the pack has shared elements. */
export function defaultStations(pack: SeasonPack, sideIds: string[]): ScorerStationDefinition[] {
  const stations: ScorerStationDefinition[] = sideIds.map((id) => ({ stationId: id, label: `${sideLabel(id)} scorer`, side: id, fields: [] }));
  if (pack.scoringSchema.fields.some((f) => f.scope === 'field' && f.entry !== 'headReferee')) {
    stations.push({ stationId: FIELD_STATION_SIDE, label: 'Field scorer', side: FIELD_STATION_SIDE, fields: [] });
  }
  return stations;
}

/** A plain sentence when the value does not fit the field, else null. */
export function valueProblem(info: PathInfo, value: unknown): string | null {
  const f = info.field;
  if (f.kind === 'boolean') return typeof value === 'boolean' ? null : `${info.label} is yes or no.`;
  if (f.kind === 'count') {
    if (typeof value !== 'number' || !Number.isInteger(value)) return `${info.label} is a whole number.`;
    if ((f.min !== undefined && value < f.min) || (f.max !== undefined && value > f.max)) return `${info.label} must be from ${f.min ?? 0} to ${f.max ?? 'any'}.`;
    return null;
  }
  return (f.choices ?? []).includes(String(value)) ? null : `${info.label} must be one of ${(f.choices ?? []).join(', ')}.`;
}

/** Sentences for every value a station may not enter or that does not fit; empty when the entry is good. */
export function entryProblems(
  pack: SeasonPack,
  station: Pick<ScorerStationDefinition, 'stationId' | 'side' | 'sides' | 'fields'>,
  sides: ReadonlyArray<{ id: string; teams: TeamNumber[] }>,
  values: Record<string, unknown>,
): string[] {
  const allowed = pathsForStation(pack, station, sides);
  const problems: string[] = [];
  for (const [path, value] of Object.entries(values)) {
    const info = allowed.get(path);
    if (!info) {
      problems.push(`This station does not score "${path}".`);
      continue;
    }
    const p = valueProblem(info, value);
    if (p) problems.push(p);
  }
  return problems;
}

/** A breakdown from flat values, starting from zeros. */
export function breakdownFromFlat(pack: SeasonPack, sides: ReadonlyArray<{ id: string; teams: TeamNumber[] }>, flat: FlatValues): MatchBreakdown {
  const b = emptyBreakdown(pack, sides.map((s) => ({ id: s.id, teams: s.teams })));
  for (const [path, value] of Object.entries(flat)) {
    const parts = path.split('.');
    if (parts[0] === 's' && parts.length === 3) {
      const side = b.sides[parts[1]!];
      if (side) side.values[parts[2]!] = value;
    } else if (parts[0] === 'r' && parts.length === 4) {
      const robot = b.sides[parts[1]!]?.robots.find((r) => r.station === parts[2]);
      if (robot) robot.values[parts[3]!] = value;
    } else if (parts[0] === 'f' && parts.length === 3) {
      const arr = b.field[parts[1]!];
      const i = Number(parts[2]);
      if (arr && Number.isInteger(i) && i >= 0 && i < arr.length) arr[i] = value;
    }
  }
  return b;
}

/** Flat values from a breakdown. */
export function flattenBreakdown(b: MatchBreakdown): FlatValues {
  const out: FlatValues = {};
  for (const [sideId, side] of Object.entries(b.sides)) {
    for (const [f, v] of Object.entries(side.values)) out[`s.${sideId}.${f}`] = v;
    for (const r of side.robots) for (const [f, v] of Object.entries(r.values)) out[`r.${sideId}.${r.station}.${f}`] = v;
  }
  for (const [f, arr] of Object.entries(b.field)) arr.forEach((v, i) => (out[`f.${f}.${i}`] = v));
  return out;
}

/**
 * What a correction changed: each flat value that differs, then each side
 * whose disqualified teams differ (as space-separated team numbers, or empty).
 */
export function correctionChanges(before: Pick<MatchResult, 'breakdown' | 'sides'> | undefined, after: Pick<MatchResult, 'breakdown' | 'sides'>): CorrectionChange[] {
  const a = before ? flattenBreakdown(before.breakdown) : {};
  const b = flattenBreakdown(after.breakdown);
  const out: CorrectionChange[] = [];
  for (const path of [...new Set([...Object.keys(a), ...Object.keys(b)])].sort()) {
    const was = a[path] ?? null;
    const now = b[path] ?? null;
    if (JSON.stringify(was) !== JSON.stringify(now)) out.push({ path, before: was as CorrectionChange['before'], after: now as CorrectionChange['after'] });
  }
  for (const side of after.sides) {
    const was = (before?.sides.find((s) => s.id === side.id)?.disqualified ?? []).join(' ');
    const now = side.disqualified.join(' ');
    if (was !== now) out.push({ path: `${side.id}.disqualified`, before: was, after: now });
  }
  return out;
}

export interface EntryDifference {
  path: string;
  label: string;
  values: Array<{ stationId: string; value: EntryValue }>;
  /** True when a head referee value settles it. */
  settled: boolean;
}

/** A value the head referee set, fouls aside, with what each scorer station sent for it. */
export interface RefereeValue {
  path: string;
  label: string;
  value: EntryValue;
  said: Array<{ stationId: string; value: EntryValue }>;
}

const same = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * What each value of a new head referee entry was set over. `set` names the values this entry set; one it
 * only carries along keeps what it had. An entry from before beta 9 names none, so there a changed value counts as set.
 */
export function setOver(flat: FlatValues, set: readonly string[] | undefined, entries: Record<string, StationEntry>): Record<string, SetOver> {
  const prev = entries[HEAD_REFEREE_STATION];
  const out: Record<string, SetOver> = {};
  for (const [path, value] of Object.entries(flat)) {
    const kept = prev?.over?.[path];
    if (kept && !set?.includes(path) && same(prev?.flat?.[path], value)) {
      out[path] = kept;
      continue;
    }
    const over: SetOver = { said: {}, returns: {} };
    for (const [id, e] of Object.entries(entries)) {
      if (id === HEAD_REFEREE_STATION || !e.flat || !(path in e.flat)) continue;
      over.said[id] = e.flat[path]!;
      if (!e.returns) continue;
      over.returns[id] = e.returns;
      if (e.finalReturns !== e.returns) over.counting = [...(over.counting ?? []), id];
    }
    out[path] = over;
  }
  return out;
}

/** True when a station sent this value after the head referee set another one: counted again after a send back, sent as final since, or changed since. */
function sentSince(over: SetOver | undefined, stationId: string, value: EntryValue, { returns = 0, finalReturns }: StationEntry): boolean {
  return over !== undefined && (returns > (over.returns[stationId] ?? 0) || (over.counting?.includes(stationId) === true && finalReturns === returns) || !same(over.said[stationId], value));
}

/** The head referee's values among `paths` that changed after the screen showed them, here or from a scorer (`saw` also has the head referee's own). One already dropped is left out. */
export function droppedUnseen(paths: readonly string[], saw: Record<string, Record<string, unknown> | undefined>, entries: Record<string, StationEntry>): string[] {
  return paths.filter((path) => path in (entries[HEAD_REFEREE_STATION]?.flat ?? {}) && Object.entries(entries).some(([id, e]) => e.flat !== undefined && path in e.flat && !same(e.flat[path], saw[path]?.[id])));
}

/** The values among `paths` that a scorer, or the head referee on another device, changed after the screen showed them (`saw`, by path and station). One that is the same as the new value is left out. */
export function newerThanSeen(values: Record<string, unknown>, saw: Record<string, Record<string, unknown> | undefined>, entries: Record<string, StationEntry>): string[] {
  return Object.keys(values).filter((path) =>
    Object.entries(entries).some(([id, e]) => e.flat !== undefined && path in e.flat && !same(e.flat[path], values[path]) && !same(e.flat[path], saw[path]?.[id])),
  );
}

/** The values of one lost station that the head referee scored as zero. */
export interface StationZeros {
  stationId: string;
  values: FlatValues;
}

export interface MergedEntries {
  flat: FlatValues;
  breakdown: MatchBreakdown;
  differences: EntryDifference[];
  /** Station ids with no entry and not marked lost. */
  missing: string[];
  /** Paths the head referee set. */
  adjusted: string[];
  /** The values the head referee set, fouls aside. Each can be dropped, so the scorer's value counts again. */
  refereeValues: RefereeValue[];
  /**
   * For each station marked lost: the paths only it would have scored that
   * the head referee has not set yet, with each path's empty value (the
   * "score as zero" values). Commit waits until each is set.
   */
  lostUnset: Array<{ stationId: string; paths: string[]; zeros: FlatValues }>;
  /** For each station marked lost that sent nothing: its values the head referee scored as zero, when there are several. They are in `refereeValues` too. */
  zeroed: StationZeros[];
  /** Station ids whose newest entry was sent as final, in station order. */
  sentFinal: string[];
  /** Scorer station ids with an entry whose newest one is not final, and not marked lost: they are still working. */
  notFinal: string[];
  /** How many scorer stations sent final, of how many there are: the desk's heading ("2 of 4 stations sent final"). */
  counts: ReviewCounts;
  /** For each station with an entry: how many of its values the tablet sent, and which nobody touched. */
  entered: StationEntered[];
}

/** Scorer stations that sent final, of the stations set up for the event. The head referee panel is not a station here. */
export interface ReviewCounts {
  sentFinal: number;
  stations: number;
}

/** The values one station's tablet sent. A zero sent on purpose counts; a value left alone does not. */
export interface StationEntered {
  stationId: string;
  entered: number;
  total: number;
  /** Values of this station that no tablet sent and the head referee did not set. They count as zero. */
  untouched: string[];
  /** Values its tablet did not send that the head referee set. */
  refereeSet: number;
  /** Values its tablet sent that the head referee set to something else. */
  refereeChanged: number;
}

/** How many of a station's values its tablet sent. The desk and the head referee panel both read this. */
export function stationEntered(
  pack: SeasonPack,
  station: Pick<ScorerStationDefinition, 'stationId' | 'side' | 'sides' | 'fields'>,
  sides: ReadonlyArray<{ id: string; teams: TeamNumber[] }>,
  entry: Pick<StationEntry, 'flat'> | null | undefined,
): { entered: number; total: number } {
  const paths = [...pathsForStation(pack, station, sides).keys()];
  const flat = entry?.flat ?? {};
  return { entered: paths.filter((p) => p in flat).length, total: paths.length };
}

/** What stays in the score when a station that sent part of its values is marked lost. */
export function lostPartWords(n: Omit<StationEntered, 'stationId'>): string {
  const rest = n.total - n.entered;
  const zero = n.untouched.length;
  if (n.entered === 0 && zero === n.total) return n.total === 1 ? 'It sent no values, so its 1 value counts as zero.' : `It sent no values, so all ${n.total} count as zero.`;
  const count = n.entered >= n.total ? (n.total === 1 ? 'its 1' : `all ${n.total}`) : `${n.entered} of ${n.total}`;
  const sent =
    n.entered === 0
      ? 'It sent no values.'
      : n.refereeChanged > 0
        ? `It sent ${count} ${n.total === 1 ? 'value' : 'values'}, and the head referee changed ${n.refereeChanged} of them.`
        : `What it sent, ${count} ${n.total === 1 ? 'value' : 'values'}, stays in the score.`;
  if (rest <= 0) return sent;
  const them = n.entered === 0 ? (rest === 1 ? 'it' : 'them all') : 'the rest';
  if (zero === rest) return `${sent} ${rest === 1 ? 'The other one counts' : 'The rest count'} as zero.`;
  if (zero > 0) return `${sent} Of ${n.entered === 0 ? 'them' : 'the rest'}, ${zero} ${zero === 1 ? 'counts' : 'count'} as zero.`;
  return `${sent} The head referee ${n.refereeSet === rest ? '' : 'or another station '}set ${them}.`;
}

type StationRef = Pick<ScorerStationDefinition, 'stationId'> & Partial<Pick<ScorerStationDefinition, 'side' | 'sides' | 'fields'>>;

/**
 * Station entries combined into one breakdown, with differences between stations that scored the same thing, and
 * between a head referee value and one a scorer sent since. `closed` leaves the second kind out: a commit answered it.
 */
export function mergeEntries(
  pack: SeasonPack,
  sides: ReadonlyArray<{ id: string; teams: TeamNumber[] }>,
  stations: ReadonlyArray<StationRef>,
  entries: Record<string, StationEntry>,
  lost: Record<string, string> = {},
  closed = false,
): MergedEntries {
  const labels = allPaths(pack, sides);
  const byPath = new Map<string, Array<{ stationId: string; value: EntryValue }>>();
  for (const [stationId, entry] of Object.entries(entries)) {
    if (stationId === HEAD_REFEREE_STATION) continue;
    for (const [path, value] of Object.entries(entry.flat ?? {})) {
      if (!labels.has(path)) continue;
      const list = byPath.get(path) ?? [];
      list.push({ stationId, value });
      byPath.set(path, list);
    }
  }
  const hr = entries[HEAD_REFEREE_STATION]?.flat ?? {};
  const over = entries[HEAD_REFEREE_STATION]?.over ?? {};
  const flat: FlatValues = {};
  const differences: EntryDifference[] = [];
  for (const [path, list] of byPath) {
    flat[path] = list[0]!.value;
    if (!closed && path in hr && list.some((x) => !same(x.value, hr[path]) && sentSince(over[path], x.stationId, x.value, entries[x.stationId]!))) {
      differences.push({ path, label: labels.get(path)!.label, values: [{ stationId: HEAD_REFEREE_STATION, value: hr[path]! }, ...list], settled: false });
    } else if (new Set(list.map((x) => JSON.stringify(x.value))).size > 1) {
      differences.push({ path, label: labels.get(path)!.label, values: list, settled: path in hr });
    }
  }
  const adjusted: string[] = [];
  for (const [path, value] of Object.entries(hr)) {
    if (!labels.has(path)) continue;
    flat[path] = value;
    adjusted.push(path);
  }
  const refereeValues: RefereeValue[] = [...labels]
    .filter(([path, info]) => path in hr && info.field.entry !== 'headReferee')
    .map(([path, info]) => ({ path, label: info.label, value: hr[path]!, said: byPath.get(path) ?? [] }));
  const missing = stations.map((s) => s.stationId).filter((id) => !entries[id] && !(id in lost));
  // A lost station's values stay at the empty defaults unless someone sets them: never commit those silently.
  const empty = flattenBreakdown(emptyBreakdown(pack, sides.map((s) => ({ id: s.id, teams: s.teams }))));
  const lostUnset: MergedEntries['lostUnset'] = [];
  const zeroed: StationZeros[] = [];
  for (const st of stations) {
    if (!(st.stationId in lost) || entries[st.stationId] || st.side === undefined) continue;
    const unsent = [...pathsForStation(pack, { stationId: st.stationId, side: st.side, ...(st.sides ? { sides: st.sides } : {}), fields: st.fields ?? [] }, sides).keys()].filter((p) => !byPath.has(p));
    const zeros = unsent.filter((p) => p in hr && same(hr[p], empty[p] ?? 0) && !zeroed.some((z) => p in z.values));
    if (zeros.length > 1) zeroed.push({ stationId: st.stationId, values: Object.fromEntries(zeros.map((p) => [p, hr[p]!])) });
    const paths = unsent.filter((p) => !(p in hr));
    if (paths.length === 0) continue;
    lostUnset.push({ stationId: st.stationId, paths, zeros: Object.fromEntries(paths.map((p) => [p, empty[p] ?? 0])) });
  }
  const entered: StationEntered[] = [];
  for (const st of stations) {
    if (!entries[st.stationId] || st.side === undefined || st.stationId === HEAD_REFEREE_STATION) continue;
    const def = { stationId: st.stationId, side: st.side, ...(st.sides ? { sides: st.sides } : {}), fields: st.fields ?? [] };
    const paths = [...pathsForStation(pack, def, sides).keys()];
    const untouched = paths.filter((p) => !byPath.has(p) && !(p in hr));
    const sent = entries[st.stationId]!.flat ?? {};
    const refereeSet = paths.filter((p) => p in hr && !(p in sent)).length;
    const refereeChanged = paths.filter((p) => p in hr && p in sent && JSON.stringify(hr[p]) !== JSON.stringify(sent[p])).length;
    entered.push({ stationId: st.stationId, ...stationEntered(pack, def, sides, entries[st.stationId]), untouched, refereeSet, refereeChanged });
  }
  const scorers = stations.filter((s) => s.stationId !== HEAD_REFEREE_STATION);
  const sentFinal = scorers.map((s) => s.stationId).filter((id) => entries[id]?.final === true);
  const notFinal = scorers.map((s) => s.stationId).filter((id) => entries[id] && entries[id]!.final !== true && !(id in lost));
  return { flat, breakdown: breakdownFromFlat(pack, sides, flat), differences, missing, adjusted, refereeValues, lostUnset, zeroed, sentFinal, notFinal, counts: { sentFinal: sentFinal.length, stations: scorers.length }, entered };
}

/** Plain sentences for why a match cannot be committed yet; empty when it can. `label` names a station, such as "Red scorer". */
export function commitBlockers(merged: MergedEntries, label: (stationId: string) => string = (id) => id): string[] {
  const out: string[] = [];
  if (merged.missing.length > 0) {
    out.push(`Waiting for ${merged.missing.map(label).join(', ')}. Wait for the entry to sync, or mark the station lost with a reason.`);
  }
  // A station counts as done only on its newest final entry.
  if ((merged.notFinal ?? []).length > 0) {
    out.push(`Waiting for ${merged.notFinal.map(label).join(', ')} to send final. Ask the scorer to send final, or mark the station lost with a reason.`);
  }
  for (const d of merged.differences.filter((x) => !x.settled)) {
    const said = d.values.map((v) => `${label(v.stationId)}: ${String(v.value)}`).join(', ');
    out.push(
      d.values.some((v) => v.stationId === HEAD_REFEREE_STATION)
        ? `The head referee and a scorer differ on ${d.label} (${said}). Choose the value on the head referee panel.`
        : `Stations differ on ${d.label} (${said}). Set the value on this panel.`,
    );
  }
  for (const l of merged.lostUnset ?? []) {
    const n = l.paths.length;
    out.push(
      `${label(l.stationId)} was marked lost, so ${n} ${n === 1 ? 'value it scores is' : 'values it scores are'} not set. Set each on the head referee panel, or score them as zero there with a reason.`,
    );
  }
  return out;
}

/** The pack-defined object written with a committed score. */
export interface CommitPack {
  [key: string]: unknown;
  breakdown: MatchBreakdown;
  aggregates: Record<string, Record<string, number>>;
  rp: Record<string, Record<string, number>>;
  dq: Record<string, TeamNumber[]>;
  surrogates: Record<string, TeamNumber[]>;
  tier: string;
  /** At an event with a crew: the yellow and red cards, and the scores as played when a red card made one 0. */
  cards?: CommittedCard[];
  playedScores?: Record<string, number>;
}

export interface CommitPayload {
  sides: SideScore[];
  result?: MatchResultFlag;
  pack: CommitPack;
}

/** Scores, result, ranking points, and breakdown for `score.final` or `score.corrected`. */
export function buildCommit(
  pack: SeasonPack,
  sides: ReadonlyArray<Side>,
  breakdown: MatchBreakdown,
  options: { dq?: TeamNumber[]; tier?: string; headToHead: boolean },
): CommitPayload {
  const tier = options.tier ?? 'standard';
  const scores = computeSideScores(pack, sides.map((s) => s.id), breakdown);
  const dqSet = new Set(options.dq ?? []);
  const out: CommitPayload = {
    sides: sides.map((s) => ({ id: s.id, teams: [...s.teams], score: scores[s.id]?.score ?? 0 })),
    pack: { breakdown, aggregates: {}, rp: {}, dq: {}, surrogates: {}, tier },
  };
  for (const s of sides) {
    out.pack.aggregates[s.id] = scores[s.id]?.aggregates ?? {};
    out.pack.rp[s.id] = rankingPointsFor(pack.ranking.rankingPointRules, s.id, scores, tier).byRule;
    out.pack.dq[s.id] = s.teams.filter((t) => dqSet.has(t));
    out.pack.surrogates[s.id] = [...(s.surrogates ?? [])];
  }
  if (options.headToHead) out.result = resultFlag(scores);
  return out;
}
