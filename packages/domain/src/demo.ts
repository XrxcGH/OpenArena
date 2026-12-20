/**
 * Demo mode from a program profile and a season pack: fictional teams from
 * the profile's fixture range, the pack's periods, and seeded breakdowns
 * scored by the one evaluator. Nothing here knows a game; every value comes
 * from the profile and the pack.
 */

import type { DemoCorrection, DemoMatch, DemoMatchScore, DemoOptions, DemoScenario, PackData } from '@fieldside/event-log';
import { matchLengthSec, type ProgramProfile, type ScoringField, type SeasonPack } from '@fieldside/schemas';
import { computeSideScores, emptyBreakdown, rankingPointsFor, resultFlag, type EntryValue, type MatchBreakdown } from './scoring.js';

export interface DemoScenarioOptions {
  eventKey: string;
  matchCount: number;
  teamCount: number;
  seed: number;
  /** First match start, ms since the epoch. */
  startMs: number;
  offsetMinutes: number;
  writerVersion: string;
  fieldId?: string;
  /** Tables in play at once, for table play. */
  tables?: number;
  /** Demo pacing when the program has no season pack yet. Ignored when a pack is given. */
  matchSeconds?: number;
}

/** A demo scenario for a program, from its profile and (when it has one) its season pack. */
export function demoScenarioFor(profile: ProgramProfile, pack: SeasonPack | null, options: DemoScenarioOptions): DemoScenario {
  if (pack && pack.programId !== profile.programId) throw new Error(`The pack is for "${pack.programId}", not "${profile.programId}".`);
  const range = profile.fixtureTeamRange;
  if (options.teamCount > range.max - range.min + 1) {
    throw new Error(`${profile.displayName} has ${range.max - range.min + 1} fixture team numbers, fewer than ${options.teamCount}.`);
  }
  const teams = Array.from({ length: options.teamCount }, (_, i) => String(range.min + i));
  const alliance = profile.shape.kind === 'alliance' ? profile.shape : null;
  const sides = alliance ? alliance.sides.map((s) => s.id) : Array.from({ length: options.tables ?? 4 }, (_, i) => `table${i + 1}`);
  const matchSeconds = pack ? matchLengthSec(pack) : options.matchSeconds;
  if (matchSeconds === undefined) throw new Error('With no season pack, say how long a demo match runs (matchSeconds).');
  const reset = pack ? pack.fieldResetSec : 120;
  return {
    program: profile.programId,
    eventKey: options.eventKey,
    sides,
    teamsPerSide: alliance ? alliance.teamsPerSide : 1,
    headToHead: alliance !== null,
    teams,
    matchCount: options.matchCount,
    fieldId: options.fieldId ?? '1',
    periods: pack ? pack.periods.map((p) => ({ id: p.id, startSec: p.startSec })) : [],
    matchSeconds,
    cycleSec: matchSeconds + Math.max(reset, 90),
    startMs: options.startMs,
    offsetMinutes: options.offsetMinutes,
    seed: options.seed,
    packId: pack ? pack.packId : null,
    writerVersion: options.writerVersion,
  };
}

function randomValue(field: ScoringField, random: () => number): EntryValue {
  if (field.kind === 'boolean') return random() < 0.5;
  if (field.kind === 'choice') {
    const choices = field.choices ?? [];
    return choices[Math.floor(random() * choices.length)] ?? 'none';
  }
  const min = field.min ?? 0;
  // Head referee entries (fouls) are rare and small; scorer counts are modest.
  if (field.entry === 'headReferee') return random() < 0.6 ? min : min + Math.floor(random() * 3);
  const max = Math.min(field.max ?? min + 10, min + 10);
  return min + Math.floor(random() * (max - min + 1));
}

/** A seeded breakdown that passes the pack's own checks. */
export function randomBreakdown(pack: SeasonPack, sides: DemoMatch['sides'], random: () => number): MatchBreakdown {
  const b = emptyBreakdown(pack, sides);
  for (const f of pack.scoringSchema.fields) {
    if (f.scope === 'field') b.field[f.id] = (b.field[f.id] ?? []).map(() => randomValue(f, random));
    else
      for (const side of Object.values(b.sides)) {
        if (f.scope === 'side') side.values[f.id] = randomValue(f, random);
        else for (const robot of side.robots) robot.values[f.id] = randomValue(f, random);
      }
  }
  return b;
}

/** Scores a breakdown into what the demo writer commits. */
export function scoreBreakdown(pack: SeasonPack, sides: DemoMatch['sides'], breakdown: MatchBreakdown, tier = 'standard'): DemoMatchScore {
  const sideIds = sides.map((s) => s.id);
  const scores = computeSideScores(pack, sideIds, breakdown);
  const headReferee = pack.scoringSchema.fields.filter((f) => f.entry === 'headReferee');
  const entries: DemoMatchScore['entries'] = sideIds.map((id) => {
    const side = breakdown.sides[id]!;
    const values = Object.fromEntries(Object.entries(side.values).filter(([k]) => !headReferee.some((f) => f.id === k)));
    return { side: id, pack: { packId: pack.packId, sides: { [id]: { values, robots: side.robots } } } };
  });
  if (Object.keys(breakdown.field).length > 0) entries.push({ side: 'field', pack: { packId: pack.packId, field: breakdown.field } });
  const fouls: NonNullable<DemoMatchScore['fouls']> = [];
  for (const f of headReferee) {
    if (f.scope !== 'side') continue;
    for (const id of sideIds) {
      const count = breakdown.sides[id]?.values[f.id];
      if (typeof count === 'number' && count > 0) fouls.push({ side: id, foul: f.id, count });
    }
  }
  const aggregates: PackData = {};
  const rankingPoints: PackData = {};
  for (const id of sideIds) {
    aggregates[id] = scores[id]!.aggregates;
    rankingPoints[id] = rankingPointsFor(pack.ranking.rankingPointRules, id, scores, tier).byRule;
  }
  return {
    sides: sideIds.map((id) => ({ id, score: scores[id]!.score })),
    ...(sideIds.length > 1 ? { result: resultFlag(scores) } : {}),
    entries,
    fouls,
    pack: { packId: pack.packId, breakdown, aggregates, rankingPoints },
  };
}

/** Demo scoring options for a pack: seeded breakdowns, and a correction that adds one missed scorer count. */
export function packDemoOptions(pack: SeasonPack): Pick<DemoOptions, 'scoreMatch' | 'correct'> {
  return {
    scoreMatch: (match, random) => scoreBreakdown(pack, match.sides, randomBreakdown(pack, match.sides, random)),
    correct: (match, score): DemoCorrection => {
      const before = (score.pack as { breakdown: MatchBreakdown }).breakdown;
      const breakdown = JSON.parse(JSON.stringify(before)) as MatchBreakdown;
      const sideId = match.sides[0]!.id;
      const side = breakdown.sides[sideId]!;
      const field = pack.scoringSchema.fields.find(
        (f) => f.scope === 'side' && f.kind === 'count' && f.entry !== 'headReferee' && f.points > 0 && Number(side.values[f.id] ?? 0) < (f.max ?? Infinity),
      );
      if (!field) throw new Error(`Pack "${pack.packId}" has no side count a demo correction can add to.`);
      side.values[field.id] = Number(side.values[field.id] ?? 0) + 1;
      return { score: scoreBreakdown(pack, match.sides, breakdown), reason: `Demo correction: one missed on review (${field.label}).` };
    },
  };
}
