/**
 * Conformance tests for the FRC season packs: the one evaluator, fed the
 * REBUILT pack, must agree with an independent scorer written from the
 * manual's scoring table, and the ranking, standings, and schedule paths must
 * work with 3 teams a side.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { ProgramProfile, SeasonPack } from '@openarena/schemas';
import {
  buildCommit,
  checkBreakdown,
  computeSideScores,
  computeStandings,
  emptyBreakdown,
  generateSchedule,
  rankingPointsFor,
  resultFlag,
  shapeFromProfile,
  type MatchBreakdown,
  type MatchResult,
  type ScheduleRequest,
} from '../src/index.js';

const loadJson = (path: string) => JSON.parse(readFileSync(new URL(`../../schemas/data/${path}`, import.meta.url), 'utf8'));
const rebuilt = loadJson('packs/frc-2026-rebuilt.json') as SeasonPack;
const allianceScore = loadJson('packs/frc-2026-alliance-score.json') as SeasonPack;
const frc = loadJson('profiles/frc.json') as ProgramProfile;

const SIDES = [
  { id: 'red', teams: ['25501', '25502', '25503'] },
  { id: 'blue', teams: ['25504', '25505', '25506'] },
];

/** Small seeded generator so failures reproduce. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (r: () => number, max: number) => Math.floor(r() * (max + 1));

// ---------------------------------------------------------------------------
// REBUILT 2026: an independent scorer written from Table 6-4 and Table 6-6
// ---------------------------------------------------------------------------

type Alliance = 'red' | 'blue';
interface RobotIn {
  autoTower: boolean;
  /** 0 for none, else TOWER LEVEL 1, 2, or 3 at the end. */
  towerLevel: 0 | 1 | 2 | 3;
}
interface AllianceIn {
  robots: [RobotIn, RobotIn, RobotIn];
  autoFuel: number;
  teleopFuel: number;
  minorFouls: number;
  majorFouls: number;
}
type MatchIn = Record<Alliance, AllianceIn>;

const TELEOP_TOWER_POINTS = { 0: 0, 1: 10, 2: 20, 3: 30 } as const;

function oracle(m: MatchIn, a: Alliance) {
  const me = m[a];
  const opp = m[a === 'red' ? 'blue' : 'red'];
  const autoTowerPoints = 15 * me.robots.filter((r) => r.autoTower).length;
  const teleopTowerPoints = me.robots.reduce((s, r) => s + TELEOP_TOWER_POINTS[r.towerLevel], 0);
  const autoPoints = me.autoFuel + autoTowerPoints;
  const towerPoints = autoTowerPoints + teleopTowerPoints;
  const noFouls = me.autoFuel + me.teleopFuel + towerPoints;
  const foulPoints = 5 * opp.minorFouls + 15 * opp.majorFouls;
  return {
    total: noFouls + foulPoints,
    totalNoFouls: noFouls,
    autoPoints,
    autoFuelPoints: me.autoFuel,
    majorFoulPoints: 15 * opp.majorFouls,
    autoFuel: me.autoFuel,
    fuel: me.autoFuel + me.teleopFuel,
    towerPoints,
  };
}

function randomMatch(r: () => number): MatchIn {
  const robot = (): RobotIn => ({ autoTower: r() < 0.3, towerLevel: int(r, 3) as RobotIn['towerLevel'] });
  const alliance = (): AllianceIn => ({
    robots: [robot(), robot(), robot()],
    autoFuel: int(r, 40),
    teleopFuel: int(r, 400),
    minorFouls: r() < 0.5 ? 0 : int(r, 5),
    majorFouls: r() < 0.8 ? 0 : int(r, 2),
  });
  return { red: alliance(), blue: alliance() };
}

function toBreakdown(m: MatchIn): MatchBreakdown {
  const b = emptyBreakdown(rebuilt, SIDES);
  for (const a of ['red', 'blue'] as const) {
    const side = b.sides[a]!;
    const src = m[a];
    for (const key of ['autoFuel', 'teleopFuel', 'minorFouls', 'majorFouls'] as const) side.values[key] = src[key];
    side.robots.forEach((robot, i) => {
      robot.values.autoTower = src.robots[i]!.autoTower;
      robot.values.towerLevel = src.robots[i]!.towerLevel;
    });
  }
  return b;
}

const robot = (autoTower = false, towerLevel: RobotIn['towerLevel'] = 0): RobotIn => ({ autoTower, towerLevel });
const alliance = (extra: Partial<AllianceIn> = {}): AllianceIn => ({
  robots: [robot(), robot(), robot()],
  autoFuel: 0,
  teleopFuel: 0,
  minorFouls: 0,
  majorFouls: 0,
  ...extra,
});
const scoresOf = (m: MatchIn) => computeSideScores(rebuilt, ['red', 'blue'], toBreakdown(m));

describe('REBUILT pack: the evaluator agrees with a hand-written scorer', () => {
  it('builds an empty breakdown with three robots a side', () => {
    const b = emptyBreakdown(rebuilt, SIDES);
    expect(b.sides.red!.robots.map((r) => [r.station, r.team])).toEqual([
      ['red1', '25501'],
      ['red2', '25502'],
      ['red3', '25503'],
    ]);
    expect(checkBreakdown(rebuilt, b)).toEqual([]);
    const scores = computeSideScores(rebuilt, ['red', 'blue'], b);
    expect(scores.red!.score).toBe(0);
    expect(resultFlag(scores)).toEqual({ winner: null, tie: true });
  });

  it('matches on 300 seeded random matches, aggregate by aggregate', () => {
    const r = rng(2026);
    for (let n = 0; n < 300; n += 1) {
      const m = randomMatch(r);
      const b = toBreakdown(m);
      expect(checkBreakdown(rebuilt, b)).toEqual([]);
      const scores = computeSideScores(rebuilt, ['red', 'blue'], b);
      for (const a of ['red', 'blue'] as const) {
        const want = oracle(m, a);
        expect(scores[a]!.score, `match ${n} ${a}`).toBe(want.total);
        expect(scores[a]!.aggregates).toEqual(want);
      }
    }
  });

  it('scores TOWER levels, AUTO TOWER, and fouls by hand', () => {
    const tower = scoresOf({ red: alliance({ robots: [robot(false, 3), robot(false, 2), robot()] }), blue: alliance() });
    expect(tower.red!.aggregates.towerPoints).toBe(50);
    expect(scoresOf({ red: alliance({ robots: [robot(false, 3), robot(), robot()] }), blue: alliance() }).red!.score).toBe(30);
    expect(scoresOf({ red: alliance({ robots: [robot(false, 2), robot(), robot()] }), blue: alliance() }).red!.score).toBe(20);
    expect(scoresOf({ red: alliance({ robots: [robot(true), robot(), robot()] }), blue: alliance() }).red!.aggregates).toMatchObject({
      total: 15,
      autoPoints: 15,
      towerPoints: 15,
    });

    // Blue commits 2 minor fouls and 1 major foul: red gains 2 x 5 + 15 = 25, none of it in totalNoFouls.
    const fouls = scoresOf({ red: alliance({ teleopFuel: 10 }), blue: alliance({ minorFouls: 2, majorFouls: 1 }) });
    expect(fouls.red!.aggregates).toMatchObject({ total: 35, totalNoFouls: 10 });
    expect(fouls.blue!.score).toBe(0);
  });
});

describe('REBUILT ranking points', () => {
  const rules = rebuilt.ranking.rankingPointRules;

  it('gives ENERGIZED at 100 FUEL at a standard event, but not at a district championship', () => {
    const scores = scoresOf({ red: alliance({ autoFuel: 20, teleopFuel: 80 }), blue: alliance() });
    expect(rankingPointsFor(rules, 'red', scores).byRule).toEqual({ win: 3, energized: 1 });
    expect(rankingPointsFor(rules, 'red', scores, 'districtChampionship').byRule).toEqual({ win: 3 });
  });

  it('gives ENERGIZED and SUPERCHARGED at 360 FUEL', () => {
    const scores = scoresOf({ red: alliance({ teleopFuel: 360 }), blue: alliance({ teleopFuel: 400 }) });
    expect(rankingPointsFor(rules, 'red', scores)).toEqual({ total: 2, byRule: { energized: 1, supercharged: 1 } });
    expect(rankingPointsFor(rules, 'blue', scores).total).toBe(5);
  });

  it('gives TRAVERSAL at 50 TOWER points', () => {
    const scores = scoresOf({ red: alliance({ robots: [robot(false, 3), robot(false, 2), robot()] }), blue: alliance({ teleopFuel: 60 }) });
    expect(rankingPointsFor(rules, 'red', scores).byRule).toEqual({ traversal: 1 });
  });

  it('gives 3 for a win and 1 to each side for a tie', () => {
    const win = scoresOf({ red: alliance({ teleopFuel: 5 }), blue: alliance({ teleopFuel: 4 }) });
    expect(rankingPointsFor(rules, 'red', win).byRule).toEqual({ win: 3 });
    expect(rankingPointsFor(rules, 'blue', win).byRule).toEqual({});
    const tie = scoresOf({ red: alliance({ teleopFuel: 7 }), blue: alliance({ autoFuel: 7 }) });
    expect(rankingPointsFor(rules, 'red', tie).byRule).toEqual({ tie: 1 });
    expect(rankingPointsFor(rules, 'blue', tie).byRule).toEqual({ tie: 1 });
  });
});

/** A committed qualification result built the way the head referee panel builds one. */
function committed(pack: SeasonPack, key: string, sides: typeof SIDES, b: MatchBreakdown): MatchResult {
  const c = buildCommit(pack, sides, b, { headToHead: true });
  return {
    matchKey: key,
    eventId: key,
    official: true,
    source: 'openarena',
    sides: c.sides.map((s) => ({
      ...s,
      disqualified: [],
      surrogates: [],
      rankingPoints: c.pack.rp[s.id] ?? {},
      aggregates: c.pack.aggregates[s.id] ?? {},
    })),
    result: c.result,
    breakdown: b,
    committedAt: '',
  };
}

describe('REBUILT standings', () => {
  it('breaks a ranking score tie by average points without fouls, then average AUTO FUEL', () => {
    // qm1: red 25501-25503 wins 30 to 0 on TELEOP FUEL. qm2: blue 25504-25506 wins 30 to 0 on 10 AUTO FUEL and 20 TELEOP FUEL.
    // Every team has 3 RP over 2 matches and 15 average points without fouls; AUTO FUEL then puts blue's teams ahead.
    // qm3 gives teams 25501 to 25503 a win from the other alliance's fouls alone, so they lead on the ranking score with fewer points without fouls.
    const qm1 = toBreakdown({ red: alliance({ teleopFuel: 30 }), blue: alliance() });
    const qm2 = toBreakdown({ red: alliance(), blue: alliance({ autoFuel: 10, teleopFuel: 20 }) });
    const swapped = [
      { id: 'red', teams: ['25504', '25505', '25506'] },
      { id: 'blue', teams: ['25501', '25502', '25503'] },
    ];
    const results = [committed(rebuilt, 'qm1', SIDES, qm1), committed(rebuilt, 'qm2', SIDES, qm2)];
    const teams = SIDES.flatMap((s) => s.teams);
    const st = computeStandings(rebuilt, results, teams, { seed: 'frc', asOfMatch: 'qm2', official: true });
    const row = (t: string) => st.rows.find((r) => r.team === t)!;
    expect(row('25501').rankingScore).toBe(1.5);
    expect(row('25504').rankingScore).toBe(1.5);
    expect(row('25501').tiebreakers.avgNoFouls).toBe(15);
    expect(row('25504').tiebreakers.avgNoFouls).toBe(15);
    expect(row('25504').tiebreakers.avgAutoFuel).toBe(5);
    expect(st.rows.slice(0, 3).map((r) => r.team).sort()).toEqual(['25504', '25505', '25506']);

    // Fouls do not count toward the second key.
    const qm3 = toBreakdown({ red: alliance({ minorFouls: 4 }), blue: alliance() });
    const st3 = computeStandings(rebuilt, [...results, committed(rebuilt, 'qm3', swapped, qm3)], teams, {
      seed: 'frc',
      asOfMatch: 'qm3',
      official: true,
    });
    expect(st3.rows.find((r) => r.team === '25501')!.tiebreakers.avgNoFouls).toBe(10);
    expect(st3.rows.slice(0, 3).map((r) => r.team).sort()).toEqual(['25501', '25502', '25503']);
  });
});

describe('the alliance-score pack', () => {
  it('scores the entered alliance score and earns no ranking points', () => {
    const b = emptyBreakdown(allianceScore, SIDES);
    b.sides.red!.values.allianceScore = 87;
    expect(checkBreakdown(allianceScore, b)).toEqual([]);
    const scores = computeSideScores(allianceScore, ['red', 'blue'], b);
    expect(scores.red!.score).toBe(87);
    expect(scores.red!.aggregates).toEqual({ total: 87 });
    expect(rankingPointsFor(allianceScore.ranking.rankingPointRules, 'red', scores)).toEqual({ total: 0, byRule: {} });
  });

  it('orders standings by average alliance score', () => {
    const entry = (red: number, blue: number) => {
      const b = emptyBreakdown(allianceScore, SIDES);
      b.sides.red!.values.allianceScore = red;
      b.sides.blue!.values.allianceScore = blue;
      return b;
    };
    const results = [committed(allianceScore, 'qm1', SIDES, entry(87, 90)), committed(allianceScore, 'qm2', SIDES, entry(120, 60))];
    const st = computeStandings(allianceScore, results, SIDES.flatMap((s) => s.teams), { seed: 'frc', asOfMatch: 'qm2', official: true });
    expect(st.rows.every((r) => r.rankingScore === 0)).toBe(true);
    expect(st.rows.find((r) => r.team === '25501')!.tiebreakers.avgAllianceScore).toBe(103.5);
    expect(st.rows.find((r) => r.team === '25504')!.tiebreakers.avgAllianceScore).toBe(75);
    expect(st.rows.slice(0, 3).map((r) => r.team).sort()).toEqual(['25501', '25502', '25503']);
  });
});

describe('schedule generator with the REBUILT pack', () => {
  const shape = shapeFromProfile(frc);
  const request = (n: number, matchesPerTeam: number, minGapMatches: number): ScheduleRequest => ({
    level: 'qualification',
    teams: Array.from({ length: n }, (_, i) => String(25500 + i)),
    matchesPerTeam,
    fieldIds: ['1'],
    cycleTimeSec: rebuilt.fieldResetSec + 163,
    startAt: '2026-12-21T09:00:00.000-08:00',
    breaks: [],
    minGapMatches,
    seed: 'frc-shop',
  });

  it('plays 6 teams at 4 matches each as 4 matches of 3 vs 3', () => {
    expect(shape).toEqual({ sideIds: ['red', 'blue'], teamsPerSide: 3 });
    const r = generateSchedule(request(6, 4, 0), shape, { surrogateMatchIndex: rebuilt.schedule.surrogateMatchIndex });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.draft.matches).toHaveLength(4);
    for (const m of r.draft.matches) expect(m.sides.map((s) => s.teams.length)).toEqual([3, 3]);
  });

  it('plays 12 teams at 6 matches each with 3 a side and no team twice in a match', () => {
    const r = generateSchedule(request(12, 6, 1), shape, { surrogateMatchIndex: rebuilt.schedule.surrogateMatchIndex });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.draft.matches).toHaveLength(12);
    for (const m of r.draft.matches) {
      expect(m.sides.map((s) => s.teams.length)).toEqual([3, 3]);
      const all = m.sides.flatMap((s) => s.teams);
      expect(new Set(all).size).toBe(all.length);
    }
  });
});
