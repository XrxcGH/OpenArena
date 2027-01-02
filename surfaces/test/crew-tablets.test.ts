/** The rules inside the crew tablets that would hurt a match when they break: no call is lost, and no word on a button is wrong. */
import { describe, expect, it } from 'vitest';
import { answerOf, startCalls, withCalls } from '../ref/calls.js';
import { cardEffect, headPage, peopleOf } from '../ref/head-tablet.js';
import { layoutOf } from '../score/hand.js';
import { goalAt } from '../shared/goal-shifts.js';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) } as unknown as Storage;
};

describe('the calls of a referee tablet', () => {
  it('keeps calls over a lost link and a reload, and sends them once, in order', async () => {
    const store = memory();
    let up = false;
    const got: string[] = [];
    const post = async (_: string, body: any) => {
      if (!up) return { ok: false, status: 0 };
      got.push(body.foulId);
      return { ok: true, status: 200 };
    };
    const first = startCalls({ post: post as any, changed: () => undefined, store });
    first.add('/api/foul/add', { foulId: 'a', matchKey: 'q1' }, 'A');
    first.add('/api/foul/add', { foulId: 'b', matchKey: 'q1' }, 'B');
    expect(await first.flush()).toBe(false);
    const again = startCalls({ post: post as any, changed: () => undefined, store });
    expect(again.calls).toHaveLength(2);
    up = true;
    expect(await again.flush()).toBe(true);
    await again.flush();
    expect(got).toEqual(['a', 'b']);
  });

  it('shows a refused call with the reason and sends the next one', async () => {
    const calls = startCalls({ post: (async (_: string, b: any) => (b.foulId === 'a' ? { ok: false, status: 409, code: 'earlierRun', says: 'Old run.' } : { ok: true, status: 200 })) as any, changed: () => undefined, store: null });
    calls.add('/api/foul/add', { foulId: 'a' }, 'A');
    calls.add('/api/foul/add', { foulId: 'b' }, 'B');
    expect(await calls.flush()).toBe(true);
    expect(calls.refused.map((r) => r.says)).toEqual(['Old run.']);
    expect(calls.calls.map((c) => c.body.foulId)).toEqual(['b']);
  });

  it('says while the disk of the desk refuses a call, and sends it after', async () => {
    let full = true;
    let drawn = 0;
    const calls = startCalls({ post: (async () => (full ? { ok: false, status: 500, code: 'diskRefused' } : { ok: true, status: 200 })) as any, changed: () => (drawn += 1), store: null });
    calls.add('/api/foul/add', { foulId: 'a' }, 'A');
    expect(await calls.flush()).toBe(false);
    expect([calls.disk, calls.calls.length, drawn]).toEqual([true, 1, 2]);
    full = false;
    expect(await calls.flush()).toBe(true);
    expect(calls.disk).toBe(false);
  });

  it('waits when the core is down or the sign-in ended, and never drops the call then', () => {
    for (const status of [0, 401, 500, 503]) expect(answerOf({ ok: false, status })).toBe('wait');
    expect(answerOf({ ok: false, status: 422, code: 'badInput' })).toBe('refused');
  });

  it('draws a call before the core has it, and one time only after', () => {
    const add = { path: '/api/foul/add', body: { foulId: 'a', matchKey: 'q1', side: 'red', kind: 'minor', team: null }, says: '', at: 1 };
    expect(withCalls([], [add], 'q1')).toMatchObject([{ foulId: 'a', wait: true }]);
    expect(withCalls([], [add], 'q2')).toEqual([]);
    expect(withCalls([{ foulId: 'a', version: 1 } as any], [add], 'q1')).toHaveLength(1);
  });
});

describe('the scorer tablet', () => {
  const p = (id: string, startSec: number, endSec: number, robotPhase = 'teleop') => ({ id, startSec, endSec, robotPhase });
  const periods = [p('auto', 0, 20, 'auto'), p('pause', 20, 23, 'disabled'), p('teleop', 23, 33), p('shift1', 33, 58), p('shift2', 58, 83), p('shift3', 83, 108), p('shift4', 108, 133), p('endGame', 133, 163)];
  const rule = { goal: 'HUB', periods: ['shift1', 'shift2', 'shift3', 'shift4'], graceSec: 3 };
  const hubAt = (_: unknown, elapsed: number, side: string, first: string | null) => goalAt(rule, periods, elapsed, side, first);
  it('says which HUB is on, and never guesses in a shift', () => {
    // Both are on in AUTO.
    expect(hubAt(periods, 10, 'red', 'red')).toMatchObject({ on: true });
    expect(hubAt(periods, 40, 'red', null)).toBeNull();
    expect(hubAt(periods, 40, 'red', 'red')).toMatchObject({ on: true, sec: 18 });
    expect(hubAt(periods, 40, 'blue', 'red')).toMatchObject({ on: false, late: false, sec: 18 });
    // What is in the air when the HUB goes off still counts.
    expect(hubAt(periods, 59, 'red', 'red')).toMatchObject({ on: false, late: true, sec: 2 });
    expect(hubAt(periods, 140, 'blue', 'red')).toMatchObject({ on: true });
  });
  it('has no drawing for values it does not know, so the plain page opens', () => {
    expect(layoutOf({ 's.red.autoFuel': {}, 's.red.teleopFuel': {} }).kind).not.toBeNull();
    expect(layoutOf({ 's.red.somethingNew': {} }).kind).toBeNull();
  });
});

describe('the head referee tablet', () => {
  const side = { id: 'red', alliance: null, teams: ['25501', '25502', '25503'], yellow: ['25502'], allianceYellow: false, warned: [] };
  const m = (more: object) => ({ level: 'qualification', short: 'Q4', sides: [side], ...more });
  it('names what a card does', () => {
    expect(cardEffect(m({}), 'red', '25501', 'yellow', [])).toMatchObject({ red: false, button: 'GIVE 25501 A YELLOW CARD' });
    expect(cardEffect(m({}), 'red', '25502', 'yellow', [])).toMatchObject({ red: true, second: true, button: 'GIVE 25502 A RED CARD' });
    expect(cardEffect(m({ level: 'playoff', sides: [{ ...side, alliance: 3, allianceYellow: true }] }), 'red', '25501', 'yellow', [])).toMatchObject({ red: true, button: 'GIVE ALLIANCE 3 A RED CARD' });
    // Changing a yellow card is not a second one.
    expect(cardEffect(m({}), 'red', '25501', 'yellow', [{ cardId: 'c', side: 'red', team: '25501', given: 'yellow' }], 'c').red).toBe(false);
  });
  it('goes back to the review when the score changed after SUBMIT, and stays on a stopped match', () => {
    const crew = (state: string, submit = 'open', more = {}) => ({ match: { state, level: 'qualification', ...more }, submit: { state: submit } });
    expect(headPage(crew('scoring', 'submitted'))).toBe('sent');
    expect(headPage(crew('scoring', 'changed'))).toBe('review');
    expect(headPage(crew('aborted', 'open', { stopped: { decided: null } }))).toBe('match');
    expect(headPage(null)).toBe('idle');
  });
  it('puts a tablet without a link first', () => {
    const person = (label: string, vote: string, link = 'here') => ({ placeId: label, label, vote, link, fouls: 0, canGoWithout: false, heardUntil: null, waitingSec: 0 });
    const list = peopleOf({ foulRecord: 'each', now: [], people: [person('A', 'ready'), person('B', 'waiting'), person('C', 'waiting', 'lost')] }, { view: { sentFinal: [] } });
    expect(list.map((x) => [x.label, x.state])).toEqual([['C', 'nl'], ['B', 'wt'], ['A', 'up']]);
  });
});
