/** How long results and PLAYED AGAIN stay, as the core works it out for every screen. */
import { describe, expect, it } from 'vitest';
import { initialState, screenBreak, screenTimes, type MatchRecord, type OpenArenaState } from '../src/index.js';

const T = Date.parse('2027-02-06T18:00:00.000Z');
const iso = (ms: number) => new Date(ms).toISOString();
const rec = (n: number, state: MatchRecord['state'], more: Partial<MatchRecord> = {}, fieldId = '1', level: 'qualification' | 'practice' = 'qualification'): MatchRecord => ({
  match: { matchKey: `m${n}`, level, number: n, fieldId, scheduledStart: iso(T), sides: [] }, state, isReplay: false, period: null, startedAt: null, ...more,
});
const world = (records: MatchRecord[], settings: object | null = null): OpenArenaState => {
  const s = initialState();
  s.matches.byKey = Object.fromEntries(records.map((r) => [r.match.matchKey, r]));
  s.scoring.results = Object.fromEntries(records.filter((r) => r.state === 'posted' || r.state === 'committed').map((r) => [r.match.matchKey, { committedAt: iso(T) }])) as never;
  s.event.settings = settings as never;
  return s;
};

describe('screenTimes', () => {
  it('counts from the post, for as long as the event set', () => {
    expect(screenTimes(world([rec(1, 'posted', { postedAt: iso(T) })]))).toEqual({ resultSec: 30, leadSec: null, results: [{ matchKey: 'm1', from: T, until: T + 30_000 }], again: [] });
    const s = screenTimes(world([rec(1, 'posted', { postedAt: iso(T) })], { resultSec: 60, screenLeadSec: 90 }));
    expect([s.leadSec, s.results[0]!.until]).toEqual([90, T + 60_000]);
  });

  it('tells the screens that a result stays until the next match, only where the event says so', () => {
    expect(screenTimes(world([], { resultSec: 30, resultUntilNext: true }))).toMatchObject({ resultSec: 30, untilNext: true });
    expect(screenTimes(world([], { resultSec: 30 }))).not.toHaveProperty('untilNext');
  });

  it('names no result that waits for the post', () => {
    expect(screenTimes(world([rec(1, 'committed', { savedAt: iso(T) })])).results).toEqual([]);
  });

  it('counts a practice result from the save, also after KEEP', () => {
    const saved = { savedAt: iso(T) };
    expect(screenTimes(world([rec(1, 'committed', saved, '1', 'practice')])).results[0]!.from).toBe(T);
    expect(screenTimes(world([rec(1, 'posted', { ...saved, postedAt: iso(T + 600_000), postedSeq: 1 }, '1', 'practice')])).results[0]!.from).toBe(T);
  });

  it('gives a covered result a strip, and the time that was left in the next gap', () => {
    const one = rec(1, 'posted', { postedAt: iso(T), postedSeq: 1 });
    const two = (state: MatchRecord['state'], more = {}) => rec(2, state, { startedAt: iso(T + 10_000), ...more });
    expect(screenTimes(world([one, two('running')])).results).toEqual([{ matchKey: 'm1', from: null, until: null, strip: T + 40_000 }]);
    expect(screenTimes(world([one, two('underReview')])).results[0]!.from).toBeNull();
    expect(screenTimes(world([one, two('replayPending', { since: iso(T + 100_000) })])).results[0]).toEqual({ matchKey: 'm1', from: T + 100_000, until: T + 120_000, strip: T + 40_000 });
    // A match on another field takes nothing away: both windows are the screen's to sort out.
    expect(screenTimes(world([one, rec(2, 'running', { startedAt: iso(T + 10_000) }, '2')])).results[0]!.from).toBe(T);
  });

  it('goes by the order of the posts when the clock was turned back', () => {
    const s = world([rec(1, 'posted', { postedAt: iso(T + 3_600_000), postedSeq: 1 }), rec(2, 'posted', { postedAt: iso(T), postedSeq: 2 })]);
    expect(screenTimes(s).results.map((r) => r.matchKey)).toEqual(['m2']);
  });

  it('keeps a few results of each field, newest first', () => {
    const many = Array.from({ length: 12 }, (_, i) => rec(i, 'posted', { postedAt: iso(T + i * 1000), postedSeq: i + 1 }, i % 2 ? '1' : '2'));
    expect(screenTimes(world(many)).results.map((r) => r.matchKey)).toEqual(['m11', 'm10', 'm9', 'm8', 'm7', 'm6']);
  });

  it('says PLAYED AGAIN for one result time from the decision', () => {
    expect(screenTimes(world([rec(1, 'replayPending', { since: iso(T) }), rec(2, 'replayPending')])).again).toEqual([{ matchKey: 'm1', until: T + 30_000 }]);
  });
});

describe('screenBreak', () => {
  const block = (kind: string, start: number, end: number, more = {}) => ({ id: kind, kind, title: 'Lunch', day: 0, start, end, ...more }) as never;
  it('names the lunch or break that is on, and rounds its end up to a minute', () => {
    const run = { blocks: [block('qualification', T - 100_000, T), block('lunch', T, T + 90_000), block('break', T, T + 90_000, { inside: 'lunch' })], playoffs: [{ id: 'm5', start: T + 700_000, over: T + 800_000, breakFrom: T + 600_000, ifNeeded: false }] };
    expect(screenBreak(run, T - 1)).toBeNull();
    expect(screenBreak(run, T)).toEqual({ kind: 'lunch', title: 'Lunch', from: T, to: T + 120_000 });
    expect(screenBreak(run, T + 90_000)).toBeNull();
    expect(screenBreak(run, T + 650_000)).toMatchObject({ kind: 'break', title: 'Break', to: T + 720_000 });
  });
});
