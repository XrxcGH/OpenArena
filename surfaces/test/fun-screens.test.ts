/** What the audience sees of a fun match with robots, and what no list of matches has. */
import { describe, expect, it } from 'vitest';
import { matchFrame } from '../display/frame.js';
import { codeOf } from '../shared/board-view.js';
import { upcomingMatches, type MatchRecord } from '../shared/model.js';
import { nextRows } from '../shared/next-rows.js';
import { screenOrder } from '../shared/screen-order.js';
import { T0, iso, record, stateWith } from './fixtures.js';

const MIN = 60_000;
const RED = ['99901', '99902'];
const BLUE = ['99903', '99904'];
const fun = (state: string, extra: Partial<MatchRecord> = {}) => {
  const r = record(9, state, RED, BLUE, { since: iso(T0), ...extra });
  return { ...r, match: { ...r.match, matchKey: 'fun', level: 'practice', fun: { format: 'mentor', title: 'Mentor match', sideNames: { red: 'MENTORS RED', blue: 'MENTORS BLUE' } } } } as MatchRecord;
};
const q1 = record(1, 'scheduled', RED, BLUE);
const result = (red: number, blue: number, named = true) => ({ results: { fun: { matchKey: 'fun', official: false, source: 'openarena', committedAt: iso(T0), sides: [{ id: 'red', teams: RED, score: red }, { id: 'blue', teams: BLUE, score: blue }], ...(named ? { result: { winner: red === blue ? null : red > blue ? 'red' : 'blue', tie: red === blue } } : {}) } } }) as never;
const frame = (r: MatchRecord, patch = {}) => matchFrame(stateWith([q1, r], patch), r, { nowMs: T0 + 5000 }) as any;

describe('a fun match on the audience screen', () => {
  it('has a title card with the names of the sides, and never a number or a start time', () => {
    const f = frame(fun('loaded'));
    expect(f).toMatchObject({ kind: 'fun', thanks: false, head: { title: 'MENTOR MATCH', tag: null, fun: true } });
    expect(f.sides.map((s: any) => s.word)).toEqual(['MENTORS RED', 'MENTORS BLUE']);
    expect(codeOf(fun('loaded').match)).toBe('FUN');
  });

  it('carries the band and no tag while it runs and when it was stopped', () => {
    for (const state of ['running', 'aborted']) expect(frame(fun(state, { startedAt: iso(T0) })), state).toMatchObject({ kind: 'board', head: { tag: null, fun: true } });
    expect(frame({ ...fun('running', { startedAt: iso(T0) }), match: { ...fun('running').match, fun: undefined } } as never).head).toMatchObject({ tag: { word: 'PRACTICE' } });
  });

  it('shows no score until somebody counts', () => {
    const f = frame(fun('running', { startedAt: iso(T0) }));
    expect(f.sides.map((s: any) => s.score)).toEqual([null, null]);
    expect(f.sides.every((s: any) => !s.pieces)).toBe(true);
  });

  it('says who won in one sentence, a tie stays a tie, and a side nobody counted makes it a thank you', () => {
    expect(frame(fun('committed'), result(64, 87))).toMatchObject({ kind: 'result', sentence: 'MENTORS BLUE WIN THE FUN MATCH', view: { cards: [], rp: null } });
    expect(frame(fun('committed'), result(64, 64))).toMatchObject({ kind: 'result', sentence: '', view: { band: { word: 'TIE' } } });
    expect(frame(fun('committed'), result(2, 0, false))).toMatchObject({ kind: 'fun', thanks: true });
    expect(frame(fun('scoring', { endedAt: iso(T0) }))).toMatchObject({ kind: 'fun', thanks: true });
  });

  it('is in no list of the matches to come', () => {
    const state = stateWith([fun('loaded'), q1]);
    expect(upcomingMatches(state).map((r) => r.match.matchKey)).toEqual([q1.match.matchKey]);
    expect(nextRows(state, T0).rows.map((r) => r.key)).toEqual([q1.match.matchKey]);
  });

  it('has the screen from its load on, also in a break, but not over a delay', () => {
    const screens = { resultSec: 30, leadSec: 60, results: [], again: [], break: { kind: 'lunch', title: 'Lunch', from: T0 - MIN, to: T0 + 60 * MIN } };
    const kind = (patch: object) => screenOrder(stateWith([q1, fun('loaded')], { screens, ...patch } as never), T0).kind;
    expect(kind({})).toBe('loaded');
    expect(kind({ alerts: { emergency: null, statusCard: { kind: 'lunch', message: null, returnAt: null } } })).toBe('loaded');
    expect(kind({ alerts: { emergency: null, statusCard: { kind: 'technicalDelay', message: null, returnAt: null } } })).not.toBe('loaded');
  });

  it('lets go of the screen after the result time', () => {
    const screens = { resultSec: 30, leadSec: null, results: [], again: [], untilNext: true };
    const kind = (r: MatchRecord, ms: number, patch = {}) => screenOrder(stateWith([q1, r], { screens, ...patch } as never), T0 + ms).kind;
    expect(kind(fun('scoring', { endedAt: iso(T0) }), 29_000)).toBe('match');
    expect(kind(fun('scoring', { endedAt: iso(T0) }), 31_000)).not.toBe('match');
    const saved = fun('committed', { savedAt: iso(T0) });
    const times = { ...result(64, 87) as object, screens: { ...screens, results: [{ matchKey: 'fun', from: T0, until: T0 + 30_000 }] } };
    expect(kind(saved, 5000, times)).toBe('result');
    expect(kind(saved, 31_000, times)).toBe('turns');
  });
});
