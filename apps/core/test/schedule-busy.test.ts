/**
 * Making a schedule takes seconds, and the event goes on meanwhile: Stop All
 * and every other request get their turn, one search runs at a time, and a
 * search nobody waits for ends without a draft.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { blankEvent, generateSchedule, says, shapeFromProfile } from '@openarena/domain';
import frcProfile from '@openarena/schemas/data/profiles/frc.json';
import type { RunningCore } from '../src/core.js';
import { EventLibrary } from '../src/desk/library.js';
import { openCore } from '../src/open.js';
import { readStreamFile } from '../src/log.js';
import { Device } from './device.js';

const ADMIN = 'Kestrel-Harbor-42';
const TEAMS = Array.from({ length: 48 }, (_, i) => String(9901 + i));
const ASK = { matchesPerTeam: 12, startAt: '2027-01-16T09:00:00.000-06:00', seed: 'busy' };
/** Seconds of work, but not the minute that the full search takes twice on a busy computer. */
const SHORTER = { ...ASK, iterations: 600_000 };
const BUSY = 'A schedule is already being generated. Wait for it to finish.';

let dir: string;
let core: RunningCore;
let admin: Device;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-sched-'));
  const root = join(dir, 'events');
  for (const id of ['shop-a', 'shop-b']) {
    mkdirSync(join(root, id), { recursive: true });
    writeFileSync(join(root, id, 'event.json'), JSON.stringify({ ...blankEvent(), eventKey: id, name: id, shortName: id, startDate: '2027-01-16', endDate: '2027-01-16', timeZone: 'America/Chicago', programId: 'frc', seasonPackId: 'frc-2026-rebuilt', fieldSystemMode: 'allInOne', wizardCompletedAt: '2026-12-20T12:00:00.000Z' }));
  }
  await new EventLibrary({ root, machineDir: join(dir, 'machine') }).setCurrent('shop-a', null);
  core = await openCore({ dataDir: join(dir, 'unused'), settingsDir: join(dir, 'machine'), eventsDir: root, pinned: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'unconfigured', program: 'frc', version: 'test', lan: false }, { robotManualLoop: true });
  admin = new Device(() => `http://127.0.0.1:${core.port}`);
  expect((await admin.post('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN })).status).toBe(200);
  expect((await admin.post('/api/teams/import', { csv: ['number,displayName', ...TEAMS.map((t) => `${t},Fixture ${t}`)].join('\n') })).status).toBe(200);
});
afterEach(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

const soon = () => new Promise((r) => setTimeout(r, 100));
const drafts = () => core.log.events.filter((e) => e.type === 'schedule.generated');

describe('while a schedule for a set number of matches is made', () => {
  it('Stop All ends a running match at once, a second request is refused, and the draft is the one it always was', async () => {
    const sides = [{ id: 'red', teams: TEAMS.slice(0, 3) }, { id: 'blue', teams: TEAMS.slice(3, 6) }];
    const open = await admin.post('/api/practice/open', { sides });
    expect(open.status, JSON.stringify(open.body)).toBe(200);
    expect((await admin.post('/api/match/start', { matchKey: 'pm1' })).status).toBe(200);
    let done = false;
    const work = admin.post('/api/schedule/generate', SHORTER).finally(() => (done = true));
    await soon();
    const t = performance.now();
    expect((await admin.post('/api/robot/stop-all')).status).toBe(200);
    // Generous for a busy test machine; the whole search takes seconds.
    expect(performance.now() - t).toBeLessThan(500);
    expect(done).toBe(false);
    expect(core.state().matches.byKey.pm1!.state).not.toBe('running');
    expect((await admin.post('/api/schedule/generate', ASK)).body.says).toBe(BUSY);
    expect((await admin.post('/api/schedule/fit', { days: [{ firstMatchAt: '2027-01-16T09:00', endBy: '2027-01-16T17:00' }] })).body.says).toBe(BUSY);
    const r = await work;
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    const draft = core.state().schedule.drafts[r.body.result.draftId]!;
    const alone = generateSchedule(draft.request, shapeFromProfile(frcProfile as never), { surrogateMatchIndex: core.engine.pack()!.schedule.surrogateMatchIndex, iterations: SHORTER.iterations });
    expect(alone.ok && alone.draft.matches).toEqual(draft.matches);
    expect(alone.ok && alone.draft.draftId).toBe(draft.draftId);
  }, 60_000);

  it('a page that goes away ends the search, and the next request starts at once', async () => {
    const page = new AbortController();
    const cookie = [...admin.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const left = fetch(`http://127.0.0.1:${core.port}/api/schedule/generate`, { method: 'POST', signal: page.signal, headers: { 'content-type': 'application/json', cookie }, body: JSON.stringify(ASK) }).catch(() => 'left');
    await soon();
    page.abort();
    expect(await left).toBe('left');
    await soon();
    expect((await admin.post('/api/schedule/generate', { ...ASK, seed: 'next', iterations: 2000 })).status).toBe(200);
    expect(drafts().map((e) => (e.data as { seed: string }).seed)).toEqual(['next']);
  }, 60_000);

  it('opening another event ends it, and nothing is drafted after the event closed', async () => {
    const work = admin.post('/api/schedule/generate', ASK);
    await soon();
    expect((await admin.post('/api/events/open', { id: 'shop-b' })).status).toBe(200);
    expect(await work).toMatchObject({ status: 409, body: { says: says('events.closingNoSchedule') } });
    expect(await admin.post('/api/schedule/generate', ASK)).toMatchObject({ status: 409, body: { says: says('events.closingNoSchedule') } });
    expect(drafts()).toEqual([]);
  }, 60_000);

  it('a core that stops does not wait for it, and the log ends with the stop', async () => {
    const work = admin.post('/api/schedule/generate', ASK).catch(() => 'gone');
    await soon();
    const t = performance.now();
    await core.close();
    expect(performance.now() - t).toBeLessThan(1500);
    await work;
    await soon();
    const read = readStreamFile(core.log.file, core.log.stream);
    expect(read.damaged).toBe(false);
    expect(read.events.at(-1)!.type).toBe('log.closed');
    expect(drafts()).toEqual([]);
  }, 60_000);
});
