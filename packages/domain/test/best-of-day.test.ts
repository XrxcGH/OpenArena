/** Best of the day, from a made-up set of posted results. */
import { describe, expect, it } from 'vitest';
import type { SeasonPack } from '@openarena/schemas';
import { bestOfDay, initialState, type OpenArenaState } from '../src/index.js';

const DAY = { from: Date.parse('2027-03-13T08:00:00Z'), to: Date.parse('2027-03-14T08:00:00Z') };
const T = DAY.from + 9 * 3600_000;
const pack = { ranking: { method: 'averageRp', tiebreakers: [], excludeSurrogate: true, dqCountsZero: true }, scoringSchema: { aggregates: [] } } as unknown as SeasonPack;

/** One posted match a row: red teams, blue teams, red score, blue score, and more. */
function world(rows: Array<[string, string, number, number, { at?: number; level?: string; state?: string; cards?: object[]; dq?: string[]; open?: boolean }?]>): OpenArenaState {
  const s = initialState();
  rows.forEach(([red, blue, a, b, more = {}], i) => {
    const matchKey = `m${i + 1}`;
    const side = (id: string, teams: string, score: number, won: boolean) => ({ id, teams: teams.split(' '), score, disqualified: more.dq ?? [], surrogates: [], rankingPoints: { win: won ? 3 : 0 }, aggregates: {} });
    s.matches.byKey[matchKey] = { state: more.state ?? 'posted', postedAt: new Date(more.at ?? T + i * 60_000).toISOString(), postedSeq: i + 1, isReplay: false, period: null, startedAt: null, match: { matchKey, level: more.level ?? 'qualification', number: i + 1, fieldId: '1', scheduledStart: '', sides: [{ id: 'red', teams: red.split(' ') }, { id: 'blue', teams: blue.split(' ') }] } } as never;
    s.matches.order.push(matchKey);
    s.scoring.results[matchKey] = { matchKey, eventId: matchKey, official: true, source: 'openarena', sides: [side('red', red, a, a > b), side('blue', blue, b, b > a)], result: { winner: a > b ? 'red' : 'blue', tie: a === b }, breakdown: {}, committedAt: '', ...(more.cards ? { cards: more.cards } : {}) } as never;
    if (more.open) s.scoring.disputes.push({ matchKey, team: '99901', state: 'disputed', at: '' });
  });
  return s;
}
const six = (more: Parameters<typeof world>[0] = []) => world([['99901', '99902', 10, 20], ['99903', '99904', 30, 40], ['99901', '99903', 50, 45], ['99902', '99904', 12, 44], ['99901', '99904', 61, 60], ['99901', '99902', 33, 22], ...more]);

describe('best of the day', () => {
  it('needs six posted matches of this day', () => {
    const s = six();
    expect(bestOfDay(s, pack, DAY)!.high).toEqual({ score: 61, playoff: false, sides: [{ matchKey: 'm5', side: 'red', teams: ['99901'] }], more: 0 });
    s.matches.byKey.m6!.state = 'committed';
    expect(bestOfDay(s, pack, DAY)).toBeNull();
    expect(bestOfDay(six(), pack, { from: DAY.to, to: DAY.to + 86_400_000 })).toBeNull();
  });

  it('leaves out a match with a card, a disqualification or an open question, and practice', () => {
    const s = six([['99901', '99902', 90, 1, { cards: [{ team: '99902' }] }], ['99901', '99902', 91, 1, { dq: ['99902'] }], ['99901', '99902', 92, 1, { open: true }], ['99901', '99902', 93, 1, { level: 'practice' }]]);
    expect(bestOfDay(s, pack, DAY)!.high.score).toBe(61);
  });

  it('names every match of a tie, up to three, and says when a playoff match is one of them', () => {
    const tie = six([['99902', '99903', 61, 0], ['99903', '99904', 61, 0], ['99902', '99904', 0, 61, { level: 'playoff' }]]);
    const { high } = bestOfDay(tie, pack, DAY)!;
    expect(high.sides.map((x) => x.matchKey)).toEqual(['m5', 'm7', 'm8']);
    expect(high).toMatchObject({ more: 1, playoff: true });
  });

  it('finds the biggest climb since every team had played, and on a later day since the morning', () => {
    // After m2: 99902 and 99904 have won. 99901 then wins three.
    expect(bestOfDay(six(), pack, DAY)!.climb).toMatchObject({ team: '99901', to: 1 });
    const day1 = { at: T - 86_400_000 };
    const old: Parameters<typeof world>[0] = [['99901', '99902', 2, 1, day1], ['99903', '99904', 2, 1, day1], ['99901', '99904', 2, 1, day1], ['99903', '99902', 200, 1, day1], ['99904', '99902', 2, 1, day1]];
    const win: Parameters<typeof world>[0] = Array.from({ length: 6 }, () => ['99902', '99901', 9, 8]);
    expect(bestOfDay(world([...old, ...win]), pack, DAY)).toMatchObject({ high: { score: 9, more: 3 }, climb: { team: '99902', from: 4, to: 2 } });
  });
});
