/**
 * A whole selection, schedule edits, pits and the day plan on a disk that refuses each press once: nothing of it
 * stays, on the pages or in the core, and the same press again does all of it. Two desks press at once on a slow disk.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { firstDayPlan, rollCallView, selectionView } from '@openarena/domain';
import { DEMO_EVENT_KEY, runDemo } from '../src/demo.js';
import { seasonOf } from '../src/allinone/day.js';
import { stateDigestInput } from '../src/state/reduce.js';
import { CODE, Event, PIN, ok, useRoot } from './crew-event.js';
import type { Device } from './device.js';
import { disk, until, useHeldDisk, within } from './held-disk.js';
import { everyoneHere } from './roll-call.js';
import { logged } from './logged.js';

useRoot();
let undo: () => void;
const e = new Event('refused');
let admin: Device;
let desk: Device;
beforeAll(async () => {
  undo = useHeldDisk();
  await e.open('ftc', DEMO_EVENT_KEY);
  await runDemo(e.core, { adminCode: CODE, playMatches: Number.MAX_SAFE_INTEGER, startAt: '2027-03-06T09:00:00.000-08:00', timeZone: 'America/Los_Angeles', seed: 'playoffs' });
  desk = await e.signIn('desk', 'desk');
  admin = await e.signIn('admin', 'admin');
}, 90_000);
afterEach(() => disk.reset());
afterAll(async () => {
  await e.core.close();
  undo();
});

const digest = () => stateDigestInput(e.state);
/** Refused by the disk first, then done. */
const twice = async (d: Device, path: string, body: object = {}, of = e): Promise<any> => {
  const digest = () => stateDigestInput(of.state);
  const before = digest();
  disk.refuse = () => true;
  const r = await d.post(path, body);
  expect([path, r.status, r.body.ok]).toEqual([path, 500, false]);
  expect(digest(), path).toBe(before);
  disk.reset();
  const again = ok(await d.post(path, body));
  expect(digest(), path).not.toBe(before);
  return again;
};
const pick = () => {
  const view = selectionView(e.state.playoffs)!;
  return { alliance: view.onClock!.alliance, team: view.available[0], response: 'accepted' };
};

describe('a press that the disk refuses', () => {
  it('leaves nothing of the day plan or a pit layout', async () => {
    const plan = firstDayPlan(seasonOf(e.core.engine)!, { startDate: '2027-03-06', endDate: '2027-03-06', teams: e.state.teams.order.length });
    await twice(desk, '/api/day/save', { plan, rev: 0, change: 'First' });
    await twice(admin, '/api/pits/layout', { areas: [{ name: 'Pits', rows: 5, columns: 8, labels: { style: 'letters', startRow: 'A', startNumber: 1, skipClosed: false }, cells: [] }], from: [] });
    e.sound();
  });

  it('leaves nothing of a step of alliance selection, or of its undo', async () => {
    await twice(desk, '/api/playoffs/roll-call', { team: rollCallView(e.state).missing[0], state: 'here' });
    await everyoneHere(desk, () => e.state);
    await twice(desk, '/api/playoffs/selection/start', { allianceCount: 4 });
    await twice(desk, '/api/playoffs/selection/answer', pick());
    await twice(desk, '/api/playoffs/selection/undo');
    for (let i = 0; i < 4; i += 1) await twice(desk, '/api/playoffs/selection/answer', pick());
    await twice(desk, '/api/playoffs/selection/finish');
    await twice(desk, '/api/playoffs/selection/undo');
    e.sound();
  }, 30_000);

  it('takes back what another desk built on it, and a Stop All pressed meanwhile stays', async () => {
    const second = await e.signIn('second', 'desk');
    const before = digest();
    disk.hold = true;
    const one = desk.post('/api/playoffs/selection/undo');
    await until(() => e.core.log.waiting.length > 0);
    const two = second.post('/api/playoffs/selection/undo');
    expect(await within(Promise.race([one, two]), 200)).toBe('pending');
    const stop = await within(desk.post('/api/robot/stop-all'), 4000);
    expect(stop).toMatchObject({ status: 200, body: { ok: true, saved: false } });
    disk.refuse = (text) => text.includes('alliances.selection.undone');
    disk.release();
    expect([(await one).status, (await two).status]).not.toContain(200);
    disk.reset();
    await until(() => e.core.log.held.length === 0, 8000);
    expect(digest()).not.toBe(before);
    expect(logged(e.core).at(-1)!.type).toBe('desk.robot.stopAll');
    expect(selectionView(e.state.playoffs)!.onClock).toBeNull();
    e.sound();
    await twice(desk, '/api/playoffs/selection/finish');
    await twice(desk, '/api/playoffs/bracket/publish');
    e.sound();
  }, 30_000);
});

it('a schedule edit that the disk refuses leaves nothing', async () => {
  const f = new Event('edits');
  await f.setUp('frc', 'frc-2026-rebuilt', 12, 4);
  try {
    const [team] = f.state.teams.order;
    const edit = (kind: string) => twice(f.on('admin'), '/api/schedule/edit', { kind, team, replacement: null, reason: 'Fixture' }, f);
    await edit('withdraw');
    await edit('putBack');
    f.sound();
  } finally {
    await f.core.close();
  }
}, 60_000);

describe('a yes from somebody who may not give it', () => {
  const body = { kind: 'recount', change: { key: 'event.tier', value: 'standard' }, reason: 'Fixture reason' };
  it('writes nothing: no sign-in, the wrong role, a sign-in that ended, another site', async () => {
    ok(await admin.post('/api/crew/pin', { pin: PIN, confirm: PIN, code: CODE }));
    const scorer = await e.signIn('scorer', 'scorer');
    const old = await e.signIn('old', 'official');
    const cookies = new Map(old.cookies);
    ok(await old.post('/api/session/sign-out', {}));
    old.cookies = cookies;
    const seq = e.core.log.lastSeq;
    for (const d of [e.on('nobody'), scorer, old]) {
      for (const who of [{ who: 'eventLead', adminCode: CODE }, { who: 'headReferee', pin: PIN }, { who: 'headReferee' }]) expect([401, 403]).toContain((await d.post('/api/agree/yes', { ...body, ...who })).status);
      expect([401, 403]).toContain((await d.post('/api/agree/no', { kind: 'recount' })).status);
      expect([401, 403]).toContain((await d.post('/api/recount/finish')).status);
    }
    for (const path of ['/api/agree/yes', '/api/agree/no', '/api/recount/finish', '/api/recount/told']) expect((await desk.post(path, { ...body, who: 'eventLead', adminCode: CODE }, { origin: 'http://attacker.example' })).status).toBe(403);
    // Bodies that no page sends.
    for (const kind of ['__proto__', 'constructor', null, {}, 7]) {
      expect((await desk.post('/api/agree/yes', { ...body, kind, who: 'eventLead', adminCode: CODE })).status).toBeLessThan(500);
      expect((await desk.post('/api/agree/no', { kind })).status).toBeLessThan(500);
    }
    expect(e.core.log.lastSeq).toBe(seq);
  }, 30_000);
});
