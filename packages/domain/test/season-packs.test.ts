/**
 * Conformance tests for the built-in season packs: the one evaluator, fed a
 * pack, must agree with an independent hand-written scorer for that game, and
 * every bracket must behave as its kind says.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { BUILTIN_PACK_FILES, type BracketMatch, type PlayoffFormat, type SeasonPack } from '@openarena/schemas';
import { computeSideScores, emptyBreakdown, checkBreakdown, finalGroup, rankingPointsFor, resultFlag, type MatchBreakdown } from '../src/index.js';

const loadPack = (file: string) =>
  JSON.parse(readFileSync(new URL(`../../schemas/data/packs/${file}`, import.meta.url), 'utf8')) as SeasonPack;
const biobuzz = loadPack('ftc-2026-27-biobuzz.json');
const orchard = loadPack('fictional-demo.json');
const SIDES = [
  { id: 'red', teams: ['99901', '99902'] },
  { id: 'blue', teams: ['99903', '99904'] },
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
const pick = <T>(r: () => number, items: readonly T[]) => items[Math.floor(r() * items.length)]!;

// ---------------------------------------------------------------------------
// FTC 2026-27: an independent scorer written from the manual's scoring table
// ---------------------------------------------------------------------------

type Alliance = 'red' | 'blue';
type Owner = Alliance | 'none';
interface RobotIn {
  autoLeave: boolean;
  autoPark: boolean;
  teleopPark: boolean;
}
interface AllianceIn {
  robots: [RobotIn, RobotIn];
  autoTips: number;
  teleopTips: number;
  cellElements: number;
  gardenElements: number;
  minorFouls: number;
  majorFouls: number;
}
interface MatchIn {
  red: AllianceIn;
  blue: AllianceIn;
  flowers: Array<{ owner: Owner; elements: number; bottomNectar: Owner }>;
}

function oracle(m: MatchIn, a: Alliance) {
  const me = m[a];
  const opp = m[a === 'red' ? 'blue' : 'red'];
  const leaves = me.robots.filter((r) => r.autoLeave).length;
  const autoParks = me.robots.filter((r) => r.autoPark).length;
  const teleopParks = me.robots.filter((r) => r.teleopPark).length;
  const owned = m.flowers.filter((f) => f.owner === a).reduce((s, f) => s + f.elements, 0);
  const bottoms = m.flowers.filter((f) => f.bottomNectar === a).length;
  const autoPoints = 3 * leaves + 5 * autoParks + 20 * me.autoTips;
  const teleopPoints = 20 * me.teleopTips + 2 * me.cellElements + 2 * owned + 5 * bottoms + me.gardenElements + 5 * teleopParks;
  const foulPoints = 5 * opp.minorFouls + 20 * opp.majorFouls;
  return {
    total: autoPoints + teleopPoints + foulPoints,
    totalNoFouls: autoPoints + teleopPoints,
    autoPoints,
    teleopPoints,
    foulPoints,
    tips: me.autoTips + me.teleopTips,
    swarm: 3 * leaves + 5 * autoParks + 5 * teleopParks,
  };
}

function randomMatch(r: () => number): MatchIn {
  const robot = (): RobotIn => ({ autoLeave: r() < 0.7, autoPark: r() < 0.4, teleopPark: r() < 0.5 });
  const alliance = (): AllianceIn => ({
    robots: [robot(), robot()],
    autoTips: int(r, 3),
    teleopTips: int(r, 8),
    cellElements: int(r, 12),
    gardenElements: int(r, 15),
    minorFouls: r() < 0.5 ? 0 : int(r, 4),
    majorFouls: r() < 0.8 ? 0 : int(r, 2),
  });
  const owners: Owner[] = ['red', 'blue', 'none'];
  return {
    red: alliance(),
    blue: alliance(),
    flowers: Array.from({ length: 4 }, () => ({ owner: pick(r, owners), elements: int(r, 10), bottomNectar: pick(r, owners) })),
  };
}

function toBreakdown(m: MatchIn): MatchBreakdown {
  const b = emptyBreakdown(biobuzz, SIDES);
  for (const a of ['red', 'blue'] as const) {
    const side = b.sides[a]!;
    const src = m[a];
    for (const key of ['autoTips', 'teleopTips', 'cellElements', 'gardenElements', 'minorFouls', 'majorFouls'] as const) side.values[key] = src[key];
    side.robots.forEach((robot, i) => {
      robot.values.autoLeave = src.robots[i]!.autoLeave;
      robot.values.autoPark = src.robots[i]!.autoPark;
      robot.values.teleopPark = src.robots[i]!.teleopPark;
    });
  }
  b.field.flowerOwner = m.flowers.map((f) => f.owner);
  b.field.flowerElements = m.flowers.map((f) => f.elements);
  b.field.flowerBottomNectar = m.flowers.map((f) => f.bottomNectar);
  return b;
}

describe('FTC 2026-27 pack: the evaluator agrees with a hand-written scorer', () => {
  it('builds an empty breakdown with four FLOWERS and two robots a side', () => {
    const b = emptyBreakdown(biobuzz, SIDES);
    expect(b.field.flowerOwner).toEqual(['none', 'none', 'none', 'none']);
    expect(b.sides.red!.robots.map((r) => [r.station, r.team])).toEqual([
      ['red1', '99901'],
      ['red2', '99902'],
    ]);
    expect(checkBreakdown(biobuzz, b)).toEqual([]);
    const scores = computeSideScores(biobuzz, ['red', 'blue'], b);
    expect(scores.red!.score).toBe(0);
    expect(resultFlag(scores)).toEqual({ winner: null, tie: true });
  });

  it('matches on 500 seeded random matches, aggregate by aggregate', () => {
    const r = rng(2026);
    for (let n = 0; n < 500; n += 1) {
      const m = randomMatch(r);
      const b = toBreakdown(m);
      expect(checkBreakdown(biobuzz, b)).toEqual([]);
      const scores = computeSideScores(biobuzz, ['red', 'blue'], b);
      for (const a of ['red', 'blue'] as const) {
        const want = oracle(m, a);
        const got = scores[a]!;
        expect(got.score, `match ${n} ${a}`).toBe(want.total);
        expect(got.aggregates).toEqual(want);
      }
    }
  });

  it('works a full match by hand', () => {
    // Red: both robots leave and park in AUTO and park at the end; 1 AUTO tip, 6 TELEOP tips;
    // 3 in the CELL; owns FLOWERS 1 and 2 (5 and 4 elements) with the bottom bonus on FLOWER 1; 6 in its GARDEN.
    // Blue commits 2 MINOR fouls and 1 MAJOR foul.
    const m: MatchIn = {
      red: {
        robots: [
          { autoLeave: true, autoPark: true, teleopPark: true },
          { autoLeave: true, autoPark: true, teleopPark: true },
        ],
        autoTips: 1,
        teleopTips: 6,
        cellElements: 3,
        gardenElements: 6,
        minorFouls: 0,
        majorFouls: 0,
      },
      blue: {
        robots: [
          { autoLeave: true, autoPark: false, teleopPark: false },
          { autoLeave: false, autoPark: false, teleopPark: true },
        ],
        autoTips: 0,
        teleopTips: 2,
        cellElements: 1,
        gardenElements: 2,
        minorFouls: 2,
        majorFouls: 1,
      },
      flowers: [
        { owner: 'red', elements: 5, bottomNectar: 'red' },
        { owner: 'red', elements: 4, bottomNectar: 'blue' },
        { owner: 'blue', elements: 3, bottomNectar: 'blue' },
        { owner: 'none', elements: 2, bottomNectar: 'none' },
      ],
    };
    const scores = computeSideScores(biobuzz, ['red', 'blue'], toBreakdown(m));
    // Red AUTO: 2 x 3 + 2 x 5 + 1 x 20 = 36. TELEOP: 6 x 20 + 3 x 2 + 9 x 2 + 1 x 5 + 6 + 2 x 5 = 165. Fouls: 2 x 5 + 20 = 30.
    expect(scores.red!.aggregates).toMatchObject({ autoPoints: 36, teleopPoints: 165, foulPoints: 30, total: 231, totalNoFouls: 201, tips: 7, swarm: 26 });
    // Blue AUTO: 3. TELEOP: 2 x 20 + 1 x 2 + 3 x 2 + 2 x 5 + 2 + 5 = 65. No fouls credited.
    expect(scores.blue!.aggregates).toMatchObject({ autoPoints: 3, teleopPoints: 65, foulPoints: 0, total: 68, tips: 2, swarm: 8 });

    const rules = biobuzz.ranking.rankingPointRules;
    expect(rankingPointsFor(rules, 'red', scores)).toEqual({ total: 6, byRule: { win: 3, swarm: 1, pollinator1: 1, pollinator2: 1 } });
    expect(rankingPointsFor(rules, 'blue', scores)).toEqual({ total: 0, byRule: {} });
    // FIRST Championship thresholds are not published: only the win counts there.
    expect(rankingPointsFor(rules, 'red', scores, 'firstChampionship')).toEqual({ total: 3, byRule: { win: 3 } });
    expect(rankingPointsFor(rules, 'red', scores, 'regionalChampionship').total).toBe(6);
  });

  it('gives the tie RP to both sides and lets foul points decide a win', () => {
    const b = emptyBreakdown(biobuzz, SIDES);
    let scores = computeSideScores(biobuzz, ['red', 'blue'], b);
    expect(rankingPointsFor(biobuzz.ranking.rankingPointRules, 'blue', scores).byRule).toEqual({ tie: 1 });
    b.sides.red!.values.minorFouls = 1;
    scores = computeSideScores(biobuzz, ['red', 'blue'], b);
    expect(resultFlag(scores)).toEqual({ winner: 'blue', tie: false });
    expect(scores.blue!.aggregates.totalNoFouls).toBe(0);
  });

  it('refuses entries outside the schema', () => {
    const b = emptyBreakdown(biobuzz, SIDES);
    b.sides.red!.values.cellElements = 57;
    b.field.flowerOwner = ['green', 'none', 'none', 'none'];
    b.sides.blue!.robots[0]!.values.autoLeave = 1;
    expect(checkBreakdown(biobuzz, b).map((p) => p.path)).toEqual(['sides.blue.blue1.autoLeave', 'sides.red.cellElements', 'field.flowerOwner[0]']);
  });
});

describe('fictional demo pack: the evaluator agrees with a hand count', () => {
  it('scores beacons by choice, docking per robot, and penalties to the other side', () => {
    const b = emptyBreakdown(orchard, SIDES);
    b.sides.red!.robots[0]!.values.launchClear = true;
    b.sides.red!.values.launchSeeds = 4;
    b.sides.red!.values.seeds = 20;
    b.sides.red!.robots[1]!.values.docked = true;
    b.sides.blue!.values.seeds = 31;
    b.sides.blue!.values.penalties = 2;
    b.field.beaconOwner = ['red', 'blue'];
    const scores = computeSideScores(orchard, ['red', 'blue'], b);
    // Red: 4 + 12 + 20 + 10 + 6 + 12 = 64. Blue: 31 + 10 = 41.
    expect(scores.red!.aggregates).toEqual({ total: 64, totalNoFouls: 52, launchPoints: 16, seedCount: 24, dockPoints: 16 });
    expect(scores.blue!.aggregates).toEqual({ total: 41, totalNoFouls: 41, launchPoints: 0, seedCount: 31, dockPoints: 10 });
    const rules = orchard.ranking.rankingPointRules;
    expect(rankingPointsFor(rules, 'red', scores).byRule).toEqual({ win: 2 });
    expect(rankingPointsFor(rules, 'blue', scores).byRule).toEqual({ harvest: 1 });
  });
});

// ---------------------------------------------------------------------------
// Brackets: every path through every format behaves as its kind says
// ---------------------------------------------------------------------------

interface Path {
  losses: number[];
  wins: number[];
  /** Alliances in the order they were eliminated, with the place their match gave. */
  out: Array<{ alliance: number; place: number | undefined; match: string }>;
  played: string[];
}

const walked = new Map<PlayoffFormat, Path[]>();

/** Every outcome sequence of a bracket, by depth-first search. */
function walk(format: PlayoffFormat): Path[] {
  const cached = walked.get(format);
  if (cached) return cached;
  const n = format.alliances;
  const paths: Path[] = [];
  const finals = finalGroup(format);
  const step = (i: number, winners: Map<string, number>, losers: Map<string, number>, path: Path) => {
    if (i === format.matches.length) {
      paths.push(path);
      return;
    }
    const m: BracketMatch = format.matches[i]!;
    const inFinals = format.kind === 'doubleElimination' && finals.includes(m.id);
    if (m.ifNeeded && !needed(format, path, inFinals ? finals.map((id) => winners.get(id)) : null)) {
      step(i + 1, winners, losers, path);
      return;
    }
    const resolve = (ref: BracketMatch['red']) =>
      'seed' in ref ? ref.seed : 'winnerOf' in ref ? winners.get(ref.winnerOf) : losers.get(ref.loserOf);
    const red = resolve(m.red);
    const blue = resolve(m.blue);
    if (red === undefined || blue === undefined) throw new Error(`${format.id} ${m.id} has an empty slot.`);
    if (red === blue) throw new Error(`${format.id} ${m.id} plays alliance ${red} against itself.`);
    for (const [w, l] of [
      [red!, blue!],
      [blue!, red!],
    ] as const) {
      const next: Path = {
        losses: path.losses.slice(),
        wins: path.wins.slice(),
        out: path.out.slice(),
        played: [...path.played, m.id],
      };
      next.losses[l] = (next.losses[l] ?? 0) + 1;
      next.wins[w] = (next.wins[w] ?? 0) + 1;
      const nextWinners = new Map(winners).set(m.id, w);
      // A double elimination final group is a series: first to most of its entries.
      const eliminated = inFinals
        ? finals.filter((id) => nextWinners.get(id) === w).length === Math.floor(finals.length / 2) + 1
        : format.kind === 'doubleElimination'
          ? next.losses[l] === 2
          : format.kind === 'singleElimination'
            ? true
            : next.wins[w] === 2;
      if (eliminated) next.out.push({ alliance: l, place: m.loserPlace, match: m.id });
      step(i + 1, nextWinners, new Map(losers).set(m.id, l), next);
    }
  };
  step(0, new Map(), new Map(), { losses: Array(n + 1).fill(0), wins: Array(n + 1).fill(0), out: [], played: [] });
  walked.set(format, paths);
  return paths;
}

/** An if-needed match is played only while the series is undecided. `finalWinners`: the winners so far of a double elimination final group. */
function needed(format: PlayoffFormat, path: Path, finalWinners: Array<number | undefined> | null): boolean {
  if (format.kind === 'bestOf') return !path.wins.some((w) => w >= 2);
  if (finalWinners) {
    const majority = Math.floor(finalWinners.length / 2) + 1;
    return !finalWinners.some((a) => a !== undefined && finalWinners.filter((x) => x === a).length >= majority);
  }
  if (format.kind === 'doubleElimination') return path.losses.filter((l, i) => i > 0 && l < 2).length > 1;
  return false;
}

const allFormats = BUILTIN_PACK_FILES.flatMap((file) => loadPack(file).playoffFormats.map((f) => [`${file} ${f.id}`, f] as const));

describe('playoff brackets', () => {
  it.each(allFormats)('%s ends with one champion and every other alliance out', (_name, format) => {
    const paths = walk(format);
    expect(paths.length).toBeGreaterThan(1);
    const problems = new Set<string>();
    for (const path of paths) {
      const alive = Array.from({ length: format.alliances }, (_, i) => i + 1).filter((a) => !path.out.some((o) => o.alliance === a));
      const where = path.played.join(' ');
      if (format.kind === 'bestOf') {
        if (path.out.length !== 1) problems.add(`${where}: a best-of series must end with one loser.`);
        continue;
      }
      if (alive.length !== 1) problems.add(`${where}: ${alive.length} alliances are left.`);
      // The runner-up loses the Finals series; every alliance out before the Finals lost twice.
      if (format.kind === 'doubleElimination' && path.out.slice(0, -1).some((o) => path.losses[o.alliance] !== 2)) {
        problems.add(`${where}: an alliance went out before the Finals without losing twice.`);
      }
    }
    expect([...problems]).toEqual([]);
  });

  it.each(allFormats)('%s gives a place to each alliance its match puts out, matching the order they went out', (_name, format) => {
    if (format.kind === 'bestOf') return;
    const problems = new Set<string>();
    for (const path of walk(format)) {
      // The last alliance out is the runner-up, whose place the final gives (or leaves unstated).
      const beforeFinal = path.out.slice(0, -1);
      beforeFinal.forEach((o, i) => {
        if (o.place === undefined) return problems.add(`${o.match} puts an alliance out before the final with no place.`);
        // Place = 1 + the champion + every alliance that went out later in a different place group.
        const outlasting = path.out.slice(i + 1).filter((x) => x.place !== o.place).length + 1;
        if (o.place !== outlasting + 1) problems.add(`${o.match} gives place ${o.place}, but the order out gives ${outlasting + 1}.`);
      });
    }
    expect([...problems]).toEqual([]);
  });

  it('seeds the FTC first round with the higher seed on red', () => {
    for (const format of biobuzz.playoffFormats) {
      for (const m of format.matches) {
        if ('seed' in m.red && 'seed' in m.blue) expect(m.red.seed).toBeLessThan(m.blue.seed);
      }
    }
  });
});
