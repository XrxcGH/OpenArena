/**
 * Scorer drafts belong to one attempt at one match (audit high 5): a replay,
 * or the same key in another event, starts empty.
 */
import { describe, expect, it } from 'vitest';
import { attemptOf, reconcileDrafts, sameAttempt, sentLine, syncedLine, unknownStationLine, waitingLine } from '../score/drafts.js';
import type { Draft, Queued } from '../score/drafts.js';
import { sentDraft } from '../score/queue.js';

const T1 = '2026-12-20T17:00:00.000Z';
const T2 = '2026-12-20T17:09:00.000Z';
const KEY = 'demo:qm4';

const pub = (state: string, startedAt: string | null, eventKey = 'demo') => ({ meta: { eventKey }, matches: { byKey: { [KEY]: { state, startedAt } } } });
const queued = (matchKey = KEY): Queued => ({ matchKey, stationId: 'red', device: 'd1', seq: 1, values: { a: 3 }, enteredAt: T1 });
const draft = (attempt: string, values: Record<string, unknown> = { a: 3 }): Draft => ({ attempt, values });

describe('attempts', () => {
  it('ties a draft to the event and the start time', () => {
    expect(attemptOf('demo', { startedAt: T1 })).toBe(`demo|${T1}`);
    expect(attemptOf('demo', null)).toBe('demo|');
    expect(attemptOf(null, null)).toBe('|');
  });
  it('lets a draft made before the start time was known join that start, in the same event only', () => {
    expect(sameAttempt('demo|', `demo|${T1}`)).toBe(true);
    expect(sameAttempt('other|', `demo|${T1}`)).toBe(false);
    expect(sameAttempt(`demo|${T1}`, `demo|${T2}`)).toBe(false);
    expect(sameAttempt('', `demo|${T1}`)).toBe(true);
  });
});

describe('reconcileDrafts', () => {
  it('drops the draft and its queued entries when the match is loaded again (a replay)', () => {
    const r = reconcileDrafts({ [KEY]: draft(`demo|${T1}`) }, [queued(), queued('demo:qm5')], [{ matchKey: KEY, state: 'loaded' }], pub('loaded', null));
    expect(r.drafts[KEY]).toBeUndefined();
    expect(r.queue.map((q) => q.matchKey)).toEqual(['demo:qm5']);
    expect(r.changed).toBe(true);
  });

  it('drops the draft when the start time changed, for a replay seen only after it started', () => {
    const r = reconcileDrafts({ [KEY]: draft(`demo|${T1}`) }, [queued()], [{ matchKey: KEY, state: 'running' }], pub('running', T2));
    expect(r.drafts[KEY]).toBeUndefined();
    expect(r.queue).toEqual([]);
  });

  it('keeps the draft on the same attempt, and on a resume after a stop (same start time)', () => {
    const same = reconcileDrafts({ [KEY]: draft(`demo|${T1}`) }, [], [{ matchKey: KEY, state: 'scoring' }], pub('scoring', T1));
    expect(same.drafts[KEY]?.values).toEqual({ a: 3 });
    expect(same.changed).toBe(false);
    const stopped = reconcileDrafts({ [KEY]: draft(`demo|${T1}`) }, [], [], pub('aborted', T1));
    expect(stopped.drafts[KEY]?.values).toEqual({ a: 3 });
  });

  it('drops a draft for the same key in another event', () => {
    const r = reconcileDrafts({ [KEY]: draft(`practice-day|${T1}`) }, [], [{ matchKey: KEY, state: 'running' }], pub('running', T1, 'demo'));
    expect(r.drafts[KEY]).toBeUndefined();
  });

  it('seeds from the desk\'s entry with the current attempt', () => {
    const r = reconcileDrafts({}, [], [{ matchKey: KEY, state: 'scoring', myEntry: { flat: { a: 7 } } }], pub('scoring', T1));
    expect(r.drafts[KEY]).toEqual({ attempt: `demo|${T1}`, values: { a: 7 } });
    expect(r.changed).toBe(true);
  });

  it('adopts the start time for a draft made before the feed knew it', () => {
    const r = reconcileDrafts({ [KEY]: draft('demo|') }, [], [{ matchKey: KEY, state: 'running' }], pub('running', T1));
    expect(r.drafts[KEY]).toEqual({ attempt: `demo|${T1}`, values: { a: 3 } });
  });

  it('drops drafts for committed or missing matches but keeps a stopped one', () => {
    const r = reconcileDrafts({ [KEY]: draft(`demo|${T1}`), 'demo:qm9': draft('demo|') }, [queued()], [], pub('committed', T1));
    expect(r.drafts).toEqual({});
    // Queued entries for a closed match still go to the desk, which refuses them if it must.
    expect(r.queue).toHaveLength(1);
  });

  it('returns the queued entries a replay takes out, so the tablet can show them', () => {
    const r = reconcileDrafts({ [KEY]: draft(`demo|${T1}`) }, [queued(), queued('demo:qm5')], [{ matchKey: KEY, state: 'loaded' }], pub('loaded', null));
    expect(r.dropped.map((q) => q.matchKey)).toEqual([KEY]);
    const restarted = reconcileDrafts({ [KEY]: draft(`demo|${T1}`) }, [queued()], [{ matchKey: KEY, state: 'running' }], pub('running', T2));
    expect(restarted.dropped).toEqual([queued()]);
  });

  it('keeps a closed match\'s queued entry and drops nothing', () => {
    const r = reconcileDrafts({ [KEY]: draft(`demo|${T1}`) }, [queued()], [], pub('committed', T1));
    expect(r.queue).toHaveLength(1);
    expect(r.dropped).toEqual([]);
  });

  it('touches nothing but loaded matches before public state loads', () => {
    const r = reconcileDrafts({ [KEY]: draft(`demo|${T1}`) }, [], [{ matchKey: KEY, state: 'running' }], null);
    expect(r.changed).toBe(false);
    expect(r.drafts[KEY]?.values).toEqual({ a: 3 });
  });
});

describe("a spare tablet's draft", () => {
  const open = (rev: number, a: number, device = 'd1') => [{ matchKey: KEY, state: 'running', myEntry: { flat: { a }, rev, device } }];
  const run = (d: Record<string, Draft>, m: ReturnType<typeof open>) => reconcileDrafts(d, [], m, pub('running', T1), 'd2');

  it("follows another tablet's newer entry while this one has no unsent tap", () => {
    const seeded = run({}, open(1, 1));
    expect(seeded.drafts[KEY]).toEqual({ attempt: `demo|${T1}`, values: { a: 1 }, rev: 1 });
    const later = run(seeded.drafts, open(6, 6));
    expect(later.drafts[KEY]).toEqual({ attempt: `demo|${T1}`, values: { a: 6 }, rev: 6 });
    expect(later.changed).toBe(true);
    expect(run(later.drafts, open(6, 6)).changed).toBe(false);
    // A desk restored from a backup may have an older entry: that is what the desk has.
    expect(run(later.drafts, open(4, 4)).drafts[KEY]).toMatchObject({ values: { a: 4 }, rev: 4 });
  });

  it('keeps an unsent tap, and the revision its values came from', () => {
    const tapped: Draft = { attempt: `demo|${T1}`, values: { a: 1, b: 1 }, rev: 1, unsent: true };
    const r = run({ [KEY]: tapped }, open(6, 6));
    expect(r.drafts[KEY]).toEqual(tapped);
    expect(r.changed).toBe(false);
  });

  it("takes the revision of this tablet's own entry, and keeps its values", () => {
    const tapped: Draft = { attempt: `demo|${T1}`, values: { a: 1, b: 2 }, rev: 1, unsent: true };
    expect(run({ [KEY]: tapped }, open(2, 1, 'd2')).drafts[KEY]).toEqual({ ...tapped, rev: 2 });
  });

  it('is sent once the desk has these values, not while a newer tap waits', () => {
    const tapped: Draft = { attempt: '', values: { a: 1, b: 2 }, rev: 1, unsent: true };
    expect(sentDraft(tapped, { a: 1, b: 2 })).toEqual({ attempt: '', values: { a: 1, b: 2 }, rev: 1 });
    expect(sentDraft(tapped, { a: 1, b: 1 })).toBe(tapped);
  });
});

describe('scorer words', () => {
  it('counts waiting entries in plain words', () => {
    expect(waitingLine(1)).toBe('1 entry waiting to send.');
    expect(waitingLine(2)).toBe('2 entries waiting to send.');
  });
  it('says when the desk got the entry, not a revision number', () => {
    expect(sentLine(T1, () => '9:00 AM')).toBe("Sent. The desk has this tablet's entry from 9:00 AM.");
    expect(sentLine('', () => 'x')).not.toMatch(/revision/);
  });
  it('says saved and synced, never Sent, before Send final', () => {
    expect(syncedLine(T1, () => '9:00 AM')).toBe('Saved on this tablet. Synced at 9:00 AM.');
    expect(syncedLine('', () => 'x')).toBe('Saved on this tablet.');
  });
  it('says why a link\'s station was not used', () => {
    expect(unknownStationLine('red1')).toBe("This link names station red1, which this event does not have. Pick this tablet's station.");
  });
});
