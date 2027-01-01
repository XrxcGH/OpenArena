/**
 * Scorer drafts belong to one attempt at one match (audit high 5): a replay,
 * or the same key in another event, starts empty.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { attemptOf, newestRun, reconcileDrafts, sameAttempt, sentLine, syncedLine, unknownStationLine, waitingLine } from '../score/drafts.js';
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

describe('the poll and the live feed, when one is behind the other', () => {
  const feed = (state: string, startedAt: string | null, startedSeq = 0) => ({ meta: { eventKey: 'demo' }, matches: { byKey: { [KEY]: { state, startedAt, startedSeq } } } });
  const polled = (state: string, startedAt: string | null, startedSeq = 0, a?: number) => [{ matchKey: KEY, state, startedAt, startedSeq, ...(a === undefined ? {} : { myEntry: { flat: { a }, rev: 1 } }) }];
  const first = { [KEY]: { ...draft(`demo|${T1}`), unsent: true as const } };

  it('keeps the first counts of a match that the last poll still calls loaded', () => {
    for (const old of [polled('loaded', null), [{ matchKey: KEY, state: 'loaded' }]]) {
      for (const queue of [[], [queued()]]) expect(reconcileDrafts(first, queue, old, feed('running', T1, 1))).toMatchObject({ drafts: first, queue, dropped: [], changed: false });
    }
  });

  it('starts a replay empty, whichever of the two is behind', () => {
    // The feed is one step behind: the earlier counts may stay or go, and go once it says loaded.
    const behind = reconcileDrafts(first, [queued()], polled('loaded', null, 1), feed('replayPending', T1, 1));
    const then = reconcileDrafts(behind.drafts, behind.queue, polled('loaded', null, 1), feed('loaded', null, 1));
    expect([then.drafts, then.queue]).toEqual([{}, []]);
    // The poll is behind: the counts of the earlier run that it still has do not come back either.
    for (const now of [feed('loaded', null, 1), feed('running', T2, 2)]) expect(reconcileDrafts(first, [], polled('scoring', T1, 1, 9), now).drafts).toEqual({});
    // The tablet woke up and only the poll knows the new run.
    expect(reconcileDrafts(first, [], polled('running', T2, 2), feed('scoring', T1, 1)).drafts).toEqual({});
  });

  it('keeps the counts of a running match that an older poll does not list', () => {
    expect(reconcileDrafts(first, [], [], feed('running', T1, 1)).drafts).toEqual(first);
    // The poll knew the start and the stop before the feed did.
    expect(reconcileDrafts(first, [], [], feed('loaded', null)).drafts).toEqual(first);
    expect(reconcileDrafts(first, [], [], feed('committed', T1, 1)).drafts).toEqual({});
  });

  it('takes the later start, and loaded again over the start before it', () => {
    const at = (startedAt: string | null, startedSeq: number) => ({ state: '', startedAt, startedSeq });
    for (const [older, newer] of [[at(null, 0), at(T1, 1)], [at(T1, 1), at(null, 1)], [at(null, 1), at(T2, 2)], [at(T1, 1), at(T2, 2)]] as const) {
      expect(newestRun(older, newer)).toBe(newer);
      expect(newestRun(newer, older)).toBe(newer);
    }
  });
});

/** One match at a made-up desk that answers as the core does, and one tablet on it. The tablet hears of the match with `feed` and with a poll. */
type At = { eventKey: string; state: string; startedAt: string | null; startedSeq: number };
async function oneTablet() {
  vi.useFakeTimers();
  const stored = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) });
  type Entry = { flat: Record<string, number>; rev: number; device: string; final?: boolean };
  const desk = {
    now: { eventKey: 'demo', state: 'loaded', startedAt: null, startedSeq: 0 } as At,
    entry: null as Entry | null,
    /** What each run has at the desk, by event and start. */
    saved: {} as Record<string, number>,
    sent: [] as Queued[],
    seqs: {} as Record<string, number>,
    down: false,
    /** How long an answer is on its way. */
    slow: () => 0,
  };
  const answer = (url: string, body?: string): { status: number; body: unknown } => {
    const { now } = desk;
    const open = ['running', 'scoring', 'underReview'].includes(now.state);
    if (url !== '/api/score/entry') return { status: 200, body: { ok: true, matches: open || now.state === 'loaded' ? [{ matchKey: KEY, ...now, paths: { a: { label: 'A' } }, revs: desk.entry ? { red: desk.entry.rev } : {}, returns: 0, myEntry: desk.entry }] : [] } };
    const item = JSON.parse(body!) as Queued;
    const no = (code: string) => ({ status: 409, body: { ok: false, code, says: `Refused: ${code}.` } });
    if (item.seq <= (desk.seqs[item.device] ?? 0)) return { status: 200, body: { ok: true, duplicate: true } };
    if (desk.entry && desk.entry.device !== item.device && (item.seenRev ?? 0) < desk.entry.rev) return no('staleEntry');
    if (!open) return no('entriesClosed');
    if (item.startedAt && item.startedAt !== now.startedAt) return no('earlierRun');
    desk.seqs[item.device] = item.seq;
    desk.sent.push(item);
    desk.entry = { flat: item.values as Record<string, number>, rev: (desk.entry?.rev ?? 0) + 1, device: item.device, ...(item.final ? { final: true } : {}) };
    desk.saved[`${now.eventKey}|${now.startedAt}`] = Number(item.values.a ?? 0);
    return { status: 200, body: { ok: true } };
  };
  vi.stubGlobal('fetch', async (url: string, init?: { body?: string }) => {
    if (desk.down) throw new Error('offline');
    const r = structuredClone(answer(url, init?.body));
    const late = desk.slow();
    if (late) await new Promise((done) => setTimeout(done, late));
    return { ok: r.status < 400, status: r.status, json: async () => r.body };
  });
  const { startEntry } = await import('../score/entry.js');
  let pub: any = null;
  const start = () => {
    pub = null;
    const e = startEntry({ pub: () => pub, titleOf: () => 'Q4', changed: () => undefined });
    e.use('red');
    return e;
  };
  const t = {
    desk,
    entry: start(),
    /** The page opens again, and nothing of the one before goes on. */
    reload() {
      vi.clearAllTimers();
      t.entry = start();
    },
    to: (state: string, startedAt: string | null, startedSeq: number, eventKey = 'demo') => void (desk.now = { eventKey, state, startedAt, startedSeq }),
    feed(at: At = desk.now) {
      const { eventKey, ...record } = at;
      pub = { meta: { eventKey }, matches: { byKey: { [KEY]: record } } };
      t.entry.reconcile();
    },
    /** What the page says about the match, as hand.js reads it. */
    state() {
      const m = t.entry.match(KEY);
      const r = newestRun<any, any>(pub?.matches.byKey[KEY], m);
      return !m ? '' : ['loaded', 'running', 'aborted'].includes(r.state) ? r.state : m.state;
    },
    count: () => Number(t.entry.values(KEY).a ?? 0),
    tap: (n = t.count() + 1) => t.entry.set(KEY, { a: n }),
    wait: (ms = 1000) => vi.advanceTimersByTimeAsync(ms),
  };
  t.feed();
  await t.entry.refresh();
  return t;
}

describe('the entry of a tablet while the match changes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('sends the first tap, whatever the feed says next, before the poll knows of the start', async () => {
    const t = await oneTablet();
    t.to('running', T1, 1);
    t.feed();
    t.tap(10);
    // Another field loads a match: the same news again for this one.
    t.feed();
    expect(t.count()).toBe(10);
    await t.wait();
    expect(t.desk.sent).toMatchObject([{ values: { a: 10 }, startedAt: T1 }]);
    expect(t.entry.held).toEqual([]);
  });

  it('keeps the taps of a start through a lost link, and sends them when it is back', async () => {
    const t = await oneTablet();
    t.to('running', T1, 1);
    t.feed();
    t.desk.down = true;
    t.tap(10);
    await t.wait();
    t.feed();
    expect([t.count(), t.entry.held]).toEqual([10, []]);
    t.desk.down = false;
    await t.entry.flush();
    expect(t.desk.sent).toMatchObject([{ values: { a: 10 }, startedAt: T1 }]);
  });

  it('starts a replay empty when it waits, is loaded, and runs within a second, and lists the tap it takes out', async () => {
    const t = await oneTablet();
    t.to('scoring', T1, 1);
    t.feed();
    await t.entry.refresh();
    t.tap(10);
    t.to('loaded', null, 1);
    t.feed();
    expect(t.count()).toBe(0);
    expect(t.entry.held).toMatchObject([{ code: 'earlierRun', item: { values: { a: 10 } } }]);
    // The page may still show the run before: a tap on it is for no run.
    t.tap(15);
    t.to('running', T2, 2);
    t.feed();
    expect(t.count()).toBe(0);
    t.tap();
    t.feed();
    await t.wait();
    expect(t.desk.sent).toMatchObject([{ values: { a: 1 }, startedAt: T2 }]);
  });

  it('puts a tap that waited while the match was committed in the refused list', async () => {
    const t = await oneTablet();
    t.to('scoring', T1, 1);
    t.feed();
    await t.entry.refresh();
    t.tap(10);
    t.to('committed', T1, 1);
    t.feed();
    await t.entry.refresh();
    await t.wait();
    expect(t.entry.held).toMatchObject([{ code: 'entriesClosed', item: { values: { a: 10 } } }]);
  });

  for (const order of ['feed', 'poll'] as const) {
    const hear = async (t: Awaited<ReturnType<typeof oneTablet>>) => {
      for (const way of order === 'feed' ? ['feed', 'poll'] : ['poll', 'feed']) {
        if (way === 'feed') t.feed();
        else await t.entry.refresh();
      }
    };

    it(`keeps the last counts before a stop through SCORE WHAT WAS PLAYED, and DONE sends them, with the ${order} first`, async () => {
      const t = await oneTablet();
      t.to('running', T1, 1);
      await hear(t);
      t.tap(30);
      await t.wait();
      t.tap(35);
      t.to('aborted', T1, 1);
      await hear(t);
      await t.wait();
      expect(t.entry.held).toMatchObject([{ code: 'entriesClosed', item: { values: { a: 35 } } }]);
      t.to('scoring', T1, 1);
      await hear(t);
      expect(t.count()).toBe(35);
      expect(await t.entry.final(KEY, { a: 0 })).toBe(true);
      expect(t.desk.entry).toMatchObject({ flat: { a: 35 }, final: true });
    });

    it(`never shows or sends counts of another run on a tablet that was away, with the ${order} first`, async () => {
      for (const event of ['demo', 'practice-day']) {
        const t = await oneTablet();
        t.to('scoring', T1, 1);
        await hear(t);
        t.tap(41);
        await t.wait();
        expect(t.desk.entry?.flat).toEqual({ a: 41 });
        // In another event the starts are counted from one again.
        t.to('running', T2, event === 'demo' ? 2 : 1, event);
        t.desk.entry = null;
        if (order === 'feed') t.feed();
        else await t.entry.refresh();
        if (t.entry.match(KEY)) expect(t.count()).toBe(0);
        t.tap();
        await hear(t);
        if (t.count() === 0) t.tap();
        expect(t.count()).toBe(1);
        await t.wait();
        expect(t.desk.entry).toMatchObject({ flat: { a: 1 } });
        expect(t.desk.sent.at(-1)).toMatchObject({ values: { a: 1 }, startedAt: T2 });
        vi.useRealTimers();
      }
    });
  }

  it('holds two rules in any order of feed, poll, tap, stop, resume, replay, reload, and lost link', async () => {
    const next: Record<string, string[]> = { loaded: ['running'], running: ['aborted', 'scoring'], aborted: ['running', 'scoring', 'replayPending'], scoring: ['underReview', 'replayPending', 'committed'], underReview: ['scoring', 'replayPending', 'committed'], replayPending: ['loaded'], committed: ['event'] };
    for (let seed = 1; seed <= 600; seed += 1) {
      let x = seed * 7919;
      const random = () => ((x = (x * 48271) % 2147483647) / 2147483647);
      const pick = <T,>(list: readonly T[]): T => list[Math.floor(random() * list.length)]!;
      const t = await oneTablet();
      t.desk.slow = () => pick([0, 0, 30, 400, 1500]);
      /** Taps by run, as the tablet knew it. */
      const taps: Record<string, number> = {};
      /** The highest count of each run that the page listed as not taken. */
      const listed: Record<string, number> = {};
      const history: At[] = [t.desk.now];
      let heard = 0;
      let starts = 0;
      let runs = 0;
      const log: string[] = [];
      const run = () => t.entry.match(KEY) && `${current().eventKey}|${current().startedAt}`;
      const current = (): At => {
        const m: any = t.entry.match(KEY);
        return { ...newestRun<any, any>(history[heard], m), eventKey: m.eventKey };
      };
      const move = (to: string) => {
        const { now } = t.desk;
        if (to === 'event') {
          t.desk.entry = null;
          starts = 0;
          t.to('loaded', null, 0, `${now.eventKey}x`);
        } else if (to === 'loaded') {
          t.desk.entry = null;
          t.to('loaded', null, now.startedSeq, now.eventKey);
        } else if (to === 'running' && now.state === 'loaded') t.to('running', new Date(Date.parse(T1) + (runs += 1) * 540_000).toISOString(), (starts += 1), now.eventKey);
        else t.to(to, now.startedAt, now.startedSeq, now.eventKey);
        history.push(t.desk.now);
      };
      const check = () => {
        for (const h of t.entry.held) {
          const at = `${h.item.startedAt}`;
          listed[at] = Math.max(listed[at] ?? 0, Number(h.item.values.a));
        }
        if (t.entry.match(KEY)) expect(t.count(), `seed ${seed}, shown for ${run()}: ${log.join(' ')}`).toBe(taps[run()!] ?? 0);
        for (const [k, n] of Object.entries(t.desk.saved)) expect(n, `seed ${seed}, saved for ${k}: ${log.join(' ')}`).toBeLessThanOrEqual(taps[k] ?? 0);
      };
      const hear = (to: number) => {
        heard = to;
        t.feed(history[heard]);
      };
      for (let i = 0; i < 50; i += 1) {
        const what = pick(['tap', 'tap', 'tap', 'wait', 'wait', 'feed', 'feed', 'poll', 'poll', 'move', 'link', 'reload']);
        log.push(what);
        if (what === 'tap' && ['running', 'aborted', 'scoring', 'underReview'].includes(t.state())) {
          const was = t.count();
          const k = run()!;
          t.tap();
          if (t.count() === was + 1) taps[k] = (taps[k] ?? 0) + 1;
        } else if (what === 'wait') await t.wait(pick([50, 300, 900, 2000]));
        else if (what === 'feed' && !t.desk.down) hear(Math.min(history.length - 1, heard + pick([0, 1, 9])));
        else if (what === 'poll') void t.entry.refresh();
        else if (what === 'move') {
          const to = pick(next[t.desk.now.state]!);
          log.push(to);
          move(to);
        } else if (what === 'link') t.desk.down = !t.desk.down;
        else if (what === 'reload' && random() < 0.3) {
          t.reload();
          hear(heard);
        }
        await t.wait(1);
        check();
      }
      // The link is back, the match is over, and the scorer presses DONE.
      t.desk.down = false;
      t.desk.slow = () => 0;
      if (['running', 'aborted'].includes(t.desk.now.state)) move('scoring');
      hear(history.length - 1);
      // What is still on its way ends first.
      await t.wait(5000);
      await t.entry.refresh();
      void t.entry.flush();
      await t.wait(5000);
      await t.entry.refresh();
      check();
      if (['scoring', 'underReview'].includes(t.desk.now.state)) {
        await t.entry.final(KEY, { a: 0 });
        expect(t.desk.entry?.flat.a, `seed ${seed}, DONE: ${log.join(' ')}`).toBe(taps[run()!] ?? 0);
      }
      for (const [k, n] of Object.entries(taps)) expect(Math.max(t.desk.saved[k] ?? 0, listed[k.split('|')[1]!] ?? 0), `seed ${seed}, lost for ${k}: ${log.join(' ')}`).toBe(n);
      vi.useRealTimers();
    }
  }, 60_000);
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
