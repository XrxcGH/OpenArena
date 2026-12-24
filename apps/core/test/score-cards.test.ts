/** The score cards and ranking point goals a posted result shows: they add up to the score, for every pack. */
import { readFileSync, readdirSync } from 'node:fs';
import { computeSideScores, emptyBreakdown, randomBreakdown } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { describe, expect, it } from 'vitest';
import { cardPoints, pieceCounter, piecesOf, rpGoals, scoreCards } from '../src/score-cards.js';

const DIR = new URL('../../../packages/schemas/data/packs/', import.meta.url);
const packs = readdirSync(DIR).filter((f) => f.endsWith('.json')).map((f) => JSON.parse(readFileSync(new URL(f, DIR), 'utf8')) as SeasonPack);
const pack = (id: string) => packs.find((p) => p.packId === id)!;

describe('score cards', () => {
  it.each(packs.map((p) => [p.packId, p] as const))('hold every point of the score: %s', (_, p) => {
    let a = 11;
    const random = () => (a = (a * 16807) % 2147483647) / 2147483647;
    const sides = [{ id: 'red', teams: ['99901', '99902', '99903'] }, { id: 'blue', teams: ['99904', '99905', '99906'] }];
    const scores = computeSideScores(p, ['red', 'blue'], randomBreakdown(p, sides as never, random));
    for (const s of Object.values(scores)) {
      const points = cardPoints(p, s.contributions);
      expect(points).toHaveLength(scoreCards(p).length);
      expect(points.reduce((n, x) => n + x, 0)).toBe(s.parts.reduce((n, x) => n + x.points, 0));
    }
  });

  it('name the parts a viewer knows, fouls last', () => {
    expect(scoreCards(pack('frc-2026-rebuilt')).map((c) => c.label)).toEqual(['AUTO FUEL', 'TELEOP FUEL', 'CLIMB', 'FOUL PTS']);
    expect(scoreCards(pack('ftc-2026-27-biobuzz')).map((c) => c.label)).toEqual(['HIVE', 'FLOWERS', 'GARDEN', 'LEAVE + PARK', 'FOUL PTS']);
  });

  it('count the game piece of the season for the live score', () => {
    const of = (id: string, values: Record<string, number>) => {
      const p = pack(id);
      const b = emptyBreakdown(p, [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }] as never);
      Object.assign(b.sides.red!.values, values);
      const counter = pieceCounter(p)!;
      return [counter.label, piecesOf(counter, b, 'red'), piecesOf(counter, b, 'blue')];
    };
    expect(of('frc-2026-rebuilt', { autoFuel: 12, teleopFuel: 46, majorFouls: 2 })).toEqual(['FUEL', 58, 0]);
    expect(of('ftc-2026-27-biobuzz', { autoTips: 1, teleopTips: 3, gardenElements: 9 })).toEqual(['TIPS', 4, 0]);
    expect(pieceCounter(pack('frc-2026-alliance-score'))).toBeNull();
  });

  it('take the ranking point goals of the event tier, and leave out one with no number', () => {
    const p = pack('frc-2026-rebuilt');
    expect(rpGoals(p).map((g) => `${g.need} ${g.label}`)).toEqual(['100 FUEL', '360 FUEL', '50 CLIMB']);
    const rule = p.ranking.rankingPointRules.find((r) => r.when === 'threshold')!;
    const custom = { ...p, ranking: { ...p.ranking, rankingPointRules: [{ ...rule, atLeast: { standard: 100, championship: null } }] } } as unknown as SeasonPack;
    expect(rpGoals(custom, 'championship')).toEqual([]);
    expect(rpGoals(custom, 'regional')[0]?.need).toBe(100);
  });
});
