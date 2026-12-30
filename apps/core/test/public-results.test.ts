/** The public results are worked out once each, however often the autopilot and the screens ask for them. */

import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildCommit, emptyBreakdown, type MatchResult, type OpenArenaState } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import { publicResults } from '../src/http.js';

const pack = JSON.parse(readFileSync(new URL('../../../packages/schemas/data/packs/frc-2026-rebuilt.json', import.meta.url), 'utf8')) as SeasonPack;
const SIDES = [
  { id: 'red', teams: ['25501', '25502', '25503'] },
  { id: 'blue', teams: ['25504', '25505', '25506'] },
];
const played = (key: string): MatchResult => {
  const breakdown = emptyBreakdown(pack, SIDES);
  const c = buildCommit(pack, SIDES, breakdown, { headToHead: true });
  return { matchKey: key, eventId: key, official: true, source: 'openarena', sides: c.sides.map((s) => ({ ...s, disqualified: [], surrogates: [], rankingPoints: {}, aggregates: {} })), result: c.result, breakdown, committedAt: '' } as unknown as MatchResult;
};

describe('public results', () => {
  const results = Object.fromEntries(Array.from({ length: 80 }, (_, i) => [`qm${i + 1}`, played(`qm${i + 1}`)]));

  it('keeps each one until its result, the pack, or the playoffs change', () => {
    const first = publicResults(results, pack);
    const again = publicResults({ ...results }, pack);
    for (const k of Object.keys(results)) expect(again[k]).toBe(first[k]);
    expect(first.qm1!.sides[0]!.parts!.length).toBeGreaterThan(0);

    const corrected = publicResults({ ...results, qm2: { ...results.qm2!, official: false } }, pack);
    expect(corrected.qm2!.official).toBe(false);
    expect(corrected.qm3).toBe(first.qm3);

    expect(publicResults(results, null).qm1!.sides[0]).not.toHaveProperty('parts');
    expect(publicResults(results, { ...pack }).qm1).not.toBe(first.qm1);
  });

  it('takes the score from a disqualified playoff alliance as soon as the playoffs say so', () => {
    const red = { ...played('sf1'), sides: played('sf1').sides.map((s) => (s.id === 'red' ? { ...s, score: 30, disqualified: ['25501'] } : s)) } as unknown as MatchResult;
    const slice = (loses: boolean) => ({ bracket: { dqLosesForAlliance: loses, matchSeries: { sf1: 'sf' } } }) as unknown as NonNullable<OpenArenaState['playoffs']>;
    expect(publicResults({ sf1: red }, pack, slice(false)).sf1!.sides[0]!.score).toBe(30);
    expect(publicResults({ sf1: red }, pack, slice(true)).sf1!.sides[0]!.score).toBe(0);
  });
});
