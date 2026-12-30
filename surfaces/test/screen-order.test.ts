/** What a main screen shows, highest first, and which of two fields has it. */
import { describe, expect, it } from 'vitest';
import type { MatchRecord, PublicState } from '../shared/model.js';
import { PRACTICE_LEAVES_MS, WAITS_MS, screenOrder } from '../shared/screen-order.js';
import { T0, iso, record, stateWith } from './fixtures.js';

const MIN = 60_000;
const at = (n: number, state: string, fieldId = '1', extra: Partial<MatchRecord> = {}): MatchRecord => {
  const r = record(n, state, ['99901', '99902'], ['99903', '99904'], extra);
  return { ...r, match: { ...r.match, fieldId } };
};
const practice = (r: MatchRecord): MatchRecord => ({ ...r, match: { ...r.match, level: 'practice' } });
const key = (n: number) => `demo:qm${n}`;
const score = (n: number) => ({ matchKey: key(n), official: true, source: 'openarena', sides: [{ id: 'red', teams: [], score: 10 }, { id: 'blue', teams: [], score: 5 }] });
type Times = NonNullable<PublicState['screens']>;
const world = (records: MatchRecord[], screens: Partial<Times> = {}, patch: Partial<PublicState> = {}) =>
  stateWith(records, { results: Object.fromEntries(records.filter((r) => r.state === 'posted' || r.state === 'committed').map((r) => [r.match.matchKey, score(r.match.number)])), screens: { resultSec: 30, leadSec: null, results: [], again: [], ...screens }, ...patch });
const shown = (s: PublicState, now = T0, fieldId: string | null = null) => {
  const o = screenOrder(s, now, { fieldId });
  return [o.kind, o.record?.match.number ?? null, o.strips.map((r) => r.match.number), Boolean(o.card)];
};
const card = (extra = {}) => ({ emergency: null, statusCard: { kind: 'technicalDelay', message: '', returnAt: null, ...extra } });
const up = (n: number, from = T0 - 1000) => ({ matchKey: key(n), from, until: from + 30_000 });
const lunch = { kind: 'lunch', title: 'Lunch', from: T0 - MIN, to: T0 + 40 * MIN };
const selecting = { playoffs: { screen: {} } };

describe('the order of a main screen', () => {
  it('goes down one level at a time', () => {
    const again = { again: [{ matchKey: key(5), until: T0 + 1000 }] };
    const all = (records: MatchRecord[], more: Partial<Times> = {}, patch = {}) => shown(world(records, { ...more, break: lunch }, { alerts: card(), ...patch }));
    const q = [at(2, 'aborted', '2'), at(3, 'underReview', '3'), at(4, 'posted', '4'), at(5, 'replayPending', '5')];
    expect(all([at(1, 'running'), ...q], { results: [up(4)], ...again }, selecting)).toEqual(['match', 1, [4], true]);
    expect(all(q, { results: [up(4)], ...again }, selecting)).toEqual(['match', 2, [4], true]);
    expect(all(q.slice(1), { results: [up(4)], ...again }, selecting)).toEqual(['match', 3, [4], true]);
    expect(all(q.slice(2), { results: [up(4)], ...again }, selecting)).toEqual(['result', 4, [], true]);
    expect(all(q.slice(3), again, selecting)).toEqual(['again', 5, [], true]);
    expect(all(q.slice(3), {}, selecting)).toEqual(['selection', null, [], true]);
    // In a planned break the delay card is a strip under the clock.
    expect(all(q.slice(3))).toEqual(['break', null, [], true]);
    expect(shown(world(q.slice(3), {}, { alerts: card() }))).toEqual(['card', null, [], false]);
    expect(shown(world(q.slice(3)))).toEqual(['turns', null, [], false]);
  });

  it('keeps a result for its time, over a match that is only loaded', () => {
    const s = world([at(1, 'posted'), at(2, 'loaded')], { results: [up(1, T0)] });
    expect(shown(s, T0 + 29_999)).toEqual(['result', 1, [], false]);
    expect(shown(s, T0 + 30_000)).toEqual(['loaded', 2, [], false]);
  });

  it('shows a covered result as a strip, and in full in the next gap', () => {
    const t = { matchKey: key(1), from: null, until: null, strip: T0 + 30_000 };
    const s = world([at(1, 'posted'), at(2, 'running')], { results: [t] });
    expect(shown(s, T0 + 1000)).toEqual(['match', 2, [1], false]);
    expect(shown(s, T0 + 30_000)).toEqual(['match', 2, [], false]);
    const after = world([at(1, 'posted'), at(2, 'scheduled')], { results: [{ ...t, from: T0 + 90_000, until: T0 + 100_000 }] });
    expect(shown(after, T0 + 91_000)).toEqual(['result', 1, [], false]);
  });

  it('lets a longer time in the address count, never a shorter one', () => {
    const s = world([at(1, 'posted')], { results: [up(1, T0)] });
    expect(screenOrder(s, T0 + 20_000, { holdMs: 5000 }).kind).toBe('result');
    expect(screenOrder(s, T0 + 50_000, { holdMs: 60_000 }).kind).toBe('result');
    expect(screenOrder({ ...s, simulation: true }, T0 + 20_000, { holdMs: 5000 }).kind).toBe('turns');
  });

  it('lets go of a practice match after its result time, or after three minutes with no score', () => {
    const saved = world([practice(at(1, 'committed'))], { results: [up(1, T0)] });
    expect(shown(saved, T0 + 1000)[0]).toBe('result');
    expect(shown(saved, T0 + 31_000)[0]).toBe('turns');
    for (const state of ['aborted', 'scoring', 'underReview']) {
      const s = world([practice(at(1, state, '1', { startedAt: iso(T0 - MIN), since: iso(T0) }))]);
      expect(shown(s, T0 + PRACTICE_LEAVES_MS - 1)[0]).toBe('match');
      expect(shown(s, T0 + PRACTICE_LEAVES_MS)[0]).toBe('turns');
    }
    // Any other match stays until somebody decides.
    expect(shown(world([at(1, 'aborted', '1', { since: iso(T0) })]), T0 + 60 * MIN)[0]).toBe('match');
  });

  it('never shows PLAYED AGAIN over a running match, nor after its time', () => {
    const again = { again: [{ matchKey: key(2), until: T0 + 30_000 }] };
    expect(shown(world([at(1, 'running'), at(2, 'replayPending', '2')], again))).toEqual(['match', 1, [], false]);
    expect(shown(world([at(2, 'replayPending', '2')], again), T0 + 30_000)[0]).toBe('turns');
  });
});

describe('when a loaded match takes the screen', () => {
  // Match 2 is planned seven minutes after T0.
  const start = T0 + 7 * MIN;
  it('takes it at once, or at the lead time the event set', () => {
    expect(shown(world([at(2, 'loaded')]))[0]).toBe('loaded');
    const s = world([at(2, 'loaded')], { leadSec: 90 });
    expect(shown(s, start - 90_001)[0]).toBe('turns');
    expect(shown(s, start - 90_000)[0]).toBe('loaded');
    expect(shown(s, start + 20 * MIN)[0]).toBe('loaded');
  });

  it('stands still while the event is held', () => {
    const s = world([at(2, 'loaded')], { leadSec: 90, heldAt: start - 100_000 });
    expect(shown(s, start)[0]).toBe('turns');
  });

  it('keeps a lineup that has taken the screen, however long the hold is', () => {
    // Two matches played before it give a pace, so its start moves on with the clock once it is late.
    const T = T0 + 21 * MIN;
    const played = [0, 1].map((i) => at(i + 1, 'posted', '1', { startedAt: iso(T - (2 - i) * 7 * MIN) }));
    const all = (screens: Partial<Times>, patch = {}) => world([...played, at(4, 'loaded')], { heldAt: T + 120_000, ...screens }, patch);
    const kinds = (s: PublicState) => [121, 200, 211, 300, 3600].map((sec) => shown(s, T + sec * 1000)[0]);
    const loaded = Array.from({ length: 5 }, () => 'loaded');
    expect(kinds(all({ leadSec: 90 }))).toEqual(loaded);
    // The 90 seconds in a planned break, and behind a delay card that has a time.
    expect(kinds(all({ break: { ...lunch, to: T + 180_000 } }))).toEqual(loaded);
    expect(kinds(all({}, { alerts: card({ returnAt: iso(T + 180_000) }) }))).toEqual(loaded);
    expect(kinds(all({}, { alerts: card({ returnAt: iso(T) }) }))).toEqual(loaded);
  });

  it('waits for the end of a planned break', () => {
    const s = world([at(2, 'loaded')], { break: lunch });
    expect(shown(s, lunch.to - WAITS_MS - 1)[0]).toBe('break');
    expect(shown(s, lunch.to - WAITS_MS)[0]).toBe('loaded');
  });

  it('takes the time of a lunch card into the clock of the break, and never says lunch twice', () => {
    const at = (returnAt: string | null) => screenOrder(world([], { break: lunch }, { alerts: card({ kind: 'lunch', returnAt }) }), T0);
    expect(at(null)).toMatchObject({ kind: 'break', break: lunch, card: null });
    expect(at(iso(T0 + 50 * MIN))).toMatchObject({ kind: 'break', break: { to: T0 + 50 * MIN }, card: null });
  });

  it('waits behind a delay card, for the time play goes on', () => {
    expect(shown(world([at(2, 'loaded')], {}, { alerts: card() }), start + MIN)[0]).toBe('card');
    const s = world([at(2, 'loaded')], {}, { alerts: card({ returnAt: iso(start + 10 * MIN) }) });
    expect(shown(s, start)[0]).toBe('card');
    expect(shown(s, start + 10 * MIN - WAITS_MS)).toEqual(['loaded', 2, [], true]);
  });
});

describe('two fields', () => {
  it('ties a screen with a field to that field', () => {
    const s = world([at(1, 'running'), at(2, 'loaded', '2')], {}, { alerts: card({ fieldId: '1' }) });
    expect(shown(s, T0, '2')).toEqual(['loaded', 2, [], false]);
    expect(shown(s, T0, '1')).toEqual(['match', 1, [], true]);
    expect(shown(s)).toEqual(['match', 1, [], true]);
  });

  it('takes the match that started last, or that stopped or came to review last', () => {
    const run = (n: number, f: string, t: number) => at(n, 'running', f, { startedAt: iso(t) });
    expect(shown(world([run(1, '1', T0 + 5), run(2, '2', T0)]))[1]).toBe(1);
    expect(shown(world([run(1, '1', T0), run(2, '2', T0 + 5)]))[1]).toBe(2);
    const stop = (n: number, f: string, t: number) => at(n, 'aborted', f, { startedAt: iso(T0 - n), stopped: { at: iso(t) } });
    expect(shown(world([stop(1, '1', T0 + 5), stop(2, '2', T0)]))[1]).toBe(1);
    const check = (n: number, f: string, t: number, state = 'scoring') => at(n, state, f, { startedAt: iso(T0 - n), since: iso(t) });
    expect(shown(world([check(1, '1', T0, 'underReview'), check(2, '2', T0 + 5)]))[1]).toBe(2);
  });

  it('shows the newest result in full and the other as a strip', () => {
    const s = world([at(1, 'posted'), at(2, 'posted', '2')], { results: [up(2, T0), up(1, T0 - 10_000)] });
    expect(shown(s)).toEqual(['result', 2, [1], false]);
    expect(shown(s, T0 + 21_000)).toEqual(['result', 2, [], false]);
  });

  it('shows the loaded match that starts first', () => {
    expect(shown(world([at(3, 'loaded'), at(2, 'loaded', '2')]))[1]).toBe(2);
    expect(shown(world([at(2, 'loaded'), at(3, 'loaded', '2')]))[1]).toBe(2);
  });
});
