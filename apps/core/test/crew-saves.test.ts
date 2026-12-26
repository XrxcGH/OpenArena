/**
 * The referee crew on a disk that stands still, refuses, or stops with the core in the middle of a save. A stop and an
 * EMERGENCY call act at once, nothing a tablet was told is lost, and nothing is there twice.
 */

import { cpSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { UnsavedFile } from '../src/unsaved.js';
import { CODE, Event, PIN, id, no, ok, root, useRoot } from './crew-event.js';
import { disk, until, useHeldDisk, wait, within } from './held-disk.js';

useRoot();
let undo: () => void;
beforeAll(() => {
  undo = useHeldDisk();
});
afterEach(() => disk.reset());
afterAll(() => undo());

const REFS = ['ref1', 'ref2', 'ref3', 'ref4'];
const EVERY_FILE = /[\\/]/;
const logFile = (name: string) => join(root, name, 'data', 'logs', `${encodeURIComponent('openarena:crew-shop')}.ndjson`);
const lines = (name: string) => readFileSync(logFile(name), 'utf8').trim().split('\n');

async function crewOf(e: Event, change?: () => Promise<unknown>): Promise<void> {
  await e.setUp('frc', 'frc-2026-rebuilt', 8, 6);
  await e.crew();
  await change?.();
  ok(await e.on('admin').post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
  for (const seat of [...REFS, 'redScorer', 'blueScorer']) await e.join(seat);
  await e.signIn('head', 'official');
  ok(await e.on('head').post('/api/head-referee/claim', { fieldId: '1', pin: PIN }));
}

/** What a power cut now would leave, as an event of its own with the same tablets. */
function cut(e: Event, name: string): Event {
  const left = new Event(name);
  mkdirSync(join(root, name));
  for (const part of ['data', 'machine']) cpSync(join(root, e.name, part), join(root, name, part), { recursive: true, filter: (f) => !/\.lock$/.test(f) });
  // The file with the stops goes by the folder of its event.
  const kept = (event: string) => new UnsavedFile(join(root, name, 'machine'), join(root, event, 'data')).file;
  if (existsSync(kept(e.name))) renameSync(kept(e.name), kept(name));
  left.skew = e.skew;
  for (const [who, d] of e.devices) for (const [k, v] of d.cookies) left.on(who).cookies.set(k, v);
  return left;
}

describe('a crew that writes every foul', () => {
  const e = new Event('saves');
  let order: string[];
  beforeAll(async () => {
    await crewOf(e);
    order = [...e.state.matches.order];
  }, 60_000);
  afterAll(() => e.core.close());

  /** Plays a match until the score is with the desk, with a yellow card that was read aloud. */
  const played = async (matchKey: string) => {
    await e.run(matchKey);
    await e.end(matchKey);
    await e.scorers(matchKey);
    await e.thumbs(matchKey);
    ok(await e.on('head').post('/api/card/give', { cardId: id('c'), version: 1, matchKey, side: 'red', team: e.sides(matchKey).red[0], card: 'yellow', rule: 'G417', matchClock: 36 }));
    const fingerprint = await e.submit(matchKey);
    ok(await e.on('desk').post('/api/review/announced', { matchKey, fingerprint }));
    return { matchKey, fingerprint };
  };
  const result = (of: Event, matchKey: string) => {
    const { eventId: _id, ...score } = of.state.scoring.results[matchKey]! as unknown as Record<string, unknown>;
    return { state: of.state.matches.byKey[matchKey]!.state, sides: score.sides, placed: of.state.crew!.placed, moveDue: of.state.crew!.moveDue, ranks: of.state.rankings, cards: of.core.log.events.filter((x) => x.type === 'card.issued').map((x) => (x.data as { team: string }).team) };
  };

  it('finishes a POST SCORE that the power cut at any line, with one more press', async () => {
    ok(await e.on('head').post('/api/crew/rotation', { fieldId: '1', qualification: 1, playoff: 1 }));
    const press = await played(order[0]!);
    const before = lines(e.name).length;
    const pieces = cut(e, 'post-base');
    ok(await e.on('desk').post('/api/review/post', press));
    const after = lines(e.name);
    const steps = after.slice(before).map((l) => JSON.parse(l).type as string);
    expect(steps).toEqual(expect.arrayContaining(['score.final', 'match.committed', 'match.posted', 'card.issued', 'desk.crew.placed']));
    const want = result(e, press.matchKey);
    for (let kept = 0; kept <= steps.length; kept += 1) {
      const say = `the power went after ${kept} of ${steps.join(', ')}`;
      const left = cut(pieces, `post-${kept}`);
      const missing = steps.slice(kept).filter((t) => t !== 'desk.backup.written' && t !== 'score.realtime');
      writeFileSync(logFile(left.name), `${after.slice(0, before + kept).join('\n')}\n`);
      await left.open('frc', 'crew-shop');
      try {
        if (left.state.matches.byKey[press.matchKey]!.state === 'committed') expect(ok(await left.foul('ref1', press.matchKey, 'red', 'major')).late, say).toBe('afterPost');
        const again = await left.on('desk').post('/api/review/post', press);
        if (missing.length > 0) expect(again.status, `${say}: ${JSON.stringify(again.body)}`).toBe(200);
        else no(again, 'posted');
        const got = result(left, press.matchKey);
        expect(got.cards, say).toEqual(want.cards);
        expect({ ...got, ranks: null }, say).toEqual({ ...want, ranks: null });
        left.sound();
      } finally {
        await left.core.close();
      }
    }
  }, 120_000);

  it('posts once when the desk presses twice on a slow disk', async () => {
    const press = await played(order[1]!);
    const cards = () => e.core.log.events.filter((x) => x.type === 'card.issued').length;
    const had = cards();
    disk.hold = true;
    const first = e.on('desk').post('/api/review/post', press);
    await until(() => e.state.matches.byKey[press.matchKey]!.state === 'posted');
    const second = e.on('desk').post('/api/review/post', press);
    expect(await within(Promise.race([first, second]), 300)).toBe('pending');
    expect((await e.public()).state.matches.byKey[press.matchKey].state).not.toBe('posted');
    disk.release();
    ok(await first);
    no(await second, 'posted');
    expect(cards()).toBe(had + 1);
    e.sound();
  });

  it.each([1000, 12_000])('stops a match and takes an EMERGENCY call at once while each save takes %i ms', async (ms) => {
    const matchKey = order[ms === 1000 ? 2 : 3]!;
    await e.run(matchKey);
    disk.only = EVERY_FILE;
    disk.hold = true;
    const from = performance.now();
    const foul = e.foul('ref1', matchKey, 'red', 'minor');
    await wait(50);
    const timed = async <T>(p: Promise<T>): Promise<{ r: T; took: number }> => {
      const at = performance.now();
      return { r: await p, took: performance.now() - at };
    };
    const [call, stop] = [timed(e.on('ref2').post('/api/emergency/call', { callId: `call-fixture-${ms}`, agoMs: 0 })), timed(e.on('head').post('/api/match/abort', {}))];
    await until(async () => (await e.public()).state.matches.byKey[matchKey].state === 'aborted', 300);
    expect(ok(await e.on('desk').get('/api/emergency/calls')).calls).toMatchObject([{ callId: `call-fixture-${ms}` }]);
    for (const { r, took } of [await call, await stop]) {
      expect(took).toBeLessThan(900);
      expect(ok(r).saved).toBe(false);
    }
    const again = await timed(e.on('desk').post('/api/robot/stop-all', {}));
    expect(again.took).toBeLessThan(900);
    expect(again.r.body.saved).toBe(false);
    // The foul is not saved, so its tablet still waits. Reads go on meanwhile, and nothing holds up the core.
    expect(await within(foul, 1)).toBe('pending');
    while (performance.now() - from < ms) {
      const read = await timed(e.on('desk').get(`/api/match/console?match=${matchKey}`));
      expect(read.r.status).toBe(200);
      expect(read.took).toBeLessThan(500);
      await wait(100);
    }
    expect(disk.stood).toEqual([]);
    disk.reset();
    ok(await foul);
    await e.core.saved();
    await until(() => e.core.log.held.length === 0);
    const left = cut(e, `stopped-${ms}`);
    await left.open('frc', 'crew-shop');
    expect(left.state.matches.byKey[matchKey]).toMatchObject({ state: 'aborted', stopped: { role: 'headReferee' } });
    expect(left.state.calls!.filter((x) => x.answeredAt === null)).toMatchObject([{ callId: `call-fixture-${ms}` }]);
    expect(left.state.crew!.matches[matchKey]!.fouls).toHaveLength(1);
    await left.core.close();
    ok(await e.on('desk').post('/api/emergency/answer', { callId: `call-fixture-${ms}` }));
    ok(await e.on('head').post('/api/match/replay', { matchKey, cause: 'notSafe' }));
  }, 40_000);

  it('still has a STOP and a call that only the file beside the settings has when the power goes', async () => {
    const matchKey = order[4]!;
    await e.run(matchKey);
    disk.hold = true; // The log alone.
    const foul = e.foul('ref1', matchKey, 'red', 'minor');
    expect(ok(await e.on('ref2').post('/api/emergency/call', { callId: 'call-fixture-kept', agoMs: 0 })).saved).toBe(false);
    expect(ok(await e.on('head').post('/api/match/abort', {})).saved).toBe(false);
    await until(() => !e.core.restartLoses());
    const left = cut(e, 'kept');
    disk.release();
    ok(await foul);
    await left.open('frc', 'crew-shop');
    expect(left.state.matches.byKey[matchKey]!.state).toBe('aborted');
    expect(left.state.calls).toEqual(expect.arrayContaining([expect.objectContaining({ callId: 'call-fixture-kept', answeredAt: null })]));
    await left.core.close();
    ok(await e.on('head').post('/api/match/replay', { matchKey, cause: 'notSafe' }));
  });

  it('keeps a call that the disk refuses, and the tablet may send it again', async () => {
    disk.refuse = () => true;
    const send = () => e.on('ref3').post('/api/emergency/call', { callId: 'call-fixture-full', agoMs: 0 });
    expect(ok(await send()).saved).toBe(false);
    expect(ok(await send()).saved).toBe(false);
    disk.reset();
    await until(async () => ok(await send()).saved === undefined, 8000);
    expect(e.core.log.events.filter((x) => x.type === 'desk.emergency.called' && (x.data as { callId: string }).callId === 'call-fixture-full')).toHaveLength(1);
  }, 20_000);

  it('has the old names and join links when the disk refuses new ones', async () => {
    const seat = async () => ok(await e.on('admin').get('/api/crew')).fields[0].seats.find((s: any) => s.seatId === 'ref1');
    await e.crew(undefined, { ref1: 'Old Name' });
    disk.only = /crew-names/;
    disk.refuse = () => true;
    const setup = e.state.crew!.setup;
    expect((await e.on('admin').post('/api/crew/setup', { setup, names: { ref1: 'New Name' } })).status).toBe(500);
    expect((await seat()).name).toBe('Old Name');
    disk.refuse = null;
    disk.hold = true;
    const later = e.on('admin').post('/api/crew/setup', { setup, names: { ref1: 'New Name' } });
    expect(await within(later, 200)).toBe('pending');
    expect((await seat()).name).toBe('Old Name');
    disk.release();
    ok(await later);
    expect((await seat()).name).toBe('New Name');

    ok(await e.on('desk').post('/api/crew/free', { seatId: 'ref1' }));
    const link = async () => (await e.on('admin').post('/api/crew/link', { seatId: 'ref1' }));
    const first = ok(await link()).path.split('#join=')[1];
    disk.only = /crew-join/;
    disk.refuse = () => true;
    expect((await link()).status).toBe(500);
    disk.reset();
    ok(await e.on('ref1').post('/api/crew/join', { token: first }));
    expect(disk.stood).toEqual([]);
  });

  it('leaves a referee tablet at its place when the disk refuses that it becomes the head referee', async () => {
    await e.signIn('ref4', 'official');
    disk.refuse = () => true;
    expect((await e.on('ref4').post('/api/head-referee/claim', { fieldId: '1', pin: PIN, takeOver: true })).status).toBe(500);
    disk.reset();
    expect(ok(await e.on('ref4').get('/api/referee/context')).you).not.toBeNull();
    expect(ok(await e.on('head').get('/api/crew')).fields[0].head.holder).toBe('you');
  });
});

describe('a crew that only counts', () => {
  const e = new Event('saves-count');
  const COUNTS = /foul-counts/;
  let matchKey: string;
  beforeAll(async () => {
    await crewOf(e, async () => ok(await e.on('admin').post('/api/event/rules', { changes: [{ key: 'crew.foulRecord', value: 'countOnly' }] })));
    matchKey = e.state.matches.order[0]!;
    await e.run(matchKey);
  }, 60_000);
  afterAll(() => e.core.close());
  const tap = (who: string, tapId = id('t')) => e.on(who).post('/api/foul/count', { tap: tapId, matchKey, startedAt: e.startedAt(matchKey), side: 'red', kind: 'minor', by: 1 });
  const total = async () => (await e.review()).count.total.red.minor;

  it('counts a tap that the disk refused once, when the tablet sends it again', async () => {
    const first = id('t');
    disk.only = COUNTS;
    disk.refuse = () => true;
    expect((await tap('ref1', first)).status).toBe(500);
    expect(await total()).toBe(0);
    disk.reset();
    ok(await tap('ref1', first));
    ok(await tap('ref1', first));
    expect(await total()).toBe(1);
  });

  it('answers a tap, and the same tap again, once the count is saved', async () => {
    const twice = id('t');
    disk.only = COUNTS;
    disk.hold = true;
    const waits = [tap('ref1', twice), tap('ref1', twice), tap('ref2')];
    expect(await within(Promise.race(waits), 300)).toBe('pending');
    expect(await total()).toBe(1);
    expect(disk.stood).toEqual([]);
    const left = cut(e, 'tap-cut');
    disk.release();
    for (const r of await Promise.all(waits)) ok(r);
    expect(await total()).toBe(3);
    // No tablet was told, so after a power cut each sends its tap again.
    await left.open('frc', 'crew-shop');
    const again = (who: string, t: string) => left.on(who).post('/api/foul/count', { tap: t, matchKey, startedAt: left.startedAt(matchKey), side: 'red', kind: 'minor', by: 1 });
    ok(await again('ref1', twice));
    expect((await left.review()).count.total.red.minor).toBe(2);
    await left.core.close();
  });

  it('loses no tap when the disk refuses the Submit, or the READY that a tap takes back', async () => {
    await e.end(matchKey);
    await e.scorers(matchKey);
    const crew = e.state.crew!.matches[matchKey]!;
    for (const p of ['blueNear', 'redNear']) ok(await e.score(crew.places[p]!, matchKey, p));
    const calls: Record<string, number> = { ref1: 2, ref2: 1 };
    for (const who of REFS) ok(await e.vote(who, matchKey, 'ready', { calls: calls[who] ?? 0 }));
    const { fingerprint } = (await e.review()).submit;
    const submit = () => e.on('head').post('/api/review/submit', { matchKey, fingerprint, allSeen: true });
    disk.refuse = () => true;
    expect((await submit()).status).toBe(500);
    disk.reset();
    expect((await e.review()).count).toMatchObject({ total: { red: { minor: 3 } } });
    expect((await e.review()).count.tablets).toHaveLength(2);

    const late = id('t');
    disk.refuse = () => true;
    expect((await tap('ref1', late)).status).toBe(500);
    disk.reset();
    const vote = async () => (await e.review()).people.find((p: any) => p.refereeId === 'ref1').vote;
    expect([await total(), await vote()]).toEqual([3, 'ready']);
    ok(await tap('ref1', late));
    expect([await total(), await vote()]).toEqual([4, 'waiting']);
    ok(await e.vote('ref1', matchKey, 'ready', { calls: 3 }));
    await e.submit(matchKey);
    expect((await e.review()).count).toMatchObject({ tablets: [], agrees: true, total: { red: { minor: 4 } } });
    await e.core.close();
    await e.open('frc', 'crew-shop');
    expect(await total()).toBe(4);
    await e.post(matchKey);
    e.sound();
  });
});
