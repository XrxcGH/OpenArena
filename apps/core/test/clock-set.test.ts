/** The desk computer's clock is set while a match runs: how far, by the start of the match. */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AnyEnvelope } from '@openarena/event-log';
import { initialState } from '@openarena/domain';
import { ClockSet } from '../src/clock-set.js';
import { CODE, Event, PIN, ok, useRoot } from './crew-event.js';

useRoot();

const at = '2027-02-06T09:00:00.000-08:00';
const later = '2027-02-06T09:30:00.000-08:00';
const ev = (type: string, matchKey: string, when = at) => ({ type, at: when, data: { matchKey } }) as unknown as AnyEnvelope;

function clocks() {
  const t = { steady: 1000, set: 0 };
  return { t, clock: new ClockSet(() => Date.parse(at) + t.steady + t.set, () => t.steady) };
}

describe('a clock that is set', () => {
  it('counts only for the matches that ran then, forward and backward', () => {
    const { t, clock } = clocks();
    clock.onEvent(ev('match.started', 'Q1'));
    t.steady += 20_000;
    expect(clock.moved()).toEqual({});
    t.set = -90_000;
    expect(clock.moved()).toEqual({ [at]: -90_000 });
    clock.onEvent(ev('match.started', 'Q2', later));
    t.set = 30_000;
    expect(clock.moved()).toEqual({ [at]: 30_000, [later]: 120_000 });
    clock.onEvent(ev('match.ended', 'Q1'));
    expect(clock.moved()).toEqual({ [later]: 120_000 });
  });

  it('leaves out what a clock that is kept right does, and keeps a stopped match as it stopped', () => {
    const { t, clock } = clocks();
    clock.onEvent(ev('match.started', 'Q1'));
    t.set = 200;
    expect(clock.moved()).toEqual({});
    t.set = 5000;
    clock.onEvent(ev('match.aborted', 'Q1'));
    t.set = 9000;
    expect(clock.moved()).toEqual({ [at]: 5000 });
    clock.onEvent(ev('match.loaded', 'Q1'));
    expect(clock.moved()).toEqual({});
  });

  it('goes on after a restart of the core from there', () => {
    const { t, clock } = clocks();
    const state = initialState();
    clock.resume({ ...state, matches: { ...state.matches, byKey: { Q1: { state: 'running', startedAt: at } } } } as never);
    t.set = 4000;
    expect(clock.moved()).toEqual({ [at]: 4000 });
  });
});

describe('the core itself', () => {
  const e = new Event('clock-set');
  let passed = 0;
  e.steady = () => Date.now() + passed;
  const pass = (ms: number) => {
    passed += ms;
    e.skew += ms;
  };
  let order: string[];
  beforeAll(async () => {
    await e.setUp('frc', 'frc-2026-rebuilt', 8, 6);
    await e.crew();
    order = [...e.state.matches.order];
    ok(await e.on('admin').post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    for (const seat of ['ref1', 'ref2', 'ref3', 'ref4', 'redScorer', 'blueScorer']) await e.join(seat);
    await e.signIn('head', 'official');
    ok(await e.on('head').post('/api/head-referee/claim', { fieldId: '1', pin: PIN }));
  }, 60_000);
  afterAll(() => e.core.close());

  it.each([600_000, -600_000])('counts a running match on: whose goal is first, and the clock of a stop (%i ms)', async (by) => {
    const key = order[by > 0 ? 0 : 1]!;
    await e.run(key);
    e.skew += by;
    pass(22_000);
    await e.here();
    ok(await e.score('redScorer', key, 'redScorer', { 's.red.autoFuel': 9 }, false));
    ok(await e.score('blueScorer', key, 'blueScorer', { 's.blue.autoFuel': 4 }, false));
    expect(e.state.matches.byKey[key]!.goalFirst).toEqual({ side: 'blue', by: 'count' });
    ok(await e.on('desk').post('/api/match/abort', { matchKey: key }));
    expect((await e.console(key)).match.stopped.clock).toBe('2:20');
    ok(await e.on('head').post('/api/match/replay', { matchKey: key, cause: 'notSafe' }));
  }, 60_000);

  it('does not hold the review back until the old time comes again', async () => {
    const key = order[2]!;
    await e.run(key);
    ok(await e.on('desk').post('/api/match/end', { matchKey: key }));
    e.skew -= 600_000;
    pass(4000);
    await e.here();
    expect((await e.review()).submit.blockers.map((b: { code: string }) => b.code)).not.toContain('notOver');
  }, 60_000);
});
