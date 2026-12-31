/** The crowd switches and the show buttons through the real API: what goes on a screen, what is refused, and what a failed disk leaves. */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CrowdNow } from '@openarena/domain';
import { WebSocket } from 'ws';
import { ASK_MS, Crowd } from '../src/crowd.js';
import { startCore, type RunningCore } from '../src/core.js';
import { Device } from './device.js';

const CODE = 'crowd-admin-k7q';
let root: string;
let core: RunningCore;
let desk: Device;
let admin: Device;
let clock = new Date('2027-03-13T09:00:00-08:00');
const later = (sec: number) => (clock = new Date(clock.getTime() + sec * 1000));
const start = () =>
  startCore({ dataDir: join(root, 'data'), settingsDir: join(root, 'machine'), lan: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'crowd-scrimmage', program: 'frc', version: 'test' }, { loopbackIsDesk: false, now: () => clock });
const view = async (): Promise<CrowdNow> => (await desk.get('/api/crowd')).body;
const shown = async () => (await desk.get('/api/public-state')).body.screens.crowd;
const show = async (body: object = {}) => desk.post('/api/crowd/show', { id: 'thanks', seq: (await view()).seq, ...body });
const change = (c: object) => desk.post('/api/event/crowd', { change: c });

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'openarena-crowd-'));
  core = await start();
  const base = () => `http://127.0.0.1:${core.port}`;
  [admin, desk] = [new Device(base), new Device(base)];
  await admin.post('/api/wizard/admin-code', { code: CODE, confirm: CODE });
  const settings = { eventKey: 'crowd-scrimmage', name: 'Crowd scrimmage', shortName: 'Crowd', startDate: '2027-03-13', endDate: '2027-03-13', timeZone: 'America/Los_Angeles', programId: 'frc', seasonPackId: 'frc-2026-rebuilt', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'otherHost', hostName: 'A Host', fields: [{ fieldId: '1', label: 'Field 1' }] };
  expect((await admin.post('/api/event/settings', { settings })).status).toBe(200);
  expect((await admin.post('/api/wizard/finish')).status).toBe(200);
  await core.close();
  core = await start();
  await admin.post('/api/session/sign-in', { role: 'admin', code: CODE });
  await desk.post('/api/session/sign-in', { role: 'desk', code: CODE });
}, 60_000);
afterAll(async () => {
  await core.close();
  rmSync(root, { recursive: true, force: true });
});

describe('the switches', () => {
  it('start a new event with the values of its preset', async () => {
    expect((await view()).settings.on).toEqual({ upNext: true, rankings: true, teamsNext: true, breakClock: true, thanks: true, bestOfDay: true });
    expect((await shown()).on.thanks).toBe(true);
  });

  it('are for the desk only', async () => {
    const viewer = new Device(() => `http://127.0.0.1:${core.port}`);
    for (const path of ['show', 'keep', 'match', 'follow', 'normal', 'skip', 'pin', 'unpin']) expect((await viewer.post(`/api/crowd/${path}`, {})).status, path).toBe(401);
    expect((await viewer.post('/api/event/crowd', { change: { allOff: true } })).status).toBe(401);
    expect((await viewer.get('/api/crowd')).status).toBe(401);
  });

  it('turn all off and the same ones on again, and are still so after a restart', async () => {
    expect((await change({ allOff: true })).status).toBe(200);
    expect((await shown()).on).toEqual({ upNext: true, rankings: false, teamsNext: false, breakClock: false, thanks: false, bestOfDay: false });
    expect((await view()).settings.wasOn).toHaveLength(5);
    expect((await show()).body.says).toBe('TURN IT ON FIRST');
    await core.close();
    core = await start();
    expect((await shown()).on.thanks).toBe(false);
    expect((await change({ backOn: true })).status).toBe(200);
    expect(Object.values((await shown()).on)).not.toContain(false);
  });
});

describe('the autopilot', () => {
  const strip = async () => (await desk.get('/api/crowd/strip')).body;
  it('is off at a new event, and its marks are saved with the event', async () => {
    expect(await strip()).toMatchObject({ autopilot: false, paused: null });
    expect(await shown()).not.toHaveProperty('auto');
    expect((await change({ autopilot: true })).body.view.settings.autopilot).toBe(true);
    expect((await shown()).auto.main['']).toMatchObject({ part: 'noSchedule', base: 'event', item: null });
    expect((await change({ pause: true })).status).toBe(200);
    expect((await change({ ceremony: true })).status).toBe(200);
    const { paused, ceremony } = await strip();
    expect([paused, ceremony]).toEqual([clock.getTime(), clock.getTime()]);
    await core.close();
    core = await start();
    expect(await strip()).toMatchObject({ autopilot: true, paused, ceremony });
    expect((await show()).body.says).toBe('LOCKED: CEREMONY');
    for (const c of [{ ceremony: false }, { pause: false }, { autopilot: false }]) expect((await change(c)).status).toBe(200);
    expect(await strip()).toMatchObject({ autopilot: false, paused: null, ceremony: null });
    expect(await shown()).not.toHaveProperty('auto');
  });
});

describe('an item on the main screen', () => {
  it('goes out to a screen at once, and ends by itself', async () => {
    const ws = new WebSocket(`ws://127.0.0.1:${core.port}/ws?surface=display&id=abcd1234`);
    const beats: any[] = [];
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.t === 'beat') beats.push(m);
    });
    await new Promise((done) => ws.once('open', done));
    const r = await show();
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await expect.poll(() => beats.find((b) => b.crowd.item)?.crowd.item.n).toBe(r.body.item.n);
    ws.send(JSON.stringify({ t: 'shows', what: 'thanks', item: r.body.item.n, turn: 'thanks', from: 5 }));
    await expect.poll(async () => (await desk.get('/api/desk')).body.screens[0]).toMatchObject({ id: 'display-abcd1234', shows: 'thanks', item: r.body.item.n, turn: 'thanks', turnFrom: 5, showsAt: clock.getTime() });
    expect((await desk.post('/api/crowd/find')).status).toBe(200);
    await expect.poll(() => beats.at(-1)?.find?.name).toBe('MAIN SCREEN');
    expect((await view()).screens[0]).toMatchObject({ kind: 'item', locked: null });
    // Turned off while it is up: it goes now, and on again never brings it back.
    await change({ on: { thanks: false } });
    expect((await view()).live.item).toBeNull();
    await change({ on: { thanks: true } });
    expect((await view()).live.item).toBeNull();
    await show();
    later(12);
    expect((await view()).live.item).toBeNull();
    expect((await change({ screen: { id: 'display-abcd1234', name: 'Main wall' } })).status).toBe(200);
    expect((await desk.get('/api/desk')).body.screens[0]).toMatchObject({ name: 'Main wall', group: 'main' });
    ws.close();
  });

  it('shows the next card each time, and only what there is to show', async () => {
    const first = (await show()).body.item.card;
    expect((await show()).body.item.card).not.toBe(first);
    expect((await show({ id: 'breakClock' })).body.says).toBe('NO BREAK IS ON');
    expect((await show({ id: 'rankings' })).body.says).toBe('NO RANKINGS YET');
    expect((await show({ id: 'teamsNext' })).status).toBe(400);
    expect((await show({ fieldId: 'nope' })).status).toBe(400);
    expect((await desk.post('/api/crowd/show', { id: 'thanks' })).status).toBe(409);
    expect((await desk.post('/api/crowd/normal')).status).toBe(200);
    expect((await shown()).item).toBeNull();
    expect((await shown()).on.thanks).toBe(true);
  });

  it('is gone for good after an emergency message', async () => {
    await show();
    const { seq } = await view();
    const up = await desk.post('/api/emergency/raise', { kind: 'medical', confirm: true });
    expect((await view()).live.item).toBeNull();
    expect((await show()).body.says).toBe('LOCKED: EMERGENCY MESSAGE');
    await desk.post('/api/emergency/clear', { confirm: true, id: up.body.id });
    expect((await view()).live.item).toBeNull();
    expect((await show({ seq })).body.says).toBe('NOT SHOWN, AN EMERGENCY MESSAGE WENT UP');
  });
});

/** The rest against a state made by hand: matches need crews, checks and tablets that this is not about. */
describe('next to matches', () => {
  const T = Date.parse('2027-03-13T18:00:00Z');
  const make = (leadSec: number | null = null) => {
    const world = { screens: [] as any[], now: T, seq: 10, events: [] as any[], pause: null as any, made: 0 };
    const rec = (n: number, state: string, fieldId = '1', more = {}) => ({ state, startedAt: null, since: new Date(T).toISOString(), match: { matchKey: `m${n}`, level: 'qualification', number: n, fieldId, scheduledStart: new Date(T + n * 420_000).toISOString(), sides: [] }, ...more });
    const state: any = {
      meta: { get lastSeq() { return world.seq; } }, mode: { fieldMode: 'allInOne' }, hold: null, alerts: { emergency: null, statusCard: null }, teams: { order: ['1'] }, rankings: { standings: { rows: [{}] } },
      event: { settings: { fields: [{ fieldId: '1', label: 'Field 1' }, { fieldId: '2', label: 'Field 2' }] } }, matches: { byKey: {}, order: [], onField: {} },
    };
    const put = (r: any) => {
      state.matches.byKey[r.match.matchKey] = r;
      if (!state.matches.order.includes(r.match.matchKey)) state.matches.order.push(r.match.matchKey);
      state.matches.onField[r.match.fieldId] = r.match.matchKey;
    };
    const crowd: Crowd = new Crowd({ state: () => state, shown: (live) => (world.made += 1, { ...state, results: {}, playoffs: null, screens: { resultSec: 30, leadSec, results: [], again: [], crowd: { ...live, on: { thanks: true, upNext: true, rankings: true, breakClock: true } }, ...(world.pause ? { break: world.pause } : {}) } }), settings: () => ({ on: { thanks: true } }), plannedBreak: () => world.pause, screens: () => world.screens, recent: () => world.events, now: () => new Date(world.now) });
    const begin = (n: number, fieldId = '1') => {
      put(rec(n, 'running', fieldId, { startedAt: new Date((world.now += 1000)).toISOString() }));
      const ev = { type: 'match.started', seq: (world.seq += 1), data: { matchKey: `m${n}`, fieldId } } as any;
      world.events.push(ev);
      crowd.onEvent(ev);
    };
    return { world, state, put, rec, crowd, begin, press: (more = {}) => crowd.show({ id: 'thanks', seq: world.seq, ...more }) };
  };

  it('refuses a press that comes after the start, and drops an item for good at a start', () => {
    const w = make();
    const { seq } = w.world;
    expect(w.press().ok).toBe(true);
    w.begin(14);
    expect(w.crowd.live().item).toBeNull();
    expect(w.press({ seq })).toMatchObject({ ok: false, says: 'NOT SHOWN, Q14 STARTED' });
    expect(w.press({ anyway: true })).toMatchObject({ ok: false, says: 'LOCKED: Q14 HAS THE SCREEN' });
  });

  it('covers a loaded match only with SHOW ANYWAY', () => {
    const w = make();
    w.put(w.rec(14, 'loaded'));
    expect(w.press()).toMatchObject({ says: 'LOCKED: Q14 IS LOADED' });
    expect(w.crowd.view().screens[0]).toMatchObject({ kind: 'loaded', anyway: true });
    expect(w.press({ anyway: true }).ok).toBe(true);
    expect(w.crowd.view().screens[0]!.kind).toBe('item');
    expect(w.crowd.showMatch({ matchKey: 'm14' }).ok).toBe(true);
    expect(w.crowd.view()).toMatchObject({ live: { item: null, match: 'm14' }, screens: [{ kind: 'loaded' }] });
    w.begin(14);
    expect(w.crowd.live().match).toBeNull();
    expect(w.crowd.showMatch({ matchKey: 'm14' })).toMatchObject({ says: 'Q14 STARTED. IT HAS THE SCREEN' });
  });

  it('says a fun match in capitals, as the other labels are', () => {
    const w = make();
    const r = w.rec(14, 'loaded');
    w.put({ ...r, match: { ...r.match, level: 'practice', fun: { format: 'volunteers', title: 'Volunteers against teams' } } } as typeof r);
    expect(w.press()).toMatchObject({ says: 'LOCKED: VOLUNTEERS AGAINST TEAMS IS LOADED' });
  });

  it('refuses what is not over before the match takes the screen, also a request made by hand', () => {
    const w = make(60);
    // Q1 starts in 7:00, so it takes the screen in 6:00.
    w.put(w.rec(1, 'loaded'));
    expect(w.press().ok).toBe(true);
    w.crowd.normal();
    w.world.now += 350_000;
    expect(w.crowd.view().screens[0]).toMatchObject({ kind: 'turns', takes: { name: 'Q1', sec: 10 }, long: ['upNext', 'rankings', 'thanks', 'bestOfDay'], anyway: false });
    expect(w.press()).toMatchObject({ ok: false, says: 'TOO LONG: Q1 TAKES THE SCREEN FIRST' });
    // SHOW ANYWAY is for a match that has the screen, and not before.
    expect(w.press({ anyway: true })).toMatchObject({ ok: false, says: 'TOO LONG: Q1 TAKES THE SCREEN FIRST' });
    w.world.now += 11_000;
    expect(w.press()).toMatchObject({ says: 'LOCKED: Q1 IS LOADED' });
    expect(w.press({ anyway: true }).ok).toBe(true);
  });

  it('makes the public state no more than twice for the page, whatever the screens', () => {
    const w = make();
    w.world.screens = [null, '1', '2'].map((field) => ({ kind: 'display', station: null, field, address: '', since: '' }));
    w.put(w.rec(1, 'loaded', '1'));
    expect(w.crowd.view().screens).toHaveLength(3);
    expect(w.world.made).toBe(1);
    expect(w.press({ fieldId: '2' }).ok).toBe(true);
    w.world.made = 0;
    w.crowd.view();
    expect(w.world.made).toBe(2);
  });

  it('shows an item after the clock was set back, and ends it at the next start', () => {
    const w = make();
    w.put(w.rec(14, 'posted', '1', { startedAt: new Date(T + 1_200_000).toISOString(), startedSeq: 1 }));
    expect(w.press().ok).toBe(true);
    expect(w.crowd.view().screens[0]!.kind).toBe('item');
    w.begin(15);
    expect(w.crowd.live().item).toBeNull();
  });

  it('counts to the match that takes a shared screen first', () => {
    const w = make(60);
    w.put(w.rec(5, 'loaded', '1'));
    w.put(w.rec(1, 'loaded', '2'));
    expect(w.crowd.view().screens[0]!.takes!.name).toBe('Q1');
  });

  it('tells each screen its name for a moment after FIND A SCREEN', () => {
    const w = make();
    const [a, b, timer] = ['pit', 'pit', 'timer'].map((kind) => ({ kind, station: null, field: null, address: '', since: '' }));
    w.world.screens = [a, b, timer];
    expect(w.crowd.finding(a as any)).toEqual({});
    let told = 0;
    w.crowd.changed(() => (told += 1));
    w.crowd.find();
    expect(told).toBe(1);
    expect([a, b, timer].map((s) => w.crowd.finding(s as any).find?.name)).toEqual(['PIT SCREEN 1', 'PIT SCREEN 2', undefined]);
    expect(w.crowd.view().seen.map((s) => s.label)).toEqual(['PIT SCREEN 1', 'PIT SCREEN 2']);
    w.world.now += 10_000;
    expect(w.crowd.finding(a as any)).toEqual({});
  });

  it('works for one field while the other plays', () => {
    const w = make();
    w.begin(14, '1');
    expect(w.press()).toMatchObject({ ok: false });
    expect(w.press({ fieldId: '2' }).ok).toBe(true);
    w.begin(16, '1');
    expect(w.crowd.live().item).not.toBeNull();
    w.begin(15, '2');
    expect(w.crowd.live().item).toBeNull();
  });

  it('lets the desk pick between two running matches, and says so when two run', () => {
    const w = make();
    w.begin(14, '1');
    w.begin(15, '2');
    expect(w.crowd.view().screens[0]).toMatchObject({ match: { name: 'Q15' }, locked: 'LOCKED: 2 MATCHES RUNNING' });
    expect(w.crowd.follow({ matchKey: 'm14' }).ok).toBe(true);
    expect(w.crowd.view().screens[0]!.match!.name).toBe('Q14');
    expect(w.crowd.normal().ok).toBe(true);
    expect(w.crowd.view().screens[0]!.match!.name).toBe('Q15');
    expect(w.crowd.follow({ matchKey: 'm99' }).ok).toBe(false);
  });

  it('asks about a break clock after 3 minutes, and it goes with the break', () => {
    const w = make();
    w.world.pause = { kind: 'lunch', title: 'Lunch', from: T, to: T + 3_600_000 };
    const r = w.press({ id: 'breakClock' }) as any;
    expect(r.item.until - T).toBe(ASK_MS + 20_000);
    w.world.now += ASK_MS;
    expect((w.crowd.keep({ n: r.item.n }) as any).item.until).toBe(w.world.now + ASK_MS + 20_000);
    w.world.pause = null;
    expect(w.crowd.live().item).toBeNull();
    expect(w.crowd.keep({ n: r.item.n }).ok).toBe(false);
  });

  it('shows nothing where the official system has the screen', () => {
    const w = make();
    w.state.mode.fieldMode = 'linked';
    expect(w.press()).toMatchObject({ says: 'LOCKED: THE OFFICIAL SYSTEM HAS THE SCREEN' });
  });

  it('keeps off what the disk refused to save, and the next change saves it', () => {
    const w = make();
    w.press();
    const mine = {};
    w.crowd.switchedOff(mine, ['thanks']);
    expect(w.crowd.live()).toMatchObject({ item: null, off: ['thanks'] });
    // While it waits, a change before it does not take it along.
    expect(w.crowd.base().on!.thanks).toBe(true);
    w.crowd.settled(mine, 'notSaved');
    expect(w.crowd.live().off).toEqual(['thanks']);
    expect(w.crowd.base().on!.thanks).toBe(false);
    w.crowd.settled({}, 'saved');
    expect(w.crowd.live().off).toEqual([]);
    // A mark counts from the press on, also when the disk never takes it.
    const mark = {};
    expect(w.crowd.mark(mark, { ceremony: true })).toBeNull();
    w.crowd.settled(mark, 'notSaved');
    expect(w.crowd.live().ceremony).toEqual({ starts: 0 });
    expect(w.crowd.base().ceremonyAt).toBe(T);
    // One that is refused before its turn is as it was.
    const late = {};
    w.crowd.mark(late, { ceremony: false });
    expect(w.crowd.live().ceremony).toBeUndefined();
    w.crowd.left(late);
    expect(w.crowd.live().ceremony).toEqual({ starts: 0 });
  });
});
