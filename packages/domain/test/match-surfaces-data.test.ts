/**
 * Data the match surfaces need from the domain: each side's points by part
 * (period, then penalty), and which scorer stations sent final.
 */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { SeasonPack } from '@openarena/schemas';
import { HEAD_REFEREE_STATION, PENALTY_PART, computeSideScores, emptyBreakdown, mergeEntries, packParts, type StationEntry } from '../src/index.js';

const loadPack = (file: string) => JSON.parse(readFileSync(new URL(`../../schemas/data/packs/${file}`, import.meta.url), 'utf8')) as SeasonPack;
const demo = loadPack('demo-fictional-ftc.json');
const allianceScore = loadPack('frc-2026-alliance-score.json');
const rebuilt = loadPack('frc-2026-rebuilt.json');
const SIDES = [
  { id: 'red', teams: ['99901', '99902'] },
  { id: 'blue', teams: ['99903', '99904'] },
];

describe('points by part', () => {
  it('lists the periods a pack scores in, in the pack order, then penalty', () => {
    expect(packParts(demo)).toEqual(['auto', 'teleop', PENALTY_PART]);
    expect(packParts(rebuilt)).toEqual(['auto', 'teleop', 'endGame', PENALTY_PART]);
    // A pack that scores one total has one part that belongs to no period.
    expect(packParts(allianceScore)).toEqual(['any']);
  });

  it("groups each side's points by period, and credits the opponent's fouls as penalty", () => {
    const b = emptyBreakdown(demo, SIDES);
    b.sides.red!.robots[0]!.values.autoLeave = true; // 3, auto
    b.sides.red!.values.autoGears = 2; // 8, auto
    b.sides.red!.values.teleopGears = 5; // 10, teleop
    b.sides.blue!.robots[1]!.values.park = true; // 5, teleop
    b.sides.blue!.values.minorFouls = 2; // 10 to red
    b.sides.red!.values.majorFouls = 1; // 15 to blue
    const s = computeSideScores(demo, ['red', 'blue'], b);
    expect(s.red!.parts).toEqual([
      { period: 'auto', points: 11 },
      { period: 'teleop', points: 10 },
      { period: 'penalty', points: 10 },
    ]);
    expect(s.blue!.parts).toEqual([
      { period: 'auto', points: 0 },
      { period: 'teleop', points: 5 },
      { period: 'penalty', points: 15 },
    ]);
  });

  it('adds up to the total when the total counts every point', () => {
    const b = emptyBreakdown(demo, SIDES);
    b.sides.red!.values.autoGears = 3;
    b.sides.red!.robots[0]!.values.park = true;
    b.sides.blue!.values.majorFouls = 2;
    b.field.planterOwner = ['red'];
    b.field.planterGears = [4];
    const s = computeSideScores(demo, ['red', 'blue'], b);
    for (const side of ['red', 'blue']) expect(s[side]!.parts.reduce((sum, p) => sum + p.points, 0), side).toBe(s[side]!.score);
  });
});

describe('stations that sent final', () => {
  const stations = [
    { stationId: 'red', side: 'red', fields: [] },
    { stationId: 'blue', side: 'blue', fields: [] },
    { stationId: 'field', side: 'field', fields: [] },
  ];
  const entry = (stationId: string, flat: Record<string, number | string | boolean>, final?: true): StationEntry => ({
    matchKey: 'q-1',
    stationId,
    side: stationId,
    rev: 1,
    seq: 1,
    values: {},
    flat,
    enteredAt: '2026-12-21T10:00:00.000Z',
    ...(final ? { final } : {}),
  });

  it('counts a station only when its newest entry was sent as final, and never the head referee panel', () => {
    const merged = mergeEntries(demo, SIDES, stations, {
      red: entry('red', { 's.red.autoGears': 2 }, true),
      blue: entry('blue', { 's.blue.autoGears': 1 }),
      [HEAD_REFEREE_STATION]: entry(HEAD_REFEREE_STATION, {}, true),
    });
    expect(merged.sentFinal).toEqual(['red']);
    expect(merged.counts).toEqual({ sentFinal: 1, stations: 3 });
  });

  it('counts a final entry with no values: zero is an answer', () => {
    const merged = mergeEntries(demo, SIDES, stations, { red: entry('red', {}, true), blue: entry('blue', {}, true), field: entry('field', {}, true) });
    expect(merged.counts).toEqual({ sentFinal: 3, stations: 3 });
    expect(merged.missing).toEqual([]);
  });
});
