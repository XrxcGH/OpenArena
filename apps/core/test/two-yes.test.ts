/**
 * The step that needs the event lead and the head referee: counting the ranking points again, and results that are
 * lost for good. Real cores, one device for each person.
 */

import { request } from 'node:http';
import { request as secure } from 'node:https';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { YES_LIVE_MS, blankEvent, selectionView, type AgreeView, type LogDamage } from '@openarena/domain';
import type { EnvelopeInput } from '@openarena/event-log';
import type { RunningCore } from '../src/core.js';
import { openCore } from '../src/open.js';
import { Device } from './device.js';
import { CODE, Event, PIN, no, ok, root, useRoot } from './crew-event.js';
import { disk, until, untilFile, useHeldDisk } from './held-disk.js';
import { everyoneHere } from './roll-call.js';

let undo: () => void;
beforeAll(() => {
  undo = useHeldDisk();
});
afterEach(() => disk.reset());
afterAll(() => undo());

/** The disk takes nothing for the log until it is called back. Stop All and the emergency have their own way. */
function fullDisk(): () => void {
  disk.refuse = () => true;
  return () => disk.reset();
}

const agree = async (d: Device): Promise<AgreeView> => ok(await d.get('/api/agree'));
const lead = (d: Device, q: object, more: object = {}) => d.post('/api/agree/yes', { ...q, who: 'eventLead', adminCode: CODE, ...more });
const headPin = (d: Device, q: object, more: object = {}) => d.post('/api/agree/yes', { ...q, who: 'headReferee', pin: PIN, ...more });
const headTap = (d: Device, q: object) => d.post('/api/agree/yes', { ...q, who: 'headReferee' });

describe('results that are lost for good', () => {
  const KEY = 'shop-a';
  const base = { program: 'ftc', eventKey: KEY, source: 'openarena', confidence: 'authoritative', visibility: 'public' } as const;
  let dir: string;
  let core: RunningCore | null = null;
  let skew = 0;
  let desk: Device;
  const boot = async (lan = false) => {
    core = await openCore(
      { dataDir: join(dir, 'unused'), settingsDir: join(dir, 'machine'), eventsDir: join(dir, 'events'), pinned: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'unconfigured', program: 'ftc', version: 'test', lan },
      { saveRetryMs: 50, robotManualLoop: true, now: () => new Date(Date.now() + skew), lanHooks: { interfaces: () => [{ name: 'test', address: '127.0.0.2', looksLikeField: false }], teamTools: () => [] } },
    );
  };
  const stop = async () => {
    await core?.close(undefined, { operator: true });
    core = null;
  };
  const damage = async () => (await desk.get('/api/desk')).body.health.logDamage as LogDamage[];
  const question = async () => {
    const q = (await agree(desk)).questions.find((x) => x.kind === 'lostResults')!;
    return { kind: q.kind, id: q.id };
  };
  const play = (n: number) => {
    const put = (type: string, data: object) => core!.append({ ...base, type, data: { matchKey: `Q${n}`, ...data } } as EnvelopeInput);
    put('match.scheduled', { level: 'qualification', number: n, fieldId: 'f1', scheduledStart: '2027-01-16T09:00:00.000-06:00', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99903'] }] });
    put('match.loaded', { fieldId: 'f1', sides: [], isReplay: false });
    put('match.started', { fieldId: 'f1' });
    put('match.ended', {});
    put('score.review.started', { reviewerRole: 'official' });
    put('match.committed', {});
    put('match.posted', {});
  };

  beforeEach(async () => {
    skew = 0;
    dir = mkdtempSync(join(tmpdir(), 'openarena-two-yes-'));
    const event = join(dir, 'events', 'default');
    mkdirSync(event, { recursive: true });
    writeFileSync(join(event, 'event.json'), JSON.stringify({ ...blankEvent(), eventKey: KEY, name: 'Shop A', shortName: 'A', startDate: '2027-01-16', endDate: '2027-01-16', timeZone: 'America/Chicago', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', fieldSystemMode: 'allInOne', wizardCompletedAt: '2026-12-20T12:00:00.000Z' }));
    await boot();
    desk = new Device(() => `http://127.0.0.1:${core!.port}`);
    ok(await desk.post('/api/wizard/admin-code', { code: CODE, confirm: CODE }));
    ok(await desk.post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    for (const n of [1, 2, 3, 4]) play(n);
    ok(await desk.post('/api/backup/now'));
    await stop();
    // The end of the log is gone from match 3 on.
    const file = join(event, 'logs', readdirSync(join(event, 'logs')).find((f) => f.endsWith('.ndjson') && f.includes(KEY))!);
    const lines = readFileSync(file, 'utf8').split('\n');
    const at = lines.findIndex((l) => l.includes('"type":"match.scheduled"') && l.includes('"Q3"'));
    truncateSync(file, Buffer.byteLength(lines.slice(0, at).join('\n')) + 1);
    await boot();
    expect(await damage()).toMatchObject([{ missingMatches: ['Q3', 'Q4'] }]);
  }, 60_000);
  afterEach(async () => {
    await stop();
    rmSync(dir, { recursive: true, force: true });
  });

  it('nobody confirms alone, whatever they are signed in as', async () => {
    expect((await desk.post('/api/log/loss', { action: 'lost' })).status).toBe(409);
    const q = await question();
    expect((await lead(desk, q, { adminCode: 'wrong-code' })).status).toBe(403);
    expect((await lead(desk, q, { adminCode: undefined })).status).toBe(403);
    expect((await headTap(desk, q)).status).toBe(403);
    expect((await agree(desk)).questions[0]!.yes).toEqual({});
    expect(ok(await lead(desk, q))).toMatchObject({ decided: false });
    // The same person again, with the same code.
    expect(ok(await lead(desk, q))).toMatchObject({ decided: false });
    expect((await headPin(desk, q, { pin: '11111' })).status).toBe(403);
    expect((await headPin(desk, q, { pin: CODE })).status).toBe(403);
    expect((await damage())[0]!.confirmedLost).toBeUndefined();
    // The way through the desk with both codes, for a tablet that is away.
    expect(ok(await headPin(desk, q))).toMatchObject({ decided: true, says: 'Q3 and Q4 are on record as lost.' });
    expect(await damage()).toMatchObject([{ confirmedLost: true }]);
    expect((await agree(desk)).questions).toEqual([]);
    const text = JSON.stringify(core!.log.events);
    expect(text).not.toContain(CODE);
    expect(text).not.toContain(PIN);
    await stop();
    await boot();
    expect(await damage()).toMatchObject([{ confirmedLost: true }]);
  }, 60_000);

  it('keeps the first yes over a restart, and lets it go after half an hour', async () => {
    const q = await question();
    ok(await headPin(desk, q));
    await stop();
    await boot();
    expect((await agree(desk)).questions[0]).toMatchObject({ id: q.id, yes: { headReferee: { how: 'pin' } } });
    skew = YES_LIVE_MS + 1000;
    expect((await agree(desk)).questions[0]!.yes).toEqual({});
    expect(ok(await lead(desk, q))).toMatchObject({ decided: false });
    expect(ok(await headPin(desk, q))).toMatchObject({ decided: true });
  }, 60_000);

  /** A tablet: a browser with an address of its own. */
  const tablet = (localAddress: string, lanPort?: number) => {
    let cookie = '';
    return (path: string, data: object) =>
      new Promise<{ status: number; body: any }>((done, no) => {
        const text = JSON.stringify(data);
        const req = (lanPort ? secure : request)({ host: lanPort ? '127.0.0.2' : '127.0.0.1', port: lanPort ?? core!.port, rejectUnauthorized: false, path, method: 'POST', localAddress, headers: { cookie, 'content-type': 'application/json', 'content-length': text.length } }, (res) => {
          cookie = (res.headers['set-cookie'] ?? []).map((c) => c.split(';')[0]).join('; ') || cookie;
          let got = '';
          res.on('data', (x) => (got += x)).on('end', () => done({ status: res.statusCode!, body: JSON.parse(got) }));
        });
        req.on('error', no).end(text);
      });
  };
  const newPin = (pin: string) => desk.post('/api/crew/pin', { pin, confirm: pin, code: CODE });

  it('one person with only the admin code never gives both yeses by setting a new PIN in between', async () => {
    const q = await question();
    ok(await lead(desk, q));
    ok(await newPin('75924'));
    // The yes from before the change is gone, and the PIN counts from no browser of this computer.
    expect((await agree(desk)).questions[0]!.yes).toEqual({});
    ok(await lead(desk, q));
    no(await headPin(desk, q, { pin: '75924' }), 'pinChanged');
    no(await headPin(new Device(() => `http://127.0.0.1:${core!.port}`), q, { pin: '75924' }), 'pinChanged');
    // Not after a restart either.
    await stop();
    await boot();
    no(await headPin(desk, q, { pin: '75924' }), 'pinChanged');
    expect((await damage())[0]!.confirmedLost).toBeUndefined();
    // The head referee types the new PIN on a device of their own.
    const post = tablet('127.0.0.2');
    ok(await post('/api/session/sign-in', { role: 'official', code: CODE }));
    expect(ok(await post('/api/agree/yes', { ...q, who: 'headReferee', pin: '75924' }))).toMatchObject({ decided: true });
  }, 60_000);

  it('the browser of this computer stays barred when it opens the network address', async () => {
    ok(await desk.post('/api/settings/network', { bindings: [{ address: '127.0.0.2', category: 'production' }] }));
    await stop();
    await boot(true);
    const lanPort = Number(new URL(core!.lan().endpoints[0]!.url).port);
    const q = await question();
    ok(await newPin('75924'));
    ok(await lead(desk, q));
    const here = tablet('127.0.0.2', lanPort);
    ok(await here('/api/session/sign-in', { role: 'official', code: CODE }));
    no(await here('/api/agree/yes', { ...q, who: 'headReferee', pin: '75924' }), 'pinChanged');
    const away = tablet('127.0.0.3', lanPort);
    ok(await away('/api/session/sign-in', { role: 'official', code: CODE }));
    expect(ok(await away('/api/agree/yes', { ...q, who: 'headReferee', pin: '75924' }))).toMatchObject({ decided: true });
  }, 60_000);

  it('a PIN set before the first yes bars the device as long, and no longer than a yes lives', async () => {
    ok(await newPin('75924'));
    const q = await question();
    no(await headPin(desk, q, { pin: '75924' }), 'pinChanged');
    skew = YES_LIVE_MS + 1000;
    ok(await lead(desk, q));
    expect(ok(await headPin(desk, q, { pin: '75924' }))).toMatchObject({ decided: true });
  }, 60_000);

  it('does not count a yes to another list of results', async () => {
    const q = await question();
    ok(await lead(desk, q));
    play(3);
    expect(no(await headPin(desk, q), 'changed').ok).toBe(false);
    const now = await question();
    expect(now.id).not.toBe(q.id);
    expect(ok(await headPin(desk, now))).toMatchObject({ decided: false });
    // A no takes the yes back.
    ok(await desk.post('/api/agree/no', now));
    expect(await agree(desk)).toMatchObject({ questions: [{ yes: {} }], no: { lostResults: { who: 'desk' } } });
    expect((await damage())[0]!.confirmedLost).toBeUndefined();
  }, 60_000);

  it('stays open when the disk is full at the second yes, and Stop All and the emergency work', async () => {
    const q = await question();
    ok(await lead(desk, q));
    const free = fullDisk();
    expect((await headPin(desk, q)).status).toBe(500);
    expect((await damage())[0]!.confirmedLost).toBeUndefined();
    expect((await agree(desk)).questions[0]!.yes).toHaveProperty('eventLead');
    expect((await desk.post('/api/robot/stop-all')).status).toBeLessThan(300);
    ok(await desk.post('/api/emergency/raise', { confirm: true, kind: 'medical' }));
    free();
    // A stop that is still being refused would take the next yes with it: see the test below.
    await until(() => core!.log.held.length === 0);
    // While the decision waits for the disk, no page says so, and nobody decides it twice.
    disk.hold = true;
    const second = headPin(desk, q);
    await until(() => core!.log.waiting.some((e) => (e.data as { action?: string }).action === 'lost'));
    expect((await damage())[0]!.confirmedLost).toBeUndefined();
    const again = headPin(desk, q);
    disk.release();
    expect(ok(await second)).toMatchObject({ decided: true });
    expect((await again).body.says).toBe('No results are missing any more.');
    expect(await damage()).toMatchObject([{ confirmedLost: true }]);
  }, 60_000);

  it('says so when a yes comes in while the disk still refuses a stop, and takes the same yes again', async () => {
    const q = await question();
    ok(await lead(desk, q));
    // The write is refused, and taking it back out of the file stands still.
    disk.refuse = () => (disk.hold = true);
    ok(await desk.post('/api/emergency/raise', { confirm: true, kind: 'medical' }));
    expect(disk.hold).toBe(true);
    // The disk has room again.
    disk.refuse = null;
    const refused = headPin(desk, q);
    await until(() => core!.log.waiting.some((e) => (e.data as { action?: string }).action === 'lost'));
    expect(core!.log.held.map((e) => e.type)).toEqual(['emergency.raised']);
    disk.release();
    expect(await refused).toMatchObject({ status: 500, body: { ok: false, code: 'diskRefused', problems: [expect.stringContaining('could not save this to the event log')] } });
    expect((await damage())[0]!.confirmedLost).toBeUndefined();
    expect((await agree(desk)).questions[0]!.yes).toHaveProperty('eventLead');
    await until(() => core!.log.held.length === 0);
    expect(core!.state().alerts.emergency).toMatchObject({ kind: 'medical' });
    expect(ok(await headPin(desk, q))).toMatchObject({ decided: true });
    expect(await damage()).toMatchObject([{ confirmedLost: true }]);
    const saved = readFileSync(core!.log.file, 'utf8').trim().split('\n').map((line) => JSON.parse(line));
    expect(saved.filter((e) => e.type === 'emergency.raised')).toHaveLength(1);
    expect(saved.filter((e) => e.data.action === 'lost')).toHaveLength(1);
    expect(saved.map((e) => e.seq)).toEqual(saved.map((_, i) => saved[0].seq + i));
  }, 60_000);
});

describe('counting the ranking again', () => {
  useRoot();
  const e = new Event('again');
  let order: string[];
  const goal = { kind: 'recount', change: { key: 'goal.energized', value: 100 }, reason: 'The goal was typed as 60' };
  const level = { kind: 'recount', change: { key: 'event.tier', value: 'districtChampionship' }, reason: 'This is a district championship' };
  const points = (k: string) => e.state.scoring.results[k]!.sides.map((s) => s.rankingPoints);
  const play = async (matchKey: string, red: object = {}, blue: object = {}) => {
    await e.run(matchKey);
    await e.end(matchKey);
    await e.scorers(matchKey, red as Record<string, unknown>, blue as Record<string, unknown>);
    await e.thumbs(matchKey);
    await e.submit(matchKey);
    await e.post(matchKey);
  };
  const reopen = async () => {
    await e.core.close();
    await e.open('frc', 'crew-shop');
  };
  const pending = async (d = e.on('desk')) => {
    const q = (await agree(d)).questions.find((x) => x.kind === 'recount');
    return q && { kind: q.kind, id: q.id };
  };

  beforeAll(async () => {
    await e.setUp('frc', 'frc-2026-rebuilt', 8, 6);
    await e.crew();
    order = [...e.state.matches.order];
    const admin = e.on('admin');
    ok(await admin.post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    ok(await admin.post('/api/event/rules', { changes: [{ key: 'goal.energized', value: 60 }] }));
    for (const seat of ['ref1', 'ref2', 'ref3', 'ref4', 'redScorer', 'blueScorer']) await e.join(seat);
    await e.signIn('head', 'official');
    ok(await e.on('head').post('/api/head-referee/claim', { fieldId: '1', pin: PIN }));
  }, 60_000);
  afterAll(() => e.core.close());

  it('waits for the first result: before it, Fix a mistake does this', async () => {
    expect(ok(await e.on('desk').get('/api/recount'))).toMatchObject({ choices: [], behind: false });
    expect((await lead(e.on('desk'), goal)).status).toBe(409);
  });

  it('goes only to the official number, and never while a match runs', async () => {
    // 70 FUEL reach the lowered goal of 60, not the official 100. Both sides win nothing else.
    await play(order[0]!, { 's.red.teleopFuel': 70 }, { 's.blue.teleopFuel': 5 });
    await play(order[1]!, { 's.red.teleopFuel': 10 }, { 's.blue.teleopFuel': 120 });
    expect(points(order[0]!)).toEqual([{ win: 3, energized: 1 }, {}]);
    const { choices } = ok(await e.on('desk').get('/api/recount'));
    expect(choices.map((c: { key: string; value: unknown }) => [c.key, c.value])).toEqual([['event.tier', 'districtChampionship'], ['event.tier', 'firstChampionship'], ['goal.energized', 100]]);
    expect(choices[2]).toMatchObject({ counted: 2, changed: 1 });
    for (const change of [{ key: 'goal.energized', value: 80 }, { key: 'points.teleopFuel', value: 1 }, { key: 'goal.traversal', value: 50 }]) {
      expect((await lead(e.on('desk'), { ...goal, change })).status, change.key).toBe(409);
    }
    expect((await lead(e.on('desk'), { ...goal, reason: ' ' })).status).toBe(422);
    // The settings page keeps its lock.
    expect((await e.on('admin').post('/api/event/rules', { changes: [{ key: 'goal.energized', value: 100 }] })).body.says).toContain('LOCKED SINCE THE FIRST RESULT WAS SAVED');

    ok(await lead(e.on('desk'), goal));
    await e.run(order[2]!);
    const q = (await pending())!;
    expect((await headTap(e.on('head'), q)).body.says).toContain('is running');
    await e.end(order[2]!);
    expect(points(order[0]!)[0]).toHaveProperty('energized');
    ok(await e.on('desk').post('/api/agree/no', q));
    await e.scorers(order[2]!);
    await e.thumbs(order[2]!);
    await e.submit(order[2]!);
    await e.post(order[2]!);
  }, 60_000);

  it('takes a tap only from the tablet of the head referee, and never both yeses from one device', async () => {
    const head = e.on('head');
    ok(await lead(head, goal));
    const q = (await pending())!;
    expect((await headTap(e.on('desk'), q)).status).toBe(403);
    expect((await headTap(e.on('ref1'), q)).status).toBeGreaterThan(400);
    no(await headTap(head, q), 'sameDevice');
    expect(e.state.scoring.recounts).toBeUndefined();
    ok(await head.post('/api/agree/no', q));
    expect(await pending()).toBeUndefined();
    expect(await agree(e.on('desk'))).toMatchObject({ tablet: 'here', no: { recount: { who: 'headReferee' } } });
  }, 60_000);

  it('counts every match again as one line, and leaves scores and winners as they were', async () => {
    ok(await lead(e.on('desk'), goal));
    await reopen();
    const q = (await pending(e.on('head')))!;
    // A disk that is full at the second yes changes nothing.
    const before = JSON.stringify([e.state.scoring.results, e.state.rankings, e.state.event]);
    const free = fullDisk();
    expect((await headTap(e.on('head'), q)).status).toBe(500);
    free();
    expect(JSON.stringify([e.state.scoring.results, e.state.rankings, e.state.event])).toBe(before);
    const scores = () => Object.values(e.state.scoring.results).map((r) => [r.result, r.outcome, r.sides.map((s) => [s.id, s.score])]);
    const played = scores();
    const last = e.core.log.lastSeq;
    expect(ok(await headTap(e.on('head'), q))).toMatchObject({ decided: true, says: 'The ranking points are counted again.' });
    expect(e.types(last).filter((t) => ['desk.settings.applied', 'rankings.updated', 'score.corrected', 'score.final'].includes(t))).toEqual(['desk.settings.applied', 'rankings.updated']);
    expect(points(order[0]!)).toEqual([{ win: 3 }, {}]);
    expect(points(order[1]!)[1]).toEqual({ win: 3, energized: 1 });
    expect(scores()).toEqual(played);
    // The rows of the new ranking are what a fresh count gives.
    expect(e.state.rankings.standings!.rows).toEqual(e.core.engine.standings().rows);
    expect(e.state.event.rules ?? {}).not.toHaveProperty('goal.energized');
    // The old points stay in the line of the match, and both yeses are on record.
    const log = [...e.core.log.previous, ...e.core.log.events];
    expect(JSON.stringify(log.find((x) => x.type === 'score.final' && x.matchKey === order[0]))).toContain('"energized":1');
    expect(log.filter((x) => x.type === 'desk.settings.applied').at(-1)).toMatchObject({ visibility: 'private', data: { recount: { yes: { eventLead: { how: 'adminCode' }, headReferee: { how: 'tablet' } } }, reason: goal.reason } });
    expect(JSON.stringify(log)).not.toContain(CODE);
    e.sound();
    // The next match is counted by the new number.
    await play(order[3]!, { 's.red.teleopFuel': 80 });
    expect(points(order[3]!)[0]).toEqual({ win: 3 });
    e.sound();
  }, 60_000);

  it('tells the teams, once the desk says so', async () => {
    const desk = e.on('desk');
    expect(e.state.scoring.recounts!.at(-1)!.told).toBeUndefined();
    ok(await desk.post('/api/recount/told', { screens: true }));
    expect(e.state.scoring.recounts!.at(-1)!.told).toBe(true);
    expect((await e.public()).text).toContain('Ranking points were counted again.');
    e.sound();
  });

  it('corrects the event level, also when the core stops right after the decision', async () => {
    ok(await lead(e.on('desk'), level));
    const q = (await pending())!;
    ok(await headPin(e.on('desk'), q));
    // 120 FUEL are below the 240 of a district championship.
    expect(points(order[1]!)[1]).toEqual({ win: 3 });
    expect(e.state.event.settings!.eventTier).toBe('districtChampionship');
    // Only the line of the recount got to the disk, and event.json still has the old level. The log's one counts.
    const file = readdirSync(root, { recursive: true, encoding: 'utf8' }).find((f) => f.includes('again') && f.endsWith('event.json'))!;
    await e.core.close();
    const saved = JSON.parse(readFileSync(join(root, file), 'utf8'));
    writeFileSync(join(root, file), JSON.stringify({ ...saved, eventTier: 'standard' }));
    const log = e.core.log.file;
    const lines = readFileSync(log, 'utf8').split('\n');
    writeFileSync(log, `${lines.slice(0, lines.map((l) => l.includes('"type":"desk.settings.applied"')).lastIndexOf(true) + 1).join('\n')}\n`);
    await e.open('frc', 'crew-shop');
    expect(e.state.event.settings!.eventTier).toBe('districtChampionship');
    await untilFile(() => JSON.parse(readFileSync(join(root, file), 'utf8')).eventTier === 'districtChampionship');
    expect(ok(await e.on('desk').get('/api/recount')).behind).toBe(false);
    expect(e.state.rankings.standings!.rows).toEqual(e.core.engine.standings().rows);
    e.sound();
  }, 60_000);

  it('takes a yes back when a score is corrected after it', async () => {
    const back = { kind: 'recount', change: { key: 'event.tier', value: 'standard' }, reason: 'It was right before' };
    ok(await lead(e.on('desk'), back));
    const q = (await pending())!;
    ok(await e.on('head').post('/api/correction', { matchKey: order[1]!, values: { 's.blue.teleopFuel': 90 }, reason: 'Video showed less.', confirm: true }));
    expect(await pending()).toBeUndefined();
    no(await headTap(e.on('head'), q), 'changed');
    expect(e.state.event.settings!.eventTier).toBe('districtChampionship');
  }, 60_000);

  it('takes a yes back when a new result moves other teams than the ones that were read', async () => {
    const back = { kind: 'recount', change: { key: 'event.tier', value: 'standard' }, reason: 'It was right before' };
    const moves = async () => ok(await e.on('desk').get('/api/recount')).choices.find((c: { value: unknown }) => c.value === 'standard').moves;
    const read = await moves();
    ok(await lead(e.on('desk'), back));
    const q = (await pending())!;
    await play(order.at(-1)!, { 's.red.teleopFuel': 150 }, { 's.blue.teleopFuel': 160 });
    expect(await moves()).not.toEqual(read);
    expect(await pending()).toBeUndefined();
    no(await headTap(e.on('head'), q), 'changed');
    expect(e.state.event.settings!.eventTier).toBe('districtChampionship');
  }, 60_000);
  it('keeps the first PIN of an event with the desk: the head referee types an own one there, and it counts', async () => {
    const plain = new Event('first-pin');
    await plain.setUp('frc', 'frc-2026-rebuilt', 8, 6);
    ok(await plain.on('admin').post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    const line = plain.core.log.events.find((x) => (x.data as { section?: string }).section === 'crewPin')!;
    expect(line.data).toMatchObject({ replaced: false });
    expect(JSON.stringify(line)).not.toContain(PIN);
    // There is nothing to count yet, but the PIN itself is taken.
    expect((await headPin(plain.on('admin'), goal)).body.code).not.toBe('pinChanged');
    await plain.core.close();
  }, 60_000);

  it('answers a tablet that asks for a question nobody has any more', async () => {
    no(await headTap(e.on('head'), { kind: 'recount', id: 'gone' }), 'changed');
  });
});

describe('counting again at an event without a crew', () => {
  useRoot();
  let e: Event;
  afterEach(() => e.core.close());
  const open = async (program: 'frc' | 'ftc', pack: string, teams: number, each: number, changes: object[]) => {
    e = new Event(`plain-${program}`);
    await e.setUp(program, pack, teams, each);
    ok(await e.on('admin').post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    ok(await e.on('admin').post('/api/event/rules', { changes }));
    await e.signIn('scorer', 'scorer');
    await e.signIn('ref', 'official');
  };
  const play = async (matchKey: string, values: Record<string, object>, post = true) => {
    const stations = e.core.engine.stations().map((s) => s.stationId);
    ok(await e.on('desk').post('/api/match/load', { matchKey }));
    for (const stationId of stations) await e.on('scorer').post('/api/score/presence', { stationId });
    ok(await e.on('desk').post('/api/match/start', { matchKey }));
    await e.end(matchKey);
    for (const s of stations) ok(await e.score('scorer', matchKey, s, { ...values[s] }));
    ok(await e.on('ref').post('/api/review/commit', { matchKey }));
    if (post) ok(await e.on('desk').post('/api/match/post', { matchKey }));
  };
  const both = async (q: object) => {
    ok(await lead(e.on('desk'), q));
    expect(ok(await headPin(e.on('ref'), q))).toMatchObject({ decided: true });
    e.sound();
  };

  it('counts once when both press at once and twice, and keeps alliances of 4 and the bracket', async () => {
    await open('frc', 'frc-2026-rebuilt', 16, 3, [{ key: 'goal.energized', value: 60 }, { key: 'selection.teamsPerAlliance', value: 4 }]);
    const quals = [...e.state.matches.order];
    for (const [i, k] of quals.entries()) await play(k, { red: { 's.red.teleopFuel': 50 + i * 12 }, blue: { 's.blue.teleopFuel': 130 - i * 9 } }, k !== quals.at(-1));
    const goal = { kind: 'recount', change: { key: 'goal.energized', value: 100 }, reason: 'Typed as 60' };
    const all = await Promise.all([lead(e.on('desk'), goal), headPin(e.on('ref'), goal), lead(e.on('desk'), goal), headPin(e.on('ref'), goal)]);
    expect(all.filter((r) => r.body.decided === true)).toHaveLength(1);
    expect(e.state.scoring.recounts).toHaveLength(1);
    // The last match is saved, and not posted: the public does not hear of it.
    expect((await e.public()).state.results).not.toHaveProperty(quals.at(-1)!);
    e.sound();
    ok(await e.on('desk').post('/api/match/post', { matchKey: quals.at(-1) }));

    await everyoneHere(e.on('desk'), () => e.state);
    ok(await e.on('desk').post('/api/playoffs/selection/start', { allianceCount: 4 }));
    const pick = async () => {
      const v = selectionView(e.state.playoffs)!;
      if (v.onClock) ok(await e.on('desk').post('/api/playoffs/selection/answer', { alliance: v.onClock.alliance, team: v.available[0], response: 'accepted' }));
      return Boolean(v.onClock);
    };
    await pick();
    const chosen = JSON.stringify(e.state.playoffs);
    await both({ kind: 'recount', change: { key: 'event.tier', value: 'districtChampionship' }, reason: 'The level was wrong' });
    expect(JSON.stringify(e.state.playoffs)).toBe(chosen);
    while (await pick());
    ok(await e.on('desk').post('/api/playoffs/selection/finish'));
    ok(await e.on('desk').post('/api/playoffs/bracket/publish'));
    const first = e.state.matches.order.find((k) => !quals.includes(k))!;
    await play(first, { red: { 's.red.teleopFuel': 300 } });
    const bracket = () => JSON.stringify([e.state.playoffs, e.state.scoring.results[first]]);
    const before = bracket();
    expect(ok(await e.on('desk').get('/api/recount')).alliances).toContain('alliances stay');
    await both({ kind: 'recount', change: { key: 'event.tier', value: 'standard' }, reason: 'It was right before' });
    expect(bracket()).toBe(before);
  }, 60_000);

  it('gives back an FTC bonus that was switched off', async () => {
    await open('ftc', 'ftc-2026-27-biobuzz', 8, 4, [{ key: 'goal.swarm', value: 'off' }, { key: 'goal.pollinator1', value: 1 }]);
    await play(e.state.matches.order[0]!, {});
    const { choices } = ok(await e.on('desk').get('/api/recount'));
    // The FIRST Championship has no numbers yet.
    expect(choices.map((c: { key: string; value: unknown }) => [c.key, c.value])).toEqual([['event.tier', 'regionalChampionship'], ['goal.swarm', 16], ['goal.pollinator1', 4]]);
    await both({ kind: 'recount', change: { key: 'goal.swarm', value: 16 }, reason: 'It was off' });
    expect(e.state.event.rules).toEqual({ 'goal.pollinator1': 1 });
  }, 60_000);
});
