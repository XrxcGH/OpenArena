/**
 * The scorer tablet's queue never drops an entry the desk did not take
 * (audit medium 3): a refusal moves it to a held list with the reason, and
 * waiting leaves it queued. Each match shows one status line.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { Queued } from '../score/drafts.js';
import type { Held } from '../score/queue.js';
import {
  CHANGED_CLOSED,
  CHANGED_OPEN,
  NOTHING_SENT,
  SAVED_SENDING,
  WAIT_DISK,
  WAIT_OFFLINE,
  WAIT_SIGN_IN,
  afterSend,
  canRetry,
  classify,
  discardHeld,
  entryStatus,
  heldKey,
  holdInto,
  leftBehind,
  makeHeld,
  retryHeld,
  seenBy,
  valueLines,
} from '../score/queue.js';

const T1 = '2026-12-20T17:00:00.000Z';
const item = (seq: number, values: Record<string, unknown> = { a: 3 }, matchKey = 'demo:qm4'): Queued => ({ matchKey, stationId: 'red', device: 'd1', seq, values, enteredAt: T1 });
const meta = { eventKey: 'demo', nowIso: T1, title: 'Qualification 4', lines: [['Parked', 'Yes']] as Array<[string, string]> };
const clock = () => '9:00';

describe('classify', () => {
  it.each([
    [{ status: 200, ok: true }, 'sent'],
    [{ status: 200, ok: true, says: 'duplicate' }, 'sent'],
    [{ status: 0, ok: false }, 'offline'],
    [{ status: 503, ok: false }, 'offline'],
    [{ status: 401, ok: false }, 'signIn'],
    [{ status: 403, ok: false }, 'signIn'],
    [{ status: 409, ok: false, code: 'notScoring' }, 'wait'],
    // Only a person's Send again tries a taken station once more.
    [{ status: 409, ok: false, code: 'stationTaken' }, 'hold'],
    [{ status: 409, ok: false, code: 'staleEntry' }, 'hold'],
    [{ status: 409, ok: false, code: 'entriesClosed' }, 'hold'],
    [{ status: 409, ok: false, code: 'earlierRun' }, 'hold'],
    [{ status: 404, ok: false, code: 'unknownMatch' }, 'hold'],
    [{ status: 422, ok: false, code: 'badEntry' }, 'hold'],
    [{ status: 409, ok: false }, 'hold'],
  ])('%j is %s', (r, outcome) => {
    expect(classify(r)).toBe(outcome);
  });
});

describe('afterSend', () => {
  it('removes the sent entry by its sequence number, never by position', () => {
    const a = item(1);
    // While A was in flight, a new tap replaced it with A2 in the queue.
    const a2 = item(2, { a: 4 });
    const r = afterSend({ queue: [a2], held: [] }, a, { status: 200, ok: true }, meta);
    expect(r.queue).toEqual([a2]);
    expect(r.stop).toBe(false);
  });

  it('moves a refused entry to the held list with its reason, and the newest replaces the older', () => {
    const a = item(1);
    const r = afterSend({ queue: [a], held: [] }, a, { status: 409, ok: false, says: 'Closed.', problems: ['p1'], code: 'entriesClosed' }, meta);
    expect(r.queue).toEqual([]);
    expect(r.held).toHaveLength(1);
    expect(r.held[0]).toMatchObject({ item: a, says: 'Closed.', problems: ['p1'], code: 'entriesClosed', title: 'Qualification 4', lines: [['Parked', 'Yes']] });
    const b = item(2);
    const r2 = afterSend({ queue: [b], held: r.held }, b, { status: 409, ok: false, says: 'Still closed.', code: 'entriesClosed' }, meta);
    expect(r2.held.map((h) => h.item.seq)).toEqual([2]);
    const early = makeHeld(item(3), { status: 409, ok: false, code: 'earlierRun' }, meta);
    expect(holdInto(r2.held, early).map((h) => h.item.seq)).toEqual([2, 3]);
    // The answer to an older one may come last: the newest counts stay.
    expect(holdInto(r2.held, r.held[0]!).map((h) => h.item.seq)).toEqual([2]);
    expect(makeHeld(item(4), { status: 409, ok: false }, meta)).toMatchObject({ says: 'The desk refused this entry.', problems: [], code: '' });
  });

  it('never holds a refused entry that a newer one for the same match and station already replaced', () => {
    const a = item(1);
    // While A was in flight, a new tap queued A2 (and cleared any held card for this match).
    const a2 = item(2, { a: 4 });
    const r = afterSend({ queue: [a2], held: [] }, a, { status: 409, ok: false, says: 'Closed.', code: 'entriesClosed' }, meta);
    expect(r.queue).toEqual([a2]);
    expect(r.held).toEqual([]);
    // Another match's newer entry does not count.
    const other = item(3, {}, 'demo:qm5');
    expect(afterSend({ queue: [other], held: [] }, a, { status: 409, ok: false, code: 'entriesClosed' }, meta).held).toHaveLength(1);
  });

  it('holds an entry for a taken station, so the other stations behind it still send', () => {
    const red = item(1);
    const blue: Queued = { ...item(1), stationId: 'blue' };
    const r = afterSend({ queue: [red, blue], held: [] }, red, { status: 409, ok: false, says: 'Another tablet is already the Red scorer.', code: 'stationTaken' }, meta);
    expect(r).toMatchObject({ outcome: 'hold', stop: false, queue: [blue] });
    expect(r.held).toMatchObject([{ item: red, says: 'Another tablet is already the Red scorer.' }]);
  });

  it('leaves both lists alone while it waits, and says why', () => {
    const a = item(1);
    const s = { queue: [a], held: [] as Held[] };
    for (const [r, why] of [
      [{ status: 0, ok: false }, WAIT_OFFLINE],
      [{ status: 500, ok: false }, WAIT_OFFLINE],
      [{ status: 500, ok: false, code: 'diskRefused', says: 'Try again.' }, WAIT_DISK],
      [{ status: 401, ok: false }, WAIT_SIGN_IN],
      [{ status: 409, ok: false, code: 'notScoring', says: 'Not scoring.' }, 'Not scoring.'],
    ] as const) {
      const out = afterSend(s, a, r, meta);
      expect(out.queue).toEqual([a]);
      expect(out.held).toEqual([]);
      expect(out.stop).toBe(true);
      expect(out.why).toBe(why);
    }
  });
});

describe('held entries', () => {
  it('sends again with a new sequence and the same values, or discards one', () => {
    const h = makeHeld(item(1, { a: 9 }), { status: 409, ok: false, code: 'entriesClosed' }, meta);
    const other = makeHeld(item(2, {}, 'demo:qm5'), { status: 409, ok: false, code: 'entriesClosed' }, meta);
    const r = retryHeld({ queue: [], held: [h, other] }, heldKey(h), 7);
    expect(r.queue).toEqual([{ ...h.item, seq: 7 }]);
    expect(r.held).toEqual([other]);
    // Send again answers what the desk has now, but keeps the send back count the entry was made at.
    const made = makeHeld({ ...item(1), seenRev: 1, returns: 0 }, { status: 409, ok: false, code: 'stationTaken' }, meta);
    expect(retryHeld({ queue: [], held: [made] }, heldKey(made), 7, 4).queue).toEqual([{ ...made.item, seq: 7, seenRev: 4 }]);
    expect(retryHeld({ queue: [], held: [made] }, heldKey(made), 7).queue).toEqual([{ ...item(1), returns: 0, seq: 7 }]);
    expect(discardHeld([h, other], heldKey(h))).toEqual([other]);
    expect(canRetry(h, 'demo')).toBe(true);
    expect(canRetry(h, 'other')).toBe(false);
    expect(canRetry({ ...h, eventKey: '' }, 'other')).toBe(true);
  });

  it('never sends an earlier run entry again: the replay starts empty', () => {
    const h = makeHeld(item(1, { a: 9 }), { status: 409, ok: false, code: 'earlierRun' }, meta);
    expect(canRetry(h, 'demo')).toBe(false);
    const s = { queue: [] as Queued[], held: [h] };
    expect(retryHeld(s, heldKey(h), 7)).toBe(s);
    expect(discardHeld([h], heldKey(h))).toEqual([]);
  });

  it('reads values in words', () => {
    expect(valueLines({ p: true, q: false, r: null, s: '', t: 4, u: 'blue' }, { p: 'Parked' })).toEqual([
      ['Parked', 'Yes'],
      ['q', 'No'],
      ['r', 'None'],
      ['s', 'None'],
      ['t', '4'],
      ['u', 'blue'],
    ]);
  });
});

describe('entryStatus', () => {
  const base = { matchKey: 'demo:qm4', stationId: 'red', open: true, queue: [] as Queued[], held: [] as Held[], pending: false, offline: false, why: '', myEntry: null, values: {}, clockText: clock };

  it('says Refused for a held entry, but not for an earlier run', () => {
    const h = makeHeld(item(1), { status: 409, ok: false, says: 'Closed.', code: 'entriesClosed' }, meta);
    expect(entryStatus({ ...base, held: [h] })).toMatchObject({ tone: 'bad', text: 'Refused. Closed.' });
    const early = makeHeld(item(1), { status: 409, ok: false, code: 'earlierRun' }, meta);
    expect(entryStatus({ ...base, held: [early] })).toMatchObject({ tone: 'none', text: NOTHING_SENT });
  });

  it('says why a queued entry waits, or that it is sending', () => {
    expect(entryStatus({ ...base, queue: [item(1)], offline: true })).toMatchObject({ tone: 'wait', text: WAIT_OFFLINE });
    expect(entryStatus({ ...base, queue: [item(1)], why: 'Another tablet.' })).toMatchObject({ tone: 'wait', text: 'Saved on this tablet, not sent yet. Another tablet.' });
    expect(entryStatus({ ...base, pending: true })).toMatchObject({ tone: 'busy', text: SAVED_SENDING });
  });

  it('says Sent when the desk has these values as final, and Changed when it does not', () => {
    const myEntry = { flat: { a: 3 }, enteredAt: T1 };
    // During the match and on the check screen nothing final is sent yet: saved and synced, never Sent.
    expect(entryStatus({ ...base, myEntry, values: { a: 3 } })).toMatchObject({ tone: 'sent', glyph: '\u2713', text: 'Saved on this tablet. Synced at 9:00.' });
    expect(entryStatus({ ...base, myEntry: { ...myEntry, final: true }, values: { a: 3 } })).toMatchObject({ tone: 'sent', glyph: '\u2713', text: "Sent. The desk has this tablet's entry from 9:00." });
    expect(entryStatus({ ...base, myEntry, values: { a: 4 } })).toMatchObject({ tone: 'note', text: CHANGED_OPEN });
    expect(entryStatus({ ...base, open: false, myEntry, values: { a: 4 } })).toMatchObject({ tone: 'note', text: CHANGED_CLOSED });
    expect(entryStatus(base)).toMatchObject({ tone: 'none', text: NOTHING_SENT });
  });
});

describe('the scorer page', () => {
  const src = readFileSync(new URL('../score/scorer.js', import.meta.url), 'utf8');

  it('never drops by position and sends through afterSend', () => {
    expect(src).not.toContain('queue.shift(');
    expect(src).toMatch(/afterSend\(\{ queue, held \}/);
  });

  it('sends each entry with the revision its values came from and the send back count it was made at', () => {
    expect(src).toMatch(/\.\.\.seenBy\(context\?\.matches \?\? \[\], matchKey, st, d\?\.rev \?\? 0\)/);
    expect(src).toMatch(/retryHeld\(\{ queue, held \}, key, nextSeq\(h\.item\.stationId\), seenRev\)/);
    expect(src).toMatch(/seenRev = seenBy\(context\?\.matches \?\? \[\], h\.item\.matchKey, h\.item\.stationId\)\.seenRev;/);
    const open = [{ matchKey: 'qm4', revs: { red: 3 }, returns: 1 }];
    expect(seenBy(open, 'qm4', 'red')).toEqual({ seenRev: 3, returns: 1 });
    expect(seenBy(open, 'qm4', 'blue')).toEqual({ seenRev: 0, returns: 1 });
    // The desk is at 3, but these values came from 1.
    expect(seenBy(open, 'qm4', 'red', 1)).toEqual({ seenRev: 1, returns: 1 });
    // Closed, or a core from before this page: nothing to say.
    expect(seenBy(open, 'qm5', 'red')).toEqual({});
    expect(seenBy([{ matchKey: 'qm4' }], 'qm4', 'red')).toEqual({});
  });

  it('draws in place, with one page rebuild only when the page is missing', () => {
    expect(src).not.toMatch(/import \{[^}]*\bredraw\b[^}]*\} from '\.\.\/shared\/count\.js'/);
    expect(src.match(/app\.replaceChildren\(/g)).toHaveLength(1);
    expect(src).toMatch(/function ensureParts\(\) \{\s*if \(parts\?\.bar\.isConnected\) return parts;\s*app\.replaceChildren\(\)/);
  });
});

describe('taps left behind by the page before', () => {
  const T1 = '2026-12-20T17:00:00.000Z';
  const left = (draft: Record<string, unknown>, more: Record<string, unknown> = {}) => {
    const drafts = { 'demo:qm1': { attempt: `demo|${T1}`, values: { a: 5 }, unsent: true, station: 'red', ...draft } } as any;
    const o = { drafts, queue: [], held: [], matches: [{ matchKey: 'demo:qm1', state: 'running', myEntry: null }], attemptOf: () => `demo|${T1}`, stationId: 'red', ...more } as any;
    const l = leftBehind(drafts);
    return { l, o, first: l.take(o) };
  };
  const item = { matchKey: 'demo:qm1', stationId: 'red', values: { a: 5 } };

  it('go out once, for the station that made them', () => {
    const { l, o, first } = left({});
    expect(first).toEqual([{ matchKey: 'demo:qm1', stationId: 'red' }]);
    expect(l.take(o)).toEqual([]);
    expect(left({}, { stationId: 'blue' }).first).toEqual([{ matchKey: 'demo:qm1', stationId: 'red' }]);
  });
  it('never go out from another run or event, or when the desk has them, they wait, or were refused', () => {
    expect(left({ attempt: 'demo|2026-12-20T16:00:00.000Z' }).first).toEqual([]);
    expect(left({ attempt: `other|${T1}` }).first).toEqual([]);
    expect(left({ unsent: undefined }).first).toEqual([]);
    expect(left({}, { matches: [{ matchKey: 'demo:qm1', state: 'running', myEntry: { flat: { a: 5 } } }] }).first).toEqual([]);
    expect(left({}, { queue: [item] }).first).toEqual([]);
    expect(left({}, { held: [{ item, code: 'staleEntry' }] }).first).toEqual([]);
    // A tap after the refused entry is a new one.
    expect(left({ values: { a: 6 } }, { held: [{ item, code: 'staleEntry' }] }).first).toHaveLength(1);
  });
  it('never go out as a working entry over the final of a tablet that changed its station in the match', () => {
    // The draft holds what the other station counted too; the final holds what this one sends.
    const own = (_key: string, _id: string, values: Record<string, unknown>) => Object.fromEntries(Object.entries(values).filter(([p]) => p === 'a'));
    const both = { values: { a: 5, b: 1 } };
    expect(left(both, { own, queue: [{ ...item, final: true }] }).first).toEqual([]);
    expect(left(both, { own, matches: [{ matchKey: 'demo:qm1', state: 'scoring', myEntry: { flat: { a: 5 } } }] }).first).toEqual([]);
    expect(left({ values: { a: 6, b: 1 } }, { own, queue: [item] }).first).toHaveLength(1);
  });
  it('wait until the match is open and its start is known', () => {
    const { l, o, first } = left({}, { matches: [] });
    expect(first).toEqual([]);
    const matches = [{ matchKey: 'demo:qm1', state: 'running', myEntry: null }];
    expect(l.take({ ...o, matches, attemptOf: () => 'demo|' })).toEqual([]);
    expect(l.take({ ...o, matches })).toHaveLength(1);
  });
});
