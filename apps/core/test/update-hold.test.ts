/** What an update of OpenArena waits for: a match, the banner, and an event in progress. Not sure counts as in progress. */

import fs, { existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blankEvent, initialState, says, updateWaitsFor, updateWaitsForPost, type OpenArenaState } from '@openarena/domain';
import { BACKUP_SAYS, BackupStore } from '../src/allinone/backup.js';
import type { RunningCore } from '../src/core.js';
import { EventLibrary } from '../src/desk/library.js';
import { openCore } from '../src/open.js';
import { updateHold, updateRefusal, type HoldFacts } from '../src/update-hold.js';
import { Device } from './device.js';
import { disk, until, useHeldDisk, within } from './held-disk.js';

const EVENT = { startDate: '2027-01-16', endDate: '2027-01-17', timeZone: 'America/Los_Angeles' };
const facts = (over: Partial<HoldFacts> = {}): HoldFacts => ({ home: false, event: EVENT, benchRunning: false, restore: false, tablets: 0, backedUp: true, backsUp: true, others: [], now: new Date('2027-01-10T18:00:00Z'), ...over });
/** A state with these matches, as level:state. */
function withMatches(...list: string[]): OpenArenaState {
  const s = initialState();
  list.forEach((m, i) => {
    const [level, state] = m.split(':');
    s.matches.byKey[`m${i}`] = { match: { matchKey: `m${i}`, level, number: i + 1 }, state } as never;
  });
  return s;
}
const eventIs = (s: OpenArenaState, over: Partial<HoldFacts> = {}) => updateHold(s, facts(over)).event;

describe('whether an event is in progress', () => {
  it('is no event on the Events home', () => {
    expect(eventIs(initialState(), { home: true, event: null })).toBe('none');
  });

  it('starts with a published schedule, a match, or its first day', () => {
    const s = initialState();
    expect(eventIs(s)).toBe('before');
    expect(eventIs(s, { event: null })).toBe('before');
    expect(eventIs(s, { now: new Date('2027-01-16T07:59:00Z') })).toBe('before');
    expect(eventIs(s, { now: new Date('2027-01-16T08:01:00Z') })).toBe('inProgress');
    expect(eventIs(withMatches('qualification:scheduled'))).toBe('inProgress');
    expect(eventIs(withMatches('qualification:scheduled'), { event: null })).toBe('inProgress');
    s.schedule.publishedLevels.push('qualification');
    expect(eventIs(s)).toBe('inProgress');
    // A practice match weeks ahead is not the event.
    expect(eventIs(withMatches('practice:posted'))).toBe('before');
  });

  it('ends a whole day after its last day, and only with every match posted or stopped', () => {
    const played = withMatches('qualification:posted', 'qualification:aborted');
    const late = { now: new Date('2027-01-19T08:01:00Z') };
    expect(eventIs(played, { now: new Date('2027-01-19T07:59:00Z') })).toBe('inProgress');
    expect(eventIs(played, late)).toBe('finished');
    for (const left of ['scheduled', 'loaded', 'running', 'scoring', 'underReview', 'committed', 'replayPending']) expect(eventIs(withMatches('qualification:posted', `playoff:${left}`), late), left).toBe('inProgress');
  });

  it('ends a week after its last day with matches nobody finished', () => {
    const left = withMatches('qualification:posted', 'qualification:scheduled', 'qualification:scoring');
    expect(eventIs(left, { now: new Date('2027-01-24T20:00:00Z') })).toBe('inProgress');
    expect(eventIs(left, { now: new Date('2027-01-26T20:00:00Z') })).toBe('finished');
    // One on the field still holds the update, by its name.
    const hold = updateHold(withMatches('qualification:loaded'), facts({ now: new Date('2027-03-01T20:00:00Z') }));
    expect(hold).toMatchObject({ match: true, onField: 'Qualification 1', event: 'finished' });
    expect(updateRefusal(hold, true)).toContain('Qualification 1 is loaded or running');
  });

  it('says when the last day is over, for the awards after the final', () => {
    const over = (now: string) => updateHold(initialState(), facts({ now: new Date(now) })).lastDayOver;
    expect(over('2027-01-18T07:59:00Z')).toBe(false);
    expect(over('2027-01-18T08:01:00Z')).toBe(true);
  });

  it('is an event that was closed for the night too, and one nobody can read', () => {
    const closed = (now: string, others: HoldFacts['others'] = [EVENT]) => updateHold(initialState(), facts({ home: true, event: null, others, now: new Date(now) }));
    expect(closed('2027-01-16T07:59:00Z').event).toBe('none');
    expect(closed('2027-01-17T03:00:00Z').event).toBe('inProgress');
    expect(closed('2027-01-19T07:59:00Z').event).toBe('inProgress');
    expect(closed('2027-01-19T08:01:00Z').event).toBe('none');
    expect(closed('2027-03-01T00:00:00Z', ['unknown']).event).toBe('inProgress');
    expect(closed('2027-03-01T00:00:00Z', null).event).toBe('inProgress');
    // Also while another event is open.
    expect(eventIs(initialState(), { event: { ...EVENT, startDate: '2027-06-01', endDate: '2027-06-01' }, others: [EVENT], now: new Date('2027-01-17T03:00:00Z') })).toBe('inProgress');
    // The next one is known before it begins anywhere.
    expect(closed('2027-01-10T00:00:00Z').nextStart).toBe(Date.parse('2027-01-15T10:00:00Z'));
    expect(closed('2027-03-01T00:00:00Z').nextStart).toBeNull();
  });

  it('counts a date it cannot read as in progress', () => {
    expect(eventIs(initialState(), { event: { ...EVENT, startDate: '', endDate: '' } })).toBe('inProgress');
  });
});

describe('what stops an update', () => {
  it('is a match loaded or running, a bench test, or the banner, also when an admin asks', () => {
    for (const s of ['practice:loaded', 'qualification:running']) {
      const hold = updateHold(withMatches(s), facts());
      expect(hold.match).toBe(true);
      expect(updateRefusal(hold, true)).toBe(updateWaitsFor(s.startsWith('practice') ? 'Practice 1' : 'Qualification 1'));
    }
    expect(updateHold(initialState(), facts({ benchRunning: true })).match).toBe(true);
    const s = initialState();
    s.alerts.emergency = { message: 'x' } as never;
    expect(updateRefusal(updateHold(s, facts()), true)).toBe(says('update.emergency'));
  });

  it('is a restore, also when an admin asks', () => {
    expect(updateRefusal(updateHold(initialState(), facts({ restore: true })), true)).toBe(says('update.restore'));
  });

  it('is a saved match without its post, and a tablet, only when nobody asked', () => {
    const home = { home: true, event: null };
    expect(updateHold(initialState(), facts(home)).waits).toBeNull();
    const tablet = updateHold(initialState(), facts({ ...home, tablets: 1 }));
    expect([updateRefusal(tablet, false), updateRefusal(tablet, true)]).toEqual([says('update.tablets'), null]);
    // Weeks after the event too, and the match is named.
    const saved = updateHold(withMatches('qualification:posted', 'qualification:committed'), facts({ now: new Date('2027-03-01T20:00:00Z') }));
    expect(saved.event).toBe('finished');
    expect([updateRefusal(saved, false), updateRefusal(saved, true)]).toEqual([updateWaitsForPost('Qualification 2'), null]);
    expect(updateHold(withMatches('practice:committed'), facts()).waits).toBeNull();
  });

  it('is an event in progress only when nobody asked', () => {
    const hold = updateHold(withMatches('qualification:scheduled'), facts());
    expect(updateRefusal(hold, false)).toBe(says('update.event'));
    expect(updateRefusal(hold, true)).toBeNull();
  });
});

describe('a running core', () => {
  let dir: string;
  let core: RunningCore;
  const now = new Date('2027-01-10T18:00:00Z');
  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'openarena-update-'));
    const root = join(dir, 'events');
    mkdirSync(join(root, 'shop-a', 'logs'), { recursive: true });
    writeFileSync(join(root, 'shop-a', 'event.json'), JSON.stringify({ ...blankEvent(), ...EVENT, eventKey: 'shop-a', name: 'Practice A', shortName: 'A', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', fieldSystemMode: 'allInOne', wizardCompletedAt: '2026-12-20T12:00:00.000Z' }));
    await new EventLibrary({ root, machineDir: join(dir, 'machine') }).setCurrent('shop-a', null);
    core = await openCore({ dataDir: join(dir, 'unused'), settingsDir: join(dir, 'machine'), eventsDir: root, pinned: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'unconfigured', program: 'ftc', version: 'test', lan: false }, { robotManualLoop: true, now: () => now });
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await core.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const device = () => new Device(() => `http://127.0.0.1:${core.port}`);

  it('backs up the open event before it says yes', async () => {
    expect(core.updateHold()).toEqual({ match: false, onField: null, emergency: false, restore: false, waits: null, event: 'before', backedUp: false, backsUp: true, lastDayOver: false, nextStart: null });
    expect(await core.prepareUpdate(false)).toBeNull();
    expect(core.state().ops.lastBackup).toMatchObject({ ok: true });
    expect(core.updateHold().backedUp).toBe(true);
    expect(existsSync(join(dir, 'events', 'shop-a', 'event.json'))).toBe(true);
  });

  it.each(['{"path":"E:', '{}', 'null'])('still backs up when the file that names the backup folder is damaged: %s (12-29)', async (text) => {
    writeFileSync(join(dir, 'machine', 'backup.json'), text);
    const store = new BackupStore(join(dir, 'machine'), { defaultPath: join(dir, 'backups') });
    expect(store.target()).toMatchObject({ isDefault: true });
    expect(store.targetWarnings(dir)).toContain(BACKUP_SAYS.unread);
    expect(new BackupStore(join(dir, 'machine')).unread).toBe(true);
    const { port } = core;
    await core.close();
    core = await openCore({ dataDir: join(dir, 'unused'), settingsDir: join(dir, 'machine'), eventsDir: join(dir, 'events'), pinned: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port, eventKey: 'unconfigured', program: 'ftc', version: 'test', lan: false }, { robotManualLoop: true, now: () => now });
    expect(core.updateHold().backsUp).toBe(true);
    expect(await core.prepareUpdate(false)).toBeNull();
    expect(core.state().ops.lastBackup).toMatchObject({ ok: true });
  });

  it('refuses when a match is loaded while the backup waits for the disk', async () => {
    const undo = useHeldDisk();
    try {
      const base = { program: 'ftc', eventKey: 'shop-a', source: 'openarena', confidence: 'authoritative', visibility: 'public' } as const;
      const sides = [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99903'] }];
      core.append({ ...base, type: 'match.scheduled', data: { matchKey: 'Q1', level: 'qualification', number: 1, fieldId: '1', scheduledStart: '2027-01-16T09:00:00.000-08:00', sides } } as never);
      disk.hold = true;
      const answer = core.prepareUpdate(true);
      expect(await within(answer, 200)).toBe('pending');
      core.append({ ...base, type: 'match.loaded', data: { matchKey: 'Q1', fieldId: '1', isReplay: false, sides } } as never);
      disk.release();
      expect(await answer).toContain('Qualification 1');
      await until(() => core.updateHold().match);
    } finally {
      undo();
    }
  });

  it('holds up no Stop All with a look at the disk: not for the heartbeat, a backup, or the banner', async () => {
    const real = { existsSync: fs.existsSync, readFileSync: fs.readFileSync, readdirSync: fs.readdirSync, statSync: fs.statSync } as Record<string, (...args: any[]) => any>;
    const looked: string[] = [];
    const folders = [join(dir, 'events'), join(dir, 'machine')];
    const desk = device();
    const backups = new BackupStore(join(dir, 'machine'), { defaultPath: join(dir, 'backups') });
    backups.target();
    for (const [name, call] of Object.entries(real)) Object.assign(fs, { [name]: (path: unknown, ...rest: unknown[]) => (folders.some((f) => String(path).startsWith(f)) && looked.push(`${name} ${String(path).slice(dir.length)}`), call(path, ...rest)) });
    syncBuiltinESMExports();
    try {
      // The heartbeat reads the other events again after a minute.
      const root = join(dir, 'events');
      await fs.promises.mkdir(join(root, 'today', 'logs'), { recursive: true });
      await fs.promises.writeFile(join(root, 'today', 'event.json'), JSON.stringify({ ...blankEvent(), ...EVENT, startDate: '2027-01-10', endDate: '2027-01-10', eventKey: 'd', wizardCompletedAt: '2026-12-20T12:00:00.000Z' }));
      const later = performance.now() + 61_000;
      vi.spyOn(performance, 'now').mockReturnValue(later);
      core.updateHold();
      expect(looked).toEqual([]);
      vi.restoreAllMocks();
      await until(() => core.updateHold().event === 'inProgress');
      expect(await backups.write(join(root, 'shop-a'), 'shop-a')).toMatchObject({ ok: true });
      expect(looked).toEqual([]);
      expect((await desk.post('/api/emergency/raise', { kind: 'hold', confirm: true })).status).toBe(200);
      expect((await desk.post('/api/robot/stop-all', {})).status).toBe(200);
      expect((await desk.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId })).status).toBe(200);
      expect(looked).toEqual([]);
    } finally {
      Object.assign(fs, real);
      syncBuiltinESMExports();
    }
  });

  it('sees the other events in the folder, and one it cannot read only while it is new', async () => {
    const root = join(dir, 'events');
    const put = (id: string, event: string) => {
      mkdirSync(join(root, id, 'logs'), { recursive: true });
      writeFileSync(join(root, id, 'event.json'), event);
      writeFileSync(join(root, id, 'logs', 'x.ndjson'), '');
    };
    const library = new EventLibrary({ root, machineDir: join(dir, 'machine') });
    put('setup-only', JSON.stringify({ ...blankEvent(), eventKey: 'b' }));
    put('closed-one', JSON.stringify({ ...blankEvent(), ...EVENT, eventKey: 'c', wizardCompletedAt: '2026-12-20T12:00:00.000Z' }));
    expect(await library.otherDays('shop-a')).toEqual([EVENT]);
    put('damaged', '{');
    expect(await library.otherDays('shop-a')).toEqual([EVENT, 'unknown']);
    const old = new Date(Date.now() - 8 * 86_400_000);
    utimesSync(join(root, 'damaged', 'logs', 'x.ndjson'), old, old);
    expect(await library.otherDays('shop-a')).toEqual([EVENT]);
    // The core reads them again before it says yes.
    put('today', JSON.stringify({ ...blankEvent(), ...EVENT, startDate: '2027-01-10', endDate: '2027-01-10', eventKey: 'd', wizardCompletedAt: '2026-12-20T12:00:00.000Z' }));
    expect(await core.prepareUpdate(false)).toBe(says('update.event'));
  });

  it('answers only an admin on this computer, and refuses under the banner', async () => {
    const admin = device();
    expect((await admin.post('/api/wizard/admin-code', { code: 'Kestrel-Harbor-42', confirm: 'Kestrel-Harbor-42' })).status).toBe(200);
    expect(await device().post('/api/update/check', {})).toMatchObject({ status: 401, body: { signIn: 'admin' } });
    expect((await admin.post('/api/update/check', {})).status).toBe(200);
    expect((await admin.post('/api/emergency/raise', { kind: 'evacuate', confirm: true })).status).toBe(200);
    expect(await admin.post('/api/update/check', {})).toMatchObject({ status: 409, body: { says: says('update.emergency') } });
    // How OpenArena updates may change then, but only by an admin.
    expect((await admin.post('/api/update/check', { settings: true })).status).toBe(200);
    expect(await device().post('/api/update/check', { settings: true })).toMatchObject({ status: 401, body: { signIn: 'admin' } });
    const backup = core.state().ops.lastBackup;
    expect(await core.prepareUpdate(true)).toBe(says('update.emergency'));
    expect(core.state().ops.lastBackup).toBe(backup);
  });
});
