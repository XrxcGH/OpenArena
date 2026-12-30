import { describe, expect, it } from 'vitest';
import { FUN_LOADED_MS, FUN_SCORE_MS, FUN_STOPPED_MS, afterHold, funEndsAt, funLatest, type MatchRecord } from '../src/index.js';

const T = Date.parse('2027-02-06T12:00:00.000Z');
const iso = (min: number) => new Date(T + min * 60_000).toISOString();
const fun = (r: Partial<MatchRecord>) => ({ match: { fun: { format: 'mentor', title: 'Mentor match', sideNames: {} } }, since: iso(0), ...r }) as unknown as MatchRecord;

describe('the clocks of a fun match', () => {
  it('stand still during a hold, however it lies', () => {
    const held = (began: number, ended: number, r: Partial<MatchRecord> = {}) => (afterHold({ a: fun(r) }, iso(began), iso(ended)).a!.heldMs ?? 0) / 60_000;
    expect(held(2, 5)).toBe(3);
    expect(held(2, 5, { heldMs: 60_000 })).toBe(4);
    // On since before the match was loaded, or over before it.
    expect(held(-5, 4)).toBe(4);
    expect(held(-20, -10)).toBe(0);
    expect(held(2, 5, { endedAt: iso(4) })).toBe(1);
    const other = { a: { ...fun({}), match: {} } as MatchRecord };
    expect(afterHold(other, iso(2), iso(5))).toBe(other);
    // One that is on now.
    expect(funEndsAt(fun({ state: 'loaded', heldMs: 60_000 }), { resultMs: 0, now: T + 9 * 60_000, heldAt: iso(3) })).toBe(T + FUN_LOADED_MS + 7 * 60_000);
  });

  it('end every state but a running one', () => {
    const at = (r: Partial<MatchRecord>) => funEndsAt(fun(r), { resultMs: 30_000, now: T });
    expect(at({ state: 'running' })).toBeNull();
    expect(at({ state: 'scheduled' })).toBe(0);
    expect(at({ state: 'loaded' })).toBe(T + FUN_LOADED_MS);
    expect(at({ state: 'loaded', heldMs: 240_000 })).toBe(T + FUN_LOADED_MS + 240_000);
    expect(at({ state: 'scoring' })).toBe(T + FUN_SCORE_MS);
    expect(at({ state: 'aborted' })).toBe(T + FUN_STOPPED_MS);
    expect(at({ state: 'committed' })).toBe(T + 30_000);
    // The thank you counts from the press.
    expect(at({ state: 'scoring', endedAt: iso(2) })).toBe(T + 150_000);
  });
});

describe('the latest load and start', () => {
  it('leave time for the set-up, the match and the clearing, and two minutes more before the selection', () => {
    const next = { name: 'Q14', at: T };
    // FRC: 2:43 and 0:30 for the result. LOAD needs 13:13, START 9:13.
    const play = (163 + 30) * 1000;
    expect(funLatest(next, play)).toEqual({ load: T - (13 * 60 + 13) * 1000, start: T - (9 * 60 + 13) * 1000 });
    expect(funLatest(next, play, true)).toEqual({ load: T - (15 * 60 + 13) * 1000, start: T - (11 * 60 + 13) * 1000 });
  });
});
