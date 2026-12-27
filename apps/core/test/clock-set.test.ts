/** The desk computer's clock is set while a match runs: how far, by the start of the match. */

import { describe, expect, it } from 'vitest';
import type { AnyEnvelope } from '@openarena/event-log';
import { initialState } from '@openarena/domain';
import { ClockSet } from '../src/clock-set.js';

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