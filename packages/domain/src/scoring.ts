/**
 * The one evaluator that turns a breakdown into points per side by the season
 * pack's scoring schema, so no two places can add up a match differently.
 */

import type { Aggregate, FieldSelector, RankingPointRule, ScoringField, SeasonPack } from '@openarena/schemas';
import type { MatchResultFlag, TeamNumber } from '@openarena/event-log';

export type EntryValue = number | boolean | string;

export interface RobotEntry {
  /** Station id from the pack, such as red1. */
  station: string;
  team: TeamNumber | null;
  values: Record<string, EntryValue>;
}

export interface SideBreakdown {
  /** Side-scope values by scoring field id. */
  values: Record<string, EntryValue>;
  /** Robot-scope values, one entry per station on this side. */
  robots: RobotEntry[];
}

export interface MatchBreakdown {
  sides: Record<string, SideBreakdown>;
  /** Field-scope values by scoring field id, one per instance. */
  field: Record<string, EntryValue[]>;
}

export interface Contribution {
  field: string;
  units: number;
  points: number;
}

/**
 * A side's points in one part of the match: a pack period id, `any` for
 * points that belong to no one period, or `penalty` for points credited from
 * the opponent's fouls.
 */
export interface SidePart {
  period: string;
  points: number;
}

/** The part id for points a side earns from the opponent's fouls. */
export const PENALTY_PART = 'penalty';

export interface SideScoreDetail {
  sideId: string;
  /** The `total` aggregate. */
  score: number;
  aggregates: Record<string, number>;
  contributions: Contribution[];
  /**
   * Points by part, in the pack's period order, then `any`, then `penalty`.
   * Every side lists the same parts (zeros included), so a breakdown lines up.
   */
  parts: SidePart[];
}

/** One scorer station's entry for one match. Durable on the tablet until acknowledged. */
export interface StationEntry {
  matchKey: string;
  stationId: string;
  /** Side id, or `field` for a shared-field station. */
  side: string;
  /** Revision for this station and match, from 1. */
  rev: number;
  /** Per-station delivery sequence number; the core drops duplicates by station and seq. */
  seq: number;
  values: Partial<MatchBreakdown>;
  /** The same entry as flat paths (see allinone/review.ts); what the head referee panel merges. */
  flat?: Record<string, EntryValue>;
  enteredAt: string;
  /**
   * The scorer sent this entry as final (Send final at the end of the match).
   * A final entry with no values says zero is the answer. Absent on a
   * working entry and in logs written before this field.
   */
  final?: true;
  /** The tablet that sent it. Absent in an older or imported log, and in states reduced before beta 6. */
  device?: string;
  /** On the head referee's entry: the newest foul taps counted in it. */
  taps?: string[];
  /** On a scorer's entry: how many times the match was sent back before it was sent. Absent when none. */
  returns?: number;
  /** On a scorer's entry: how many send backs were before its last Send final. Absent when none. */
  finalReturns?: number;
  /** On the head referee's entry, for each value: what it was set over, so a scorer's later value is known. */
  over?: Record<string, SetOver>;
}

/** What was known when the head referee set a value: the value of each station that had sent one, and how many send backs were before it (absent when none). */
export interface SetOver {
  said: Record<string, EntryValue>;
  returns: Record<string, number>;
  /** Stations that were counting again after a send back and had not sent final yet. Absent when none. */
  counting?: string[];
}

export interface BreakdownProblem {
  path: string;
  message: string;
}

function unitsOf(field: ScoringField, value: EntryValue | undefined): number {
  if (value === undefined) return 0;
  if (field.kind === 'boolean') return value === true ? 1 : 0;
  if (field.kind === 'count') return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  return 0;
}

/** An empty breakdown for the given sides and pack: zeros, false, and `none`. */
export function emptyBreakdown(pack: SeasonPack, sides: Array<{ id: string; teams: TeamNumber[] }>): MatchBreakdown {
  const breakdown: MatchBreakdown = { sides: {}, field: {} };
  for (const side of sides) {
    const stations = pack.stations.filter((s) => s.startsWith(side.id));
    const robots: RobotEntry[] = stations.map((station, i) => ({ station, team: side.teams[i] ?? null, values: {} }));
    breakdown.sides[side.id] = { values: {}, robots };
    for (const f of pack.scoringSchema.fields) {
      if (f.scope === 'side') breakdown.sides[side.id]!.values[f.id] = f.kind === 'boolean' ? false : 0;
      if (f.scope === 'robot') for (const r of robots) r.values[f.id] = f.kind === 'boolean' ? false : 0;
    }
  }
  for (const f of pack.scoringSchema.fields) {
    if (f.scope === 'field') {
      breakdown.field[f.id] = Array.from({ length: f.instances ?? 1 }, () => (f.kind === 'choice' ? 'none' : f.kind === 'boolean' ? false : 0));
    }
  }
  return breakdown;
}

export function checkBreakdown(pack: SeasonPack, breakdown: MatchBreakdown): BreakdownProblem[] {
  const problems: BreakdownProblem[] = [];
  const check = (f: ScoringField, value: EntryValue | undefined, path: string) => {
    if (value === undefined) return;
    if (f.kind === 'boolean' && typeof value !== 'boolean') problems.push({ path, message: `${f.label} is yes or no.` });
    if (f.kind === 'count') {
      if (typeof value !== 'number' || !Number.isInteger(value)) problems.push({ path, message: `${f.label} is a whole number.` });
      else if ((f.min !== undefined && value < f.min) || (f.max !== undefined && value > f.max)) {
        problems.push({ path, message: `${f.label} must be from ${f.min ?? 0} to ${f.max ?? 'any'}.` });
      }
    }
    if (f.kind === 'choice' && !(f.choices ?? []).includes(String(value))) {
      problems.push({ path, message: `${f.label} must be one of ${(f.choices ?? []).join(', ')}.` });
    }
  };
  for (const f of pack.scoringSchema.fields) {
    if (f.scope === 'field') {
      (breakdown.field[f.id] ?? []).forEach((v, i) => check(f, v, `field.${f.id}[${i}]`));
      continue;
    }
    for (const [sideId, side] of Object.entries(breakdown.sides)) {
      if (f.scope === 'side') check(f, side.values[f.id], `sides.${sideId}.${f.id}`);
      else side.robots.forEach((r) => check(f, r.values[f.id], `sides.${sideId}.${r.station}.${f.id}`));
    }
  }
  return problems;
}

function matches(field: ScoringField, sel: FieldSelector): boolean {
  if (sel.field !== undefined && sel.field !== field.id) return false;
  if (sel.tag !== undefined && !(field.tags ?? []).includes(sel.tag)) return false;
  if (sel.period !== undefined && sel.period !== field.period) return false;
  if (sel.excludeTag !== undefined && (field.tags ?? []).includes(sel.excludeTag)) return false;
  return true;
}

function aggregate(agg: Aggregate, fields: Map<string, ScoringField>, contributions: Contribution[]): number {
  let sum = 0;
  for (const c of contributions) {
    const f = fields.get(c.field);
    if (!f) continue;
    if (agg.select.length > 0 && !agg.select.some((sel) => matches(f, sel))) continue;
    sum += agg.measure === 'points' ? c.points : c.units;
  }
  return sum;
}

/** The part a field's points go to: `penalty` when the opponent's fouls credit them, else the field's period. */
export function partOf(field: ScoringField): string {
  return field.credit.to === 'opponent' ? PENALTY_PART : field.period;
}

/** The parts a pack's fields score in, in order: its periods as the pack lists them, then `any`, then `penalty`. */
export function packParts(pack: SeasonPack): string[] {
  const used = new Set(pack.scoringSchema.fields.map(partOf));
  const out = pack.periods.map((p) => p.id).filter((id) => used.has(id));
  for (const id of used) if (!out.includes(id) && id !== PENALTY_PART) out.push(id);
  if (used.has(PENALTY_PART)) out.push(PENALTY_PART);
  return out;
}

export function computeSideScores(pack: SeasonPack, sideIds: string[], breakdown: MatchBreakdown): Record<string, SideScoreDetail> {
  const fields = new Map(pack.scoringSchema.fields.map((f) => [f.id, f]));
  const credited: Record<string, Contribution[]> = Object.fromEntries(sideIds.map((id) => [id, []]));
  const credit = (sideId: string, field: ScoringField, units: number) => {
    if (units === 0 || !credited[sideId]) return;
    credited[sideId]!.push({ field: field.id, units, points: units * field.points });
  };

  for (const f of pack.scoringSchema.fields) {
    if (f.scope === 'field') {
      const values = breakdown.field[f.id] ?? [];
      values.forEach((value, i) => {
        if (f.credit.to === 'choice') {
          if (typeof value === 'string' && value !== 'none') credit(value, f, 1);
        } else if (f.credit.to === 'owner') {
          const owner = breakdown.field[f.credit.ownerField]?.[i];
          if (typeof owner === 'string' && owner !== 'none') credit(owner, f, unitsOf(f, value));
        }
      });
      continue;
    }
    for (const sideId of sideIds) {
      const side = breakdown.sides[sideId];
      if (!side) continue;
      const units =
        f.scope === 'side' ? unitsOf(f, side.values[f.id]) : side.robots.reduce((sum, r) => sum + unitsOf(f, r.values[f.id]), 0);
      if (f.credit.to === 'self') credit(sideId, f, units);
      else if (f.credit.to === 'opponent') for (const other of sideIds) if (other !== sideId) credit(other, f, units);
    }
  }

  const partIds = packParts(pack);
  const out: Record<string, SideScoreDetail> = {};
  for (const sideId of sideIds) {
    const contributions = credited[sideId]!;
    const aggregates: Record<string, number> = {};
    for (const agg of pack.scoringSchema.aggregates) aggregates[agg.id] = aggregate(agg, fields, contributions);
    const byPart = new Map(partIds.map((id) => [id, 0]));
    for (const c of contributions) {
      const f = fields.get(c.field);
      if (!f) continue;
      const id = partOf(f);
      byPart.set(id, (byPart.get(id) ?? 0) + c.points);
    }
    out[sideId] = { sideId, score: aggregates.total ?? 0, aggregates, contributions, parts: [...byPart].map(([period, points]) => ({ period, points })) };
  }
  return out;
}

/** Winner or tie for head-to-head play. Table play has no result flag. */
export function resultFlag(scores: Record<string, { score: number }>): MatchResultFlag {
  const entries = Object.entries(scores).sort((a, b) => b[1].score - a[1].score);
  const [first, second] = entries;
  if (!first) return { winner: null, tie: true };
  if (second && second[1].score === first[1].score) return { winner: null, tie: true };
  return { winner: first[0], tie: false };
}

/** Whether these totals reach a ranking bonus at the event's tier. A bonus with no number yet is never reached. */
export function goalReached(rule: Extract<RankingPointRule, { when: 'threshold' }>, aggregates: Readonly<Record<string, number>>, tier: string): boolean {
  const threshold = rule.atLeast[tier] === undefined ? rule.atLeast.standard : rule.atLeast[tier];
  const has = (aggregate: string, n: number): boolean => (aggregates[aggregate] ?? 0) >= n;
  return threshold !== null && threshold !== undefined && has(rule.aggregate, threshold) && (rule.also ?? []).every((a) => has(a.aggregate, a.atLeast));
}

/** Ranking points each side earns in one match, by rule id, at the event's tier. */
export function rankingPointsFor(
  rules: RankingPointRule[],
  sideId: string,
  scores: Record<string, SideScoreDetail>,
  tier = 'standard',
): { total: number; byRule: Record<string, number> } {
  const flag = resultFlag(scores);
  const byRule: Record<string, number> = {};
  for (const rule of rules) {
    let earned = false;
    if (rule.when === 'threshold') {
      earned = goalReached(rule, scores[sideId]?.aggregates ?? {}, tier);
    } else if (rule.when === 'win') earned = !flag.tie && flag.winner === sideId;
    else if (rule.when === 'tie') earned = flag.tie;
    else earned = !flag.tie && flag.winner !== sideId;
    if (earned) byRule[rule.id] = rule.rp;
  }
  return { total: Object.values(byRule).reduce((a, b) => a + b, 0), byRule };
}
