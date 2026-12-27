/**
 * Goals that take turns (the FRC HUBs) and the other words of the audience
 * and timer screens that tell people what to do: who is ACTIVE, what comes
 * next, and nothing at all while nobody knows.
 */
import { describe, expect, it } from 'vitest';
import frc from '@openarena/schemas/data/packs/frc-2026-rebuilt.json';
import { AGAIN, boardSides, clockTime, finalsLine, roundOf, withPieces } from '../shared/board-view.js';
import { bracketBoard } from '../shared/bracket-view.js';
import { goalAt } from '../shared/goal-shifts.js';
import type { MatchRecord, PublicState } from '../shared/model.js';
import { delayPart, matchFrame, nextFrame } from '../display/frame.js';
import { goalBar } from '../timer/timer-view.js';
import { T0, iso, record, stateWith } from './fixtures.js';

const pack = { ...frc, pieces: { label: 'FUEL', one: 'FUEL', icon: 'goal' } } as any;
const rule = pack.goalShifts;
const at = (sec: number, side: string, first: string | null = 'red') => goalAt(rule, pack.periods, sec, side, first);
const running = (first?: string) => record(1, 'running', ['99901', '99902', '99903'], ['99904', '99905', '99906'], { startedAt: iso(T0), ...(first ? { goalFirst: { side: first, by: 'count' } } : {}) });
const bar = (sec: number, side: string, first = 'red') => goalBar(pack, running(first), side, T0 + sec * 1000);

describe('whose goal is active', () => {
  it('takes turns in the shifts, and is both in AUTO, the transition, and END GAME', () => {
    const on = (first: string) => [5, 21, 28, 40, 65, 90, 120, 150].map((s) => (['red', 'blue'] as const).map((side) => at(s, side, first)?.on));
    expect(on('red')).toEqual([[true, true], [true, true], [true, true], [true, false], [false, true], [true, false], [false, true], [true, true]]);
    expect(on('blue')).toEqual([[true, true], [true, true], [true, true], [false, true], [true, false], [false, true], [true, false], [true, true]]);
  });

  it('is not known in a shift before anybody said who is first', () => {
    for (const side of ['red', 'blue']) {
      expect(at(40, side, null)).toBeNull();
      expect(at(120, side, null)).toBeNull();
      expect(at(28, side, null)).toMatchObject({ on: true, then: null });
      expect(at(150, side, null)).toMatchObject({ on: true });
    }
    expect(goalAt(null, pack.periods, 40, 'red', 'red')).toBeNull();
    expect(at(163, 'red')).toBeNull();
  });

  it('still counts what is in the air for the grace of the pack, and no longer', () => {
    expect(at(58, 'red')).toMatchObject({ on: false, late: true, sec: 3 });
    expect(at(60.5, 'red')).toMatchObject({ on: false, late: true, sec: 1 });
    expect(at(61, 'red')).toMatchObject({ on: false, late: false, sec: 22 });
    // Blue was never active before its first shift off: nothing of it closes there but the transition.
    expect(at(34, 'blue')).toMatchObject({ on: false, late: true });
  });
});

describe('the goal at a station timer', () => {
  it('says OFF IN through the whole transition, for the alliance whose goal closes first', () => {
    expect(bar(24, 'blue')).toEqual({ on: true, known: true, word: 'ACTIVE', warn: false, next: 'OFF IN', sec: ':09' });
    expect(bar(32.5, 'blue')).toMatchObject({ next: 'OFF IN', sec: ':01' });
    expect(bar(24, 'red')).toEqual({ on: true, known: true, word: 'ACTIVE', warn: false, next: '', sec: '' });
  });

  it('warns in the last three seconds that it closes or opens', () => {
    expect(bar(54.9, 'red')).toMatchObject({ word: 'ACTIVE', warn: false, sec: '' });
    expect(bar(55, 'red')).toEqual({ on: true, known: true, word: 'CLOSING', warn: true, next: '', sec: ':03' });
    expect(bar(55, 'blue')).toEqual({ on: false, known: true, word: 'OPENS', warn: true, next: '', sec: ':03' });
    expect(bar(58, 'red')).toMatchObject({ on: false, word: 'INACTIVE' });
    expect(bar(58, 'blue')).toMatchObject({ on: true, word: 'ACTIVE' });
    // Active before END GAME and in it: nothing closes.
    expect(bar(131, 'blue')).toMatchObject({ on: true, word: 'ACTIVE', warn: false });
  });

  it('says in the shifts that nobody knows yet, and ACTIVE before them', () => {
    expect(goalBar(pack, running(), 'red', T0 + 40_000)).toMatchObject({ on: false, known: false, word: 'HUB NOT KNOWN YET', sec: '' });
    expect(goalBar(pack, running(), 'red', T0 + 5_000)).toMatchObject({ on: true, known: true, word: 'ACTIVE' });
  });

  it('is gone before the start, after the end, and in a season without turns', () => {
    expect(goalBar(pack, { ...running('red'), state: 'scoring' }, 'red', T0 + 40_000)).toBeNull();
    expect(goalBar({ ...pack, goalShifts: undefined }, running('red'), 'red', T0 + 40_000)).toBeNull();
  });
});

describe('the game pieces beside the live score', () => {
  const chips = (first: string | undefined, sec: number | null, live: any = [{ id: 'red', pieces: 58 }, { id: 'blue', pieces: 1 }]) => {
    const r = running(first);
    return withPieces(boardSides(stateWith([r]), r, []), pack, r, live, sec === null ? null : T0 + sec * 1000).map((s) => s.pieces && [s.pieces.count, s.pieces.open, s.pieces.aim]);
  };
  it('mark the active goal, and one that just closed without its arrow', () => {
    expect(chips('red', 40)).toEqual([[58, true, true], [1, false, false]]);
    expect(chips('red', 59)).toEqual([[58, true, false], [1, true, true]]);
  });
  it('mark none while nobody knows, or when the clock may be wrong, and need a count', () => {
    expect(chips(undefined, 40)).toEqual([[58, false, false], [1, false, false]]);
    expect(chips('red', null)).toEqual([[58, false, false], [1, false, false]]);
    expect(chips('red', 40, null)).toEqual([null, null]);
  });
});

describe('words of a playoff and of a delay', () => {
  it('write PLAYED AGAIN after the round, never REPLAY', () => {
    const again: MatchRecord = { ...record(1, 'running', ['99901'], ['99904']), isReplay: true };
    again.match = { ...again.match, level: 'playoff', set: 7, number: 2 };
    const state = stateWith([again], { playoffs: { byMatch: {}, bracket: { formatId: 'double-8', champion: null, series: [{ seriesId: 'M7', column: 'upper', matches: ['demo:qm1'] }] } } as unknown as PublicState['playoffs'] });
    expect(AGAIN).toBe('PLAYED AGAIN');
    expect(roundOf(state, again)).toMatch(/(^|, )PLAYED AGAIN$/);
    expect(roundOf(state, again)).not.toMatch(/REPLAY/);
  });

  it('name the part of the event in a delay by its next match', () => {
    const q = record(1, 'scheduled', ['99901'], ['99904']);
    const p = { ...q, match: { ...q.match, level: 'playoff', set: 1 } };
    expect(delayPart(stateWith([q]), T0, null)).toBe('QUALIFICATION');
    expect(delayPart(stateWith([p]), T0, null)).toBe('PLAYOFFS');
    expect(delayPart(stateWith([p]), T0, null, q)).toBe('QUALIFICATION');
  });

  it('write the finals with the winner first: matches won, or the score of the only one', () => {
    const line = (...rows: Array<[number, number, number]>) => {
      const series = rows.map(([red, blue, winner], i) => ({ seriesId: `F${i + 1}`, short: `F${i + 1}`, column: 'finals', red: 1, blue: 2, winner, status: 'decided', scores: { red, blue }, matchKeys: [] }));
      const alliances = [1, 2].map((alliance) => ({ alliance, lineup: ['99901', '99902', '99903'], members: ['99901', '99902', '99903', '99904'] }));
      return stateWith([], { playoffs: { byMatch: {}, selection: { alliances }, bracket: { formatId: 'none', champion: 2, series } } as unknown as PublicState['playoffs'] });
    };
    expect(finalsLine(line([90, 120, 2], [80, 99, 2], [0, 0, 2]))).toEqual({ word: 'FINALS', score: '3 - 0' });
    expect(finalsLine(line([104, 118, 2]))).toEqual({ word: 'FINAL', score: '118 - 104' });
    // Everybody of the alliance won, also the team that sat out.
    expect(bracketBoard(line([104, 118, 2])).champion).toMatchObject({ alliance: 2, side: 'blue', teams: ['99901', '99902', '99903', '99904'] });
  });

  it('write no finals score before there is a champion', () => {
    expect(finalsLine(stateWith([], { playoffs: { byMatch: {}, bracket: { formatId: 'double-8', champion: null, series: [] } } as unknown as PublicState['playoffs'] }))).toBeNull();
  });

  it('mark an official result with a check, and name the sides of the later rows in words', () => {
    const r = record(1, 'posted', ['99901'], ['99904'], { startedAt: iso(T0) });
    const results = { 'demo:qm1': { matchKey: 'demo:qm1', official: true, source: 'openarena', sides: [{ id: 'red', teams: ['99901'], score: 3 }, { id: 'blue', teams: ['99904'], score: 1 }], result: { winner: 'red', tie: false } } } as unknown as PublicState['results'];
    expect(matchFrame(stateWith([r], { results }), r, { pack, nowMs: T0 } as never).head.tag).toEqual({ word: 'OFFICIAL', icon: 'check' });
    const next = nextFrame(stateWith([record(1, 'scheduled', ['99901'], ['99904']), record(2, 'scheduled', ['99905'], ['99906'])]), T0 - 60_000);
    expect(next.when).toBe(`STARTS ${clockTime(T0)}`);
    expect(next.later[0]?.sides.map((s) => s.word)).toEqual(['RED', 'BLUE']);
  });
});
