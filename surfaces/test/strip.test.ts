import { describe, expect, it } from 'vitest';
import { chipText, stripView } from '../shared/strip.js';
import { STRIP_WORDS } from '../shared/says.js';
import type { MatchRecord } from '../shared/model.js';
import { T0, iso, record, stateWith } from './fixtures.js';

/** The fictional FTC pack's timing: AUTO 30 s, an 8 s transition the clock skips, TELEOP 120 s. */
const season = {
  pack: {
    periods: [
      { id: 'auto', label: 'AUTO', startSec: 0, endSec: 30, robotPhase: 'auto' },
      { id: 'transition', label: 'Transition', startSec: 30, endSec: 38, robotPhase: null },
      { id: 'teleop', label: 'TELEOP', startSec: 38, endSec: 158, robotPhase: 'teleop' },
    ],
    clockAxis: { direction: 'down', zeroAt: 'matchEnd', playSeconds: 150, skipsPeriods: ['transition'] },
  },
  profile: { sides: [{ id: 'red', label: 'Red' }, { id: 'blue', label: 'Blue' }] },
};
const opts = { field: null, side: null, totals: true };
const running = (extra: Partial<MatchRecord> = {}) => record(1, 'running', ['99901', '99902'], ['99903', '99904'], { startedAt: iso(T0), ...extra });

describe('stripView', () => {
  it('reads Setting up with the full clock for a loaded match', () => {
    const v = stripView(stateWith([record(1, 'loaded', ['99901'], ['99903'])]), season, {}, T0, opts);
    expect(v).toMatchObject({ hidden: false, clock: '2:30', period: STRIP_WORDS.pre, kind: 'none', sides: [] });
  });

  it('reads the period and its clock while running, and the transition with its own countdown', () => {
    const state = stateWith([running()]);
    expect(stripView(state, season, {}, T0 + 10_000, opts)).toMatchObject({ clock: '2:20', period: 'AUTO' });
    expect(stripView(state, season, {}, T0 + 33_000, opts)).toMatchObject({ clock: '2:00', period: 'Transition 0:05' });
    expect(stripView(state, season, {}, T0 + 60_000, opts)).toMatchObject({ period: 'TELEOP' });
  });

  it('reads Scoring after the end, Stopped for an aborted match', () => {
    expect(stripView(stateWith([record(1, 'scoring', ['99901'], ['99903'], { startedAt: iso(T0) })]), season, {}, T0 + 200_000, opts).period).toBe(STRIP_WORDS.scoring);
    expect(stripView(stateWith([record(1, 'aborted', ['99901'], ['99903'], { startedAt: iso(T0) })]), season, {}, T0 + 5_000, opts).period).toBe(STRIP_WORDS.stopped);
  });

  it('reads Committed after the commit, never the totals label twice', () => {
    const v = stripView(stateWith([record(1, 'committed', ['99901'], ['99903'], { startedAt: iso(T0) })]), season, {}, T0 + 300_000, opts);
    expect(v.period).toBe('Committed');
    expect(STRIP_WORDS.committed).not.toBe(STRIP_WORDS.final);
  });

  it('shows the live totals with this tablet side marked, and none when totals are off', () => {
    const state = stateWith([running()]);
    const live = { 'demo:qm1': [{ id: 'red', score: 12 }, { id: 'blue', score: 3 }] };
    const v = stripView(state, season, live, T0 + 10_000, { ...opts, side: 'red' });
    expect(v.kind).toBe('live');
    expect(v.sides).toEqual([
      { id: 'red', label: 'Red', score: 12, own: true },
      { id: 'blue', label: 'Blue', score: 3, own: false },
    ]);
    expect(stripView(state, season, live, T0 + 10_000, { ...opts, totals: false }).sides).toEqual([]);
  });

  it('labels a playoff chip with the plain side word', () => {
    const playoff = running();
    playoff.match = { ...playoff.match, matchKey: 'demo:sf1-1', level: 'playoff', set: 1 };
    const state = stateWith([playoff]);
    const v = stripView(state, season, { 'demo:sf1-1': [{ id: 'red', score: 12 }, { id: 'blue', score: 0 }] }, T0 + 10_000, opts);
    expect(chipText(v.sides[0]!)).toBe('Red 12');
  });

  it('hides with no match on the field, or a posted match', () => {
    expect(stripView(stateWith([]), season, {}, T0, opts).hidden).toBe(true);
    const posted = stateWith([record(1, 'posted', ['99901'], ['99903'])]);
    posted.matches.onField = { '1': 'demo:qm1' };
    expect(stripView(posted, season, {}, T0, opts).hidden).toBe(true);
  });

  it('picks the match on the field it is asked for', () => {
    const one = record(1, 'loaded', ['99901'], ['99903']);
    const two = record(2, 'running', ['99905'], ['99907'], { startedAt: iso(T0) });
    two.match = { ...two.match, fieldId: '2' };
    const state = stateWith([one, two]);
    expect(stripView(state, season, {}, T0 + 10_000, { ...opts, field: '1' }).period).toBe(STRIP_WORDS.pre);
    expect(stripView(state, season, {}, T0 + 10_000, { ...opts, field: '2' }).period).toBe('AUTO');
  });
});
