/**
 * Opening another event when something goes wrong: a folder that cannot be
 * written, an emergency or a match in the middle of it, a damaged settings
 * file, and a disk that refuses. Staff always keep an event or the Events home.
 */

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blankEvent, says, type DeskInfo, type StoredEvent } from '@openarena/domain';
import type { CoreConfig } from '../src/config.js';
import type { RunningCore, StartOptions } from '../src/core.js';
import { EventLibrary, LIBRARY_SAYS } from '../src/desk/library.js';
import { openCore } from '../src/open.js';
import { Device } from './device.js';
import { logged } from './logged.js';

type Write = (fd: number, data: Uint8Array, offset: number, length: number) => number;
const real = vi.hoisted(() => ({ write: null as unknown as Write }));
/** Every write of more than `over` bytes to a file under the folder it names fails as on a full disk. `held`: a file no one else can read. */
const full = vi.hoisted(() => ({ under: null as string | null, over: 0, held: null as string | null, open: new Map<number, string>() }));
/** A folder another program holds, so it can be neither moved nor copied. */
const stuck = vi.hoisted(() => ({ folder: null as string | null }));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  real.write = fs.writeSync as unknown as Write;
  const refuseStuck = (from: unknown) => {
    if (stuck.folder && String(from) === stuck.folder) throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' });
  };
  const { laterToo } = await import('./disk.js');
  return laterToo(fs, {
    renameSync: (...args: Parameters<typeof fs.renameSync>) => {
      refuseStuck(args[0]);
      fs.renameSync(...args);
    },
    cpSync: (...args: Parameters<typeof fs.cpSync>) => {
      refuseStuck(args[0]);
      fs.cpSync(...args);
    },
    readFileSync: (...args: Parameters<typeof fs.readFileSync>) => {
      if (full.held && String(args[0]) === full.held) throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
      return fs.readFileSync(...args);
    },
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      const fd = fs.openSync(...args);
      full.open.set(fd, String(args[0]));
      return fd;
    },
    writeSync: (fd: number, data: Uint8Array | string, offset?: number, length?: number) => {
      const bytes = typeof data === 'string' ? Buffer.from(data) : data;
      if (full.under && bytes.length > full.over && full.open.get(fd)?.startsWith(full.under)) {
        // What still fits is written before the disk says no.
        if (full.over) real.write(fd, bytes, offset ?? 0, full.over);
        throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      }
      return real.write(fd, bytes, offset ?? 0, length ?? bytes.length - (offset ?? 0));
    },
  });
});

const ADMIN = 'Kestrel-Harbor-42';
let dir: string;
let root: string;
let machine: string;
let core: RunningCore | null = null;
let readOnly: string[] = [];

const config = (): CoreConfig => ({ dataDir: join(dir, 'unused'), settingsDir: machine, eventsDir: root, pinned: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'unconfigured', program: 'ftc', version: 'test', lan: false });
const boot = async (options: StartOptions = {}) => (core = await openCore(config(), { robotManualLoop: true, safetyAnswerMs: 5000, ...options }));
const restart = async (options: StartOptions = {}) => {
  await core!.close();
  core = null;
  return boot(options);
};
const readyEvent = (id: string): StoredEvent => ({ ...blankEvent(), eventKey: id, name: `Practice ${id}`, shortName: id, startDate: '2027-01-16', endDate: '2027-01-16', timeZone: 'America/Chicago', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', fieldSystemMode: 'allInOne', wizardCompletedAt: '2026-12-20T12:00:00.000Z' });
const library = () => new EventLibrary({ root, machineDir: machine });
const logFile = (id: string) => join(root, id, 'logs', `${encodeURIComponent(`openarena:${id}`)}.ndjson`);
const device = () => new Device(() => `http://127.0.0.1:${core!.port}`);
const desk = async (): Promise<DeskInfo> => (await device().get('/api/desk')).body as DeskInfo;
const types = () => core!.log.events.map((e) => e.type);
const lock = (file: string) => {
  chmodSync(file, 0o444);
  readOnly.push(file);
};
const signIn = async () => {
  const admin = device();
  expect((await admin.post('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN })).status).toBe(200);
  return admin;
};
/** Signs in when the admin code was set before a restart. */
const again = async () => {
  const admin = device();
  expect((await admin.post('/api/session', { role: 'admin', code: ADMIN })).status).toBe(200);
  return admin;
};
const teams = [
  { number: '99901', displayName: 'Gear Grinders', notes: 'Late load-in' },
  { number: '99902', displayName: 'Torque Turtles' },
];

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-switch-'));
  root = join(dir, 'events');
  machine = join(dir, 'machine');
  for (const id of ['shop-a', 'shop-b']) {
    mkdirSync(join(root, id, 'logs'), { recursive: true });
    writeFileSync(join(root, id, 'event.json'), JSON.stringify(readyEvent(id)));
  }
  await library().setCurrent('shop-a', null);
});
afterEach(async () => {
  full.under = null;
  full.over = 0;
  full.held = null;
  stuck.folder = null;
  await core?.close();
  core = null;
  for (const f of readOnly) if (existsSync(f)) chmodSync(f, 0o666);
  readOnly = [];
  rmSync(dir, { recursive: true, force: true });
});

describe('an event whose log cannot be written', () => {
  it('is not opened: the open event stays open, nobody is signed out, and the answer names the event and its folder', async () => {
    writeFileSync(logFile('shop-b'), '');
    lock(logFile('shop-b'));
    await boot();
    const admin = await signIn();
    const scorer = device();
    expect((await scorer.post('/api/session', { role: 'scorer', code: ADMIN })).status).toBe(200);
    const r = await admin.post('/api/events/open', { id: 'shop-b' });
    expect(r.status).toBe(409);
    expect(r.body.says).toContain('Practice shop-b');
    expect(r.body.says).toContain(join(root, 'shop-b'));
    expect(types()).not.toContain('desk.event.closed');
    expect((await scorer.get('/api/session')).body.session).toMatchObject({ role: 'scorer' });
    expect((await desk()).library!.restartPending).toBe(false);
    expect(library().current()).toBe('shop-a');
  });

  it('at a start, the Events home opens instead, says which event and folder, and any event can be opened from there', async () => {
    writeFileSync(logFile('shop-a'), '');
    lock(logFile('shop-a'));
    await boot();
    const info = (await desk()).library!;
    expect(info).toMatchObject({ home: true, currentId: null });
    expect(info.openFailed).toContain('Practice shop-a');
    expect(info.openFailed).toContain(join(root, 'shop-a'));
    const admin = await signIn();
    // Not shown as open, so it can be opened again once its folder is fixed.
    expect((await admin.get('/api/events')).body.events.map((e: { id: string; current: boolean }) => [e.id, e.current])).toEqual([
      ['shop-a', false],
      ['shop-b', false],
    ]);
    expect((await admin.post('/api/events/open', { id: 'shop-a' })).status).toBe(409);
    chmodSync(logFile('shop-a'), 0o666);
    // The same event opens by itself at the next start.
    await restart();
    expect(core!.log.stream).toBe('openarena:shop-a');
    expect((await desk()).library!.openFailed ?? null).toBeNull();
  });

  it('keeps its emergency banner on the screens while the Events home stands in for it, and raises it once', async () => {
    await boot();
    const d = device();
    expect((await d.post('/api/emergency/raise', { kind: 'evacuate', confirm: true })).status).toBe(200);
    await core!.close();
    lock(logFile('shop-a'));
    await boot();
    expect((await desk()).library!.home).toBe(true);
    expect(core!.state().alerts.emergency).toMatchObject({ kind: 'evacuate' });
    expect((await d.post('/api/emergency/clear', { confirm: true, id: core!.state().alerts.emergency?.eventId })).status).toBe(200);
    await restart();
    expect(core!.state().alerts.emergency).toBeNull();
    // Nor does it come back on its own when the event opens again. A new one stays up.
    chmodSync(logFile('shop-a'), 0o666);
    await restart();
    expect(core!.log.stream).toBe('openarena:shop-a');
    expect(core!.state().alerts.emergency).toBeNull();
    expect((await d.post('/api/emergency/raise', { kind: 'evacuate', confirm: true })).status).toBe(200);
    await restart();
    expect(core!.state().alerts.emergency).toMatchObject({ kind: 'evacuate' });
  });

  it('keeps the place of a storm shelter on the screens of the Events home', async () => {
    await boot();
    const admin = await signIn();
    expect((await admin.post('/api/event/settings', { settings: { shelterPlace: 'Gym B' } })).status).toBe(200);
    expect((await device().post('/api/emergency/raise', { kind: 'shelter', storm: true, confirm: true })).status).toBe(200);
    expect(core!.state().alerts.emergency).toMatchObject({ place: 'Gym B' });
    await core!.close();
    lock(logFile('shop-a'));
    await boot();
    expect(core!.state().alerts.emergency).toMatchObject({ kind: 'shelter', place: 'Gym B' });
  });

  it('an emergency raised on the Events home that stands in for it is still up after a restart', async () => {
    writeFileSync(logFile('shop-a'), '');
    lock(logFile('shop-a'));
    await boot();
    expect((await device().post('/api/emergency/raise', { kind: 'evacuate', confirm: true })).status).toBe(200);
    chmodSync(logFile('shop-a'), 0o666);
    await restart();
    expect((await desk()).library!.home).toBe(true);
    expect(core!.state().alerts.emergency).toMatchObject({ kind: 'evacuate' });
  });

  it('can be deleted from the Events home, and the next start does not look for it', async () => {
    writeFileSync(logFile('shop-a'), '');
    lock(logFile('shop-a'));
    await boot();
    const admin = await signIn();
    chmodSync(logFile('shop-a'), 0o666);
    expect((await admin.post('/api/events/delete', { id: 'shop-a', confirm: true, adminCode: ADMIN })).body).toMatchObject({ ok: true });
    mkdirSync(join(root, 'shop-a'));
    expect(library().current()).toBeNull();
  });
});

describe('the Events home that stands in for an event that could not be written', () => {
  /** Boots on shop-a with its log locked, and counts the restarts the core asks for. */
  const standIn = async () => {
    const asked = { times: 0 };
    lock(logFile('shop-a'));
    await boot({ requestRestart: () => (asked.times += 1), reopenMs: 40 });
    expect((await desk()).library).toMatchObject({ home: true });
    return asked;
  };
  const settle = () => new Promise((r) => setTimeout(r, 400));

  it('opens it again by itself once the disk works, with a Stop All and a banner that no log had yet', async () => {
    await boot();
    const admin = await signIn();
    expect((await admin.post('/api/practice/open', { sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: [] }] })).status).toBe(200);
    expect((await admin.post('/api/match/start', { matchKey: 'pm1' })).status).toBe(200);
    full.under = join(root, 'shop-a');
    expect((await admin.post('/api/robot/stop-all')).body).toMatchObject({ saved: false });
    expect((await device().post('/api/emergency/raise', { kind: 'evacuate', confirm: true })).body.ok).toBe(true);
    await core!.close();
    full.under = null;
    const asked = await standIn();
    expect(core!.state().alerts.emergency).toMatchObject({ kind: 'evacuate' });
    expect((await desk()).library!.openFailed).toBe(says('boot.eventReturns').replace('{event}', 'Practice shop-a').replace('{folder}', join(root, 'shop-a')));
    await settle();
    expect(asked.times).toBe(0);
    chmodSync(logFile('shop-a'), 0o666);
    await vi.waitFor(() => expect(asked.times).toBe(1), 10_000);
    await settle();
    expect(asked.times).toBe(1);
    await restart();
    expect(core!.log.stream).toBe('openarena:shop-a');
    expect(core!.log.damaged).toEqual([]);
    expect(core!.state().matches.byKey.pm1!.state).not.toBe('running');
    expect(core!.state().alerts.emergency).toMatchObject({ kind: 'evacuate' });
  });

  it('stays when staff raised a banner there or chose another event, and says to open the event by hand', async () => {
    await boot();
    await core!.close();
    let asked = await standIn();
    expect((await device().post('/api/emergency/raise', { kind: 'medical', confirm: true })).status).toBe(200);
    chmodSync(logFile('shop-a'), 0o666);
    await settle();
    expect(asked.times).toBe(0);
    expect((await desk()).library!.openFailed).toContain('then open the event again');
    expect((await device().post('/api/emergency/clear', { confirm: true, id: core!.state().alerts.emergency?.eventId })).status).toBe(200);
    await core!.close();
    await library().setCurrent('shop-a', null);
    asked = await standIn();
    const admin = await signIn();
    expect((await admin.post('/api/events/open', { id: 'shop-b' })).status).toBe(200);
    chmodSync(logFile('shop-a'), 0o666);
    await settle();
    expect(asked.times).toBe(0);
    expect(library().current()).toBe('shop-b');
  });

  it('waits longer each time when the event still does not open', async () => {
    await boot();
    await core!.close();
    const asked = await standIn();
    chmodSync(logFile('shop-a'), 0o666);
    await vi.waitFor(() => expect(asked.times).toBe(1), 10_000);
    expect(JSON.parse(readFileSync(join(machine, 'reopen.json'), 'utf8'))).toMatchObject({ id: 'shop-a', tries: 1 });
    await core!.close();
    const again = await standIn();
    chmodSync(logFile('shop-a'), 0o666);
    await vi.waitFor(() => expect(again.times).toBe(1), 10_000);
    expect(JSON.parse(readFileSync(join(machine, 'reopen.json'), 'utf8'))).toMatchObject({ id: 'shop-a', tries: 2 });
  });
});

describe('what staff do on the Events home while it stands in', () => {
  const sides = [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: [] }];
  const matchState = (key: string) => core!.state().matches.byKey[key]!.state;
  /** A match runs in shop-a, and the core stops while its log cannot be written. */
  const withMatch = async (options: StartOptions = {}) => {
    await boot();
    const admin = await signIn();
    expect((await admin.post('/api/practice/open', { sides })).status).toBe(200);
    expect((await admin.post('/api/match/start', { matchKey: 'pm1' })).status).toBe(200);
    await core!.close();
    lock(logFile('shop-a'));
    await boot(options);
    expect((await desk()).library).toMatchObject({ home: true });
    return admin;
  };

  it('a Stop All there also stops the match of the event, and never a later one', async () => {
    const admin = await withMatch();
    const r = (await admin.post('/api/robot/stop-all')).body;
    expect(r).toMatchObject({ ok: true });
    expect(r.saved).toBeUndefined();
    expect(r.waits).toEqual({ saved: true, says: 'It stops Practice 1 in Practice shop-a as soon as that event opens again.' });
    chmodSync(logFile('shop-a'), 0o666);
    await restart();
    expect(core!.log.stream).toBe('openarena:shop-a');
    expect(matchState('pm1')).toBe('aborted');
    expect(core!.timer.active).toEqual([]);
    expect(logged(core!).find((e) => e.type === 'match.aborted')!.data).toMatchObject({ matchKey: 'pm1', cause: 'stopAll' });
    expect((await admin.post('/api/practice/discard', { matchKey: 'pm1' })).status).toBe(200);
    expect((await admin.post('/api/practice/open', { sides })).status).toBe(200);
    expect((await admin.post('/api/match/start', { matchKey: 'pm2' })).status).toBe(200);
    await restart();
    expect(matchState('pm2')).toBe('running');
  });

  it('a Stop All there stops the match also when the clock was set back, and says so', async () => {
    const admin = await withMatch({ now: () => new Date(Date.now() - 60_000) });
    expect((await admin.post('/api/robot/stop-all')).body.waits).toMatchObject({ saved: true });
    chmodSync(logFile('shop-a'), 0o666);
    await restart();
    expect(matchState('pm1')).toBe('aborted');
  });

  it('a Stop All there for no event, with the clock ahead, never stops a later match', async () => {
    await library().setCurrent(null, null);
    await boot({ now: () => new Date(Date.now() + 60_000) });
    const admin = await signIn();
    expect((await admin.post('/api/robot/stop-all')).body).toMatchObject({ ok: true });
    await core!.close();
    await library().setCurrent('shop-a', null);
    await boot();
    expect((await admin.post('/api/practice/open', { sides })).status).toBe(200);
    expect((await admin.post('/api/match/start', { matchKey: 'pm1' })).status).toBe(200);
    await restart();
    expect(matchState('pm1')).toBe('running');
  });

  it('a Stop All there for an event with a log that cannot be read stops its match, and none that starts later', async () => {
    await boot();
    const admin = await signIn();
    const start = async (matchKey: string) => {
      expect((await admin.post('/api/practice/open', { sides })).status).toBe(200);
      expect((await admin.post('/api/match/start', { matchKey })).status).toBe(200);
    };
    await start('pm1');
    await core!.close();
    lock(logFile('shop-a'));
    full.held = logFile('shop-a');
    // Ahead, but not so far that the clock of the match had run out.
    await boot({ now: () => new Date(Date.now() + 20_000) });
    expect((await admin.post('/api/robot/stop-all')).body.waits).toMatchObject({ saved: true });
    full.held = null;
    chmodSync(logFile('shop-a'), 0o666);
    await restart();
    expect(matchState('pm1')).toBe('aborted');
    expect((await admin.post('/api/practice/discard', { matchKey: 'pm1' })).status).toBe(200);
    await start('pm2');
    await restart();
    expect(matchState('pm2')).toBe('running');
  });

  it('a banner raised in the event after the clock was set back is shown there too', async () => {
    await boot();
    const d = device();
    const press = async (what: string, body: object = {}) => expect((await d.post(`/api/emergency/${what}`, { confirm: true, id: core!.state().alerts.emergency?.eventId, ...body })).status).toBe(200);
    await press('raise', { kind: 'evacuate' });
    await core!.close();
    lock(logFile('shop-a'));
    await boot();
    await press('clear');
    chmodSync(logFile('shop-a'), 0o666);
    await core!.close();
    const now = () => new Date(Date.now() - 600_000);
    await boot({ now });
    expect(core!.state().alerts.emergency).toBeNull();
    await press('raise', { kind: 'medical' });
    await core!.close();
    lock(logFile('shop-a'));
    await boot({ now });
    expect((await desk()).library!.home).toBe(true);
    expect(core!.state().alerts.emergency).toMatchObject({ kind: 'medical' });
    // Cleared there, it stays cleared.
    await press('clear');
    await restart({ now });
    expect(core!.state().alerts.emergency).toBeNull();
  });

  it('without a Stop All, or with one after the clock ran out, the match goes on to its end', async () => {
    const admin = await withMatch({ now: () => new Date(Date.now() + 3_600_000) });
    const r = (await admin.post('/api/robot/stop-all')).body;
    expect(r).toMatchObject({ ok: true });
    // Its clock had run out, so there is no match left to stop.
    expect(r.waits).toBeUndefined();
    chmodSync(logFile('shop-a'), 0o666);
    await restart();
    expect(matchState('pm1')).toBe('running');
  });

  it('a Stop All there says it stops any match when the log of the event cannot be read', async () => {
    await boot();
    await core!.close();
    lock(logFile('shop-a'));
    full.held = logFile('shop-a');
    await boot();
    expect((await desk()).library).toMatchObject({ home: true });
    expect((await device().post('/api/robot/stop-all')).body.waits).toEqual({ saved: true, says: 'It stops any running match in Practice shop-a as soon as that event opens again.' });
  });

  it('a Stop All there names no match when the event had none running', async () => {
    await boot();
    await core!.close();
    lock(logFile('shop-a'));
    await boot();
    expect((await device().post('/api/robot/stop-all')).body).not.toHaveProperty('waits');
  });

  it('a Stop All that could not be kept for the event says so, and the event waits until it is', async () => {
    const asked = { times: 0 };
    const admin = await withMatch({ requestRestart: () => (asked.times += 1), reopenMs: 40 });
    full.under = join(machine, 'home-stops.json');
    const r = (await admin.post('/api/robot/stop-all')).body;
    expect(r).toMatchObject({ ok: true, saved: false, waits: { saved: false } });
    expect(r.waits.says).toMatch(/^This Stop All is not saved, so Practice 1 in Practice shop-a may go on when that event opens again\. Free disk space/);
    expect(core!.restartLoses()).toBe(true);
    chmodSync(logFile('shop-a'), 0o666);
    await new Promise((r) => setTimeout(r, 400));
    expect(asked.times).toBe(0);
    full.under = null;
    await vi.waitFor(() => expect(asked.times).toBe(1), 10_000);
    await restart();
    expect(matchState('pm1')).toBe('aborted');
  });

  it('the banner it shows for the event goes when the event clears it, and stays while the event has it up', async () => {
    await boot();
    expect((await device().post('/api/emergency/raise', { kind: 'evacuate', confirm: true })).status).toBe(200);
    for (let i = 0; i < 2; i += 1) {
      await core!.close();
      lock(logFile('shop-a'));
      await boot();
      expect((await desk()).library!.home).toBe(true);
      expect(core!.state().alerts.emergency).toMatchObject({ kind: 'evacuate' });
      chmodSync(logFile('shop-a'), 0o666);
      await restart();
      expect(core!.state().alerts.emergency).toMatchObject({ kind: 'evacuate' });
    }
    expect((await device().post('/api/emergency/clear', { confirm: true, id: core!.state().alerts.emergency?.eventId })).status).toBe(200);
    await core!.close();
    lock(logFile('shop-a'));
    await boot();
    expect((await desk()).library!.home).toBe(true);
    expect(core!.state().alerts.emergency).toBeNull();
    // A new one in the event is shown again, and one staff raise here stays.
    chmodSync(logFile('shop-a'), 0o666);
    await restart();
    expect((await device().post('/api/emergency/raise', { kind: 'shelter', confirm: true })).status).toBe(200);
    await core!.close();
    lock(logFile('shop-a'));
    await boot();
    expect(core!.state().alerts.emergency).toMatchObject({ kind: 'shelter' });
    chmodSync(logFile('shop-a'), 0o666);
    await restart();
    expect((await device().post('/api/emergency/clear', { confirm: true, id: core!.state().alerts.emergency?.eventId })).status).toBe(200);
    const admin = await signIn();
    expect((await admin.post('/api/events/close', { confirm: true })).status).toBe(200);
    await restart();
    expect((await desk()).library!.home).toBe(true);
    expect(core!.state().alerts.emergency).toBeNull();
    expect((await device().post('/api/emergency/raise', { kind: 'medical', confirm: true })).status).toBe(200);
    await restart();
    expect(core!.state().alerts.emergency).toMatchObject({ kind: 'medical' });
  });

  it('opens the event again by itself when the disk took only the first entry of the start', async () => {
    let asked = 0;
    // The start of the log fits in this many bytes, and the settings of the event do not.
    Object.assign(full, { under: logFile('shop-a'), over: 450 });
    await boot({ requestRestart: () => (asked += 1), reopenMs: 40 });
    expect(readFileSync(logFile('shop-a'), 'utf8')).toContain('log.opened');
    expect((await desk()).library).toMatchObject({ home: true, openFailed: says('boot.eventReturns').replace('{event}', 'Practice shop-a').replace('{folder}', join(root, 'shop-a')) });
    Object.assign(full, { under: null, over: 0 });
    await vi.waitFor(() => expect(asked).toBe(1), 10_000);
    await restart();
    expect(core!.log.stream).toBe('openarena:shop-a');
    expect(core!.log.damaged).toEqual([]);
  });

  it.each(['a few bytes free', 'event.json held by another program'])('does not restart for an event that still could not open (%s)', async (why) => {
    await boot();
    await core!.close();
    let asked = 0;
    if (why === 'a few bytes free') Object.assign(full, { under: join(root, 'shop-a'), over: 60 });
    else full.held = join(root, 'shop-a', 'event.json');
    const before = readFileSync(logFile('shop-a'), 'utf8');
    await boot({ requestRestart: () => (asked += 1), reopenMs: 40 });
    expect((await desk()).library!.home).toBe(true);
    await new Promise((r) => setTimeout(r, 400));
    expect(asked).toBe(0);
    expect(readFileSync(logFile('shop-a'), 'utf8')).toBe(before);
    Object.assign(full, { under: null, over: 0, held: null });
    await vi.waitFor(() => expect(asked).toBe(1), 10_000);
  });
});

describe('between choosing another event and the restart', () => {
  it.each(['open', 'new', 'close'])('an emergency keeps this event open with its banner up (%s)', async (kind) => {
    let asked = 0;
    await boot({ requestRestart: () => (asked += 1), switchRestartMs: 150 });
    const admin = await signIn();
    expect((await admin.post(`/api/events/${kind}`, { id: 'shop-b' })).status).toBe(200);
    expect((await device().post('/api/emergency/raise', { kind: 'evacuate', confirm: true })).body).toMatchObject({ ok: true });
    // The page that chose the event goes on to the restart.
    expect(await admin.post('/api/core/restart', {})).toMatchObject({ status: 409, body: { says: says('events.switchCalledOff') } });
    await new Promise((r) => setTimeout(r, 500));
    expect(asked).toBe(0);
    expect((await desk()).library).toMatchObject({ restartPending: false, switchCalledOff: true });
    expect(readdirSync(root).sort()).toEqual(['shop-a', 'shop-b']);
    // The desktop app may restart the core all the same.
    await restart();
    expect(core!.log.stream).toBe('openarena:shop-a');
    expect(core!.state().alerts.emergency).toMatchObject({ kind: 'evacuate' });
    // Once it is cleared, the event can be chosen again.
    expect((await admin.post('/api/emergency/clear', { confirm: true, id: core!.state().alerts.emergency?.eventId })).status).toBe(200);
    expect((await admin.post('/api/events/open', { id: 'shop-b' })).status).toBe(200);
  });

  it('an emergency raised while the robot stops ends the switch', async () => {
    await boot();
    const admin = await signIn();
    const stop = core!.robot.stopForClose.bind(core!.robot);
    core!.robot.stopForClose = async (o) => {
      await device().post('/api/emergency/raise', { kind: 'medical', confirm: true });
      return stop(o);
    };
    expect((await admin.post('/api/events/open', { id: 'shop-b' })).body).toMatchObject({ ok: false, says: LIBRARY_SAYS.emergency });
    core!.robot.stopForClose = stop;
    expect(library().current()).toBe('shop-a');
    expect((await desk()).library!.restartPending).toBe(false);
  });

  it('an emergency still wins when the settings folder cannot be written at that moment', async () => {
    await boot();
    const admin = await signIn();
    expect((await admin.post('/api/events/open', { id: 'shop-b' })).status).toBe(200);
    full.under = machine;
    expect((await device().post('/api/emergency/raise', { kind: 'shelter', confirm: true })).body).toMatchObject({ ok: true });
    expect(core!.restartLoses()).toBe(true);
    full.under = null;
    await restart();
    expect(core!.log.stream).toBe('openarena:shop-a');
    expect(core!.state().alerts.emergency).toMatchObject({ kind: 'shelter' });
  });

  it('no match loads or starts', async () => {
    await boot();
    const admin = await signIn();
    const sides = [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: [] }];
    expect((await admin.post('/api/practice/open', { sides })).status).toBe(200);
    expect((await admin.post('/api/events/open', { id: 'shop-b' })).status).toBe(200);
    const no = { status: 409, body: { says: says('events.closingNoMatch') } };
    expect(await device().post('/api/match/start', { matchKey: 'pm1' })).toMatchObject(no);
    expect(await device().post('/api/match/load', { matchKey: 'pm1' })).toMatchObject(no);
    expect(await device().post('/api/practice/open', { sides })).toMatchObject(no);
    expect(await device().post('/api/practice/again', { matchKey: 'pm1' })).toMatchObject(no);
    expect(core!.state().matches.byKey.pm1!.state).toBe('loaded');
  });
});

describe('a damaged settings file', () => {
  const eventFile = () => join(root, 'shop-a', 'event.json');
  const teamsFile = () => join(root, 'shop-a', 'teams.json');
  const keptOf = (name: string) => readdirSync(join(root, 'shop-a')).filter((f) => f.startsWith(`${name}-damaged-`));
  const withTeams = async () => {
    await boot();
    const admin = await signIn();
    expect((await admin.post('/api/teams/save', { teams })).status).toBe(200);
    expect((await admin.post('/api/backup/now')).status).toBe(200);
    await core!.close();
    core = null;
  };

  it.each([
    ['cut short', (t: string) => t.slice(0, 200)],
    ['empty', () => ''],
    ['zeros', () => '\0\0\0\0'],
    ['not settings', () => 'null'],
  ])('event.json (%s) comes back from the event log, and the damaged file is kept', async (_how, damage) => {
    await withTeams();
    const before = JSON.parse(readFileSync(eventFile(), 'utf8')) as StoredEvent;
    const bad = damage(readFileSync(eventFile(), 'utf8'));
    writeFileSync(eventFile(), bad);
    await boot();
    const info = await desk();
    expect(core!.log.stream).toBe('openarena:shop-a');
    expect(info.event).toMatchObject({ ...before, wizardCompletedAt: expect.any(String) });
    expect(info.wizard.needed).toBe(false);
    expect(info.teams).toHaveLength(2);
    const [kept] = keptOf('event');
    expect(readFileSync(join(root, 'shop-a', kept!), 'utf8')).toBe(bad);
    expect(info.health.setupRepairs).toEqual([{ file: 'event.json', keptAs: kept, fromLog: true }]);
    // It is whole again, so a later start has nothing to say.
    await restart();
    expect((await desk()).health.setupRepairs).toEqual([]);
    expect(keptOf('event')).toHaveLength(1);
  });

  it.each([['cut short', '{"bindings":[{"addr'], ['empty', ''], ['zeros', '\0\0\0\0'], ['not settings', 'null']])('a damaged file of this computer (%s) is kept, and the desk says so, never an empty one in silence', async (_how, bad) => {
    writeFileSync(join(machine, 'settings.json'), bad);
    await boot();
    const kept = (name: string) => readdirSync(machine).filter((f) => f.startsWith(`${name}-damaged-`));
    expect((await desk()).health.setupRepairs).toEqual([{ file: 'settings.json', keptAs: kept('settings')[0], fromLog: false }]);
    expect(readFileSync(join(machine, kept('settings')[0]!), 'utf8')).toBe(bad);
    await restart();
    expect((await desk()).health.setupRepairs).toEqual([]);
    // Which event was open is lost with the other file: the Events home opens and says so.
    await core!.close();
    core = null;
    writeFileSync(join(machine, 'library.json'), bad);
    await boot();
    const info = await desk();
    expect(info.library).toMatchObject({ home: true });
    expect(info.health.setupRepairs).toEqual([{ file: 'library.json', keptAs: kept('library')[0], fromLog: false }]);
    expect(readFileSync(join(machine, kept('library')[0]!), 'utf8')).toBe(bad);
    // A later start has nothing to say, and nothing is lost.
    await restart();
    expect((await desk()).health.setupRepairs).toEqual([]);
    expect(kept('library')).toHaveLength(1);
  });

  it('a damaged settings file is told on the Events home too, when the event cannot open either', async () => {
    writeFileSync(join(machine, 'settings.json'), '');
    for (const f of readdirSync(join(root, 'shop-a', 'logs'))) rmSync(join(root, 'shop-a', 'logs', f));
    writeFileSync(eventFile(), '{ not json');
    await boot();
    const info = await desk();
    expect(info.library?.openFailed).toContain('event.json, is damaged');
    expect(info.health.setupRepairs).toMatchObject([{ file: 'settings.json' }]);
  });

  it('an event that is not open is listed by the name in its log, and opening it repairs its settings file', async () => {
    await withTeams();
    const bad = readFileSync(eventFile(), 'utf8').slice(0, 40);
    writeFileSync(eventFile(), bad);
    await library().setCurrent('shop-b', null);
    await boot({ requestRestart: () => undefined });
    const admin = await again();
    const rows = (await admin.get('/api/events')).body.events as Array<{ id: string }>;
    expect(rows.find((e) => e.id === 'shop-a')).toMatchObject({ status: 'damaged', repairable: true, name: 'Practice shop-a', eventKey: 'shop-a', keyClash: false });
    // The delete box finds the backup by the key in the log.
    const { details } = (await admin.get('/api/events/details?id=shop-a')).body;
    expect(details.backup).toMatchObject({ path: expect.stringContaining('openarena-backup-shop-a') });
    expect(details.backupUnknown).toBeUndefined();
    const r = await admin.post('/api/events/open', { id: 'shop-a' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    await restart();
    expect(core!.log.stream).toBe('openarena:shop-a');
    const info = await desk();
    expect(info.event).toMatchObject({ name: 'Practice shop-a', eventKey: 'shop-a' });
    expect(info.health.setupRepairs).toEqual([{ file: 'event.json', keptAs: keptOf('event')[0], fromLog: true }]);
    expect(readFileSync(join(root, 'shop-a', keptOf('event')[0]!), 'utf8')).toBe(bad);
  });

  it('is still refused when the log has no copy, or another event has its key', async () => {
    await withTeams();
    writeFileSync(eventFile(), '{');
    writeFileSync(join(root, 'shop-b', 'event.json'), JSON.stringify(readyEvent('shop-a')));
    mkdirSync(join(root, 'shop-c'));
    writeFileSync(join(root, 'shop-c', 'event.json'), '{');
    await library().setCurrent(null, null);
    await boot();
    const admin = await again();
    const twin = await admin.post('/api/events/open', { id: 'shop-a' });
    expect(twin).toMatchObject({ status: 409, body: { says: LIBRARY_SAYS.duplicateKey('shop-a') } });
    // The healthy one, such as a backup restored in its own folder, opens as before.
    const rows = (await admin.get('/api/events')).body.events as Array<{ id: string; keyClash: boolean }>;
    expect(rows.map((e) => [e.id, e.keyClash])).toEqual([['shop-a', true], ['shop-b', false], ['shop-c', false]]);
    expect(await admin.post('/api/events/open', { id: 'shop-c' })).toMatchObject({ status: 409, body: { says: LIBRARY_SAYS.damaged } });
    expect((await admin.get('/api/events/details?id=shop-c')).body.details).toMatchObject({ backup: null, backupUnknown: true });
  });

  it('event.json with nothing in the log never opens as a new event: the Events home names it, and the file is untouched', async () => {
    writeFileSync(eventFile(), '{"eventKey":"shop');
    await boot();
    const info = (await desk()).library!;
    expect(info.home).toBe(true);
    expect(info.openFailed).toContain(join(root, 'shop-a'));
    const admin = await signIn();
    expect((await admin.get('/api/events')).body.events.find((e: { id: string }) => e.id === 'shop-a')).toMatchObject({ status: 'damaged' });
    expect((await admin.post('/api/event/settings', { settings: { name: 'X' } })).status).toBe(409);
    expect(readFileSync(eventFile(), 'utf8')).toBe('{"eventKey":"shop');
  });

  it('teams.json comes back from the event log instead of emptying the team list', async () => {
    await withTeams();
    writeFileSync(teamsFile(), '[{"number":"999');
    await boot();
    const info = await desk();
    expect(info.teams.map((t) => [t.number, t.displayName])).toEqual([['99901', 'Gear Grinders'], ['99902', 'Torque Turtles']]);
    expect(core!.state().teams.order).toEqual(['99901', '99902']);
    const [kept] = keptOf('teams');
    expect(info.health.setupRepairs).toEqual([{ file: 'teams.json', keptAs: kept, fromLog: true }]);
    expect(JSON.parse(readFileSync(teamsFile(), 'utf8'))).toHaveLength(2);
  });
});

describe('a setup file that is missing or empty at a start', () => {
  const file = (name: string) => join(root, 'shop-a', name);
  const withTeams = async () => {
    await boot();
    expect((await (await signIn()).post('/api/teams/save', { teams })).status).toBe(200);
    await core!.close();
    core = null;
  };
  const listsInLog = () => core!.log.events.filter((e) => e.type === 'desk.teams.set').map((e) => (e.data.teams as unknown[]).length);

  it.each([
    ['event.json missing', 'event.json', null],
    ['event.json holding {}', 'event.json', '{}'],
    ['teams.json missing', 'teams.json', null],
    ['teams.json holding an empty list', 'teams.json', '[]'],
  ])('%s: it comes back from the event log, and the desk says so', async (_how, name, text) => {
    await withTeams();
    if (text === null) rmSync(file(name));
    else writeFileSync(file(name), text);
    if (name === 'event.json') expect(library().list().find((e) => e.id === 'shop-a')).toMatchObject({ status: 'damaged', repairable: true, name: 'Practice shop-a' });
    await boot();
    const info = await desk();
    expect(core!.log.stream).toBe('openarena:shop-a');
    expect(info.wizard.needed).toBe(false);
    expect(info.event).toMatchObject({ name: 'Practice shop-a' });
    expect(info.teams.map((t) => t.displayName)).toEqual(['Gear Grinders', 'Torque Turtles']);
    expect(info.health.setupRepairs).toEqual([{ file: name, keptAs: null, fromLog: true }]);
    expect(listsInLog()).toEqual([2]);
    await restart();
    expect((await desk()).health.setupRepairs).toEqual([]);
  });

  it('event.json missing: the settings logged last come back, also when the clock was set back before them', async () => {
    let clock = Date.parse('2027-01-16T15:00:00.000Z');
    await boot({ now: () => new Date(clock) });
    const admin = await signIn();
    const name = async (text: string) => {
      const r = await admin.post('/api/event/settings', { settings: { eventKey: 'shop-a', name: text, shortName: 'shop-a', startDate: '2027-01-16', endDate: '2027-01-16', timeZone: 'America/Chicago', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Shop', fields: [{ fieldId: '1', label: 'Field 1' }] } });
      expect(r.status, JSON.stringify(r.body)).toBe(200);
    };
    await name('Old name');
    clock -= 3_600_000;
    await name('New name');
    await core!.close();
    core = null;
    rmSync(file('event.json'));
    expect(library().list().find((e) => e.id === 'shop-a')).toMatchObject({ name: 'New name' });
    await boot({ now: () => new Date(clock) });
    expect((await desk()).event).toMatchObject({ name: 'New name' });
    const logged = core!.log.events.filter((e) => e.type === 'desk.event.set').map((e) => (e.data.settings as { name: string }).name);
    expect(logged.at(-1)).toBe('New name');
  });

  it('a new event with neither, and an event that never had teams, start as before', async () => {
    await boot();
    expect((await desk()).health.setupRepairs).toEqual([]);
    await core!.close();
    rmSync(join(root, 'shop-b', 'event.json'));
    await library().setCurrent('shop-b', null);
    await boot();
    expect((await desk()).wizard.needed).toBe(true);
    expect((await desk()).health.setupRepairs).toEqual([]);
  });

  it('a list a person emptied stays empty', async () => {
    await withTeams();
    await boot();
    expect((await (await again()).post('/api/teams/save', { teams: [] })).status).toBe(200);
    await restart();
    expect((await desk()).teams).toEqual([]);
    expect(listsInLog()).toEqual([2, 0]);
  });
});

describe('an event a restore moved aside that cannot go back yet', () => {
  it('never opens as an empty event: the Events home names it, and it goes back once its folder is free', async () => {
    await boot();
    await signIn();
    await core!.close();
    core = null;
    // As after a power cut in the middle of the swap.
    const aside = join(root, 'shop-a-before-restore-1798046611078');
    renameSync(join(root, 'shop-a'), aside);
    writeFileSync(join(machine, 'restore-pending.json'), JSON.stringify({ id: 'x', path: join(dir, 'usb'), dataDir: join(root, 'shop-a'), label: 'usb', run: { step: 'back', movedTo: 'shop-a-before-restore-1798046611078' } }));
    stuck.folder = aside;
    for (let start = 0; start < 2; start += 1) {
      await boot();
      expect((await desk()).library).toMatchObject({ home: true });
      expect((await desk()).library!.openFailed).toContain('Practice shop-a');
      expect((await desk()).library!.openFailed).toContain(aside);
      expect(existsSync(aside)).toBe(true);
      expect(readdirSync(join(root, 'shop-a'))).toEqual([]);
      // Opened by hand, it does not open empty either.
      const r = await (await again()).post('/api/events/open', { id: 'shop-a' });
      expect(r.status).toBe(409);
      expect(r.body.says).toContain(aside);
      expect(readdirSync(join(root, 'shop-a'))).toEqual([]);
      await core!.close();
      core = null;
    }
    let asked = 0;
    await boot({ reopenMs: 5, requestRestart: () => void (asked += 1) });
    await new Promise((r) => setTimeout(r, 200));
    expect(asked).toBe(0);
    stuck.folder = null;
    await vi.waitFor(() => expect(asked).toBe(1), { timeout: 5000 });
    await restart();
    expect(core!.log.stream).toBe('openarena:shop-a');
    expect((await desk()).event).toMatchObject({ name: 'Practice shop-a' });
    expect((await desk()).library).toMatchObject({ home: false, currentId: 'shop-a' });
    expect(existsSync(aside)).toBe(false);
    expect(JSON.parse(readFileSync(join(machine, 'restore-pending.json'), 'utf8')).run).toBeUndefined();
    expect(types()).toContain('desk.config.changed');
  });
});

describe('a disk that refuses writes', () => {
  it.each(['open', 'new', 'close'])('a failed switch changes nothing: no sign-out, no stopped match, and no empty event (%s)', async (kind) => {
    await boot();
    const admin = await signIn();
    const scorer = device();
    expect((await scorer.post('/api/session', { role: 'scorer', code: ADMIN })).status).toBe(200);
    expect((await admin.post('/api/practice/open', { sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: [] }] })).status).toBe(200);
    expect((await admin.post('/api/match/start', { matchKey: 'pm1' })).status).toBe(200);
    full.under = root;
    for (let i = 0; i < 2; i += 1) {
      const r = await admin.post(`/api/events/${kind}`, { id: 'shop-b' });
      expect(r.status).toBe(500);
      expect(r.body.says).toBe(says('events.staysOpen'));
    }
    full.under = null;
    expect(core!.state().matches.byKey.pm1!.state).toBe('running');
    expect((await scorer.get('/api/session')).body.session).toMatchObject({ role: 'scorer' });
    expect((await admin.get('/api/session')).body.session).toMatchObject({ role: 'admin' });
    expect((await admin.get('/api/events')).body.events.map((e: { id: string }) => e.id)).toEqual(['shop-a', 'shop-b']);
    expect((await desk()).library!.restartPending).toBe(false);
    expect((await admin.post(`/api/events/${kind}`, { id: 'shop-b' })).status).toBe(200);
  });

  it.each(['open', 'new', 'close'])('a failed save of the choice changes nothing either (%s)', async (kind) => {
    await boot();
    const admin = await signIn();
    full.under = join(machine, 'library.json');
    expect(await admin.post(`/api/events/${kind}`, { id: 'shop-b' })).toEqual({ status: 500, body: { ok: false, says: says('setup.notSaved') } });
    full.under = null;
    expect(types()).not.toContain('desk.event.closed');
    expect(readdirSync(root).sort()).toEqual(['shop-a', 'shop-b']);
    expect((await admin.get('/api/session')).body.session).toMatchObject({ role: 'admin' });
  });

  it('a refused team or event change is not kept anywhere, and the answer names the disk', async () => {
    await boot();
    const admin = await signIn();
    expect((await admin.post('/api/teams/save', { teams })).status).toBe(200);
    full.under = root;
    const saves = [
      await admin.post('/api/teams/save', { teams: [{ ...teams[0], displayName: 'Refused' }, teams[1]] }),
      await admin.post('/api/teams/import', { csv: 'number,displayName\n99903,Refused\n' }),
      await admin.post('/api/event/settings', { settings: { name: 'Refused' } }),
    ];
    for (const r of saves) expect(r).toEqual({ status: 500, body: { ok: false, says: says('setup.notSaved') } });
    full.under = null;
    const info = await desk();
    expect(info.teams.map((t) => t.displayName)).toEqual(['Gear Grinders', 'Torque Turtles']);
    expect(info.event!.name).toBe('Practice shop-a');
    expect((await admin.post('/api/wizard/finish', {})).status).toBe(200);
    expect(JSON.stringify(core!.state())).not.toContain('Refused');
  });

  it('a refused change to this computer is not in force: robot control stays off and the network stays as it was', async () => {
    await boot();
    const admin = await signIn();
    const before = structuredClone(core!.machine.settings);
    full.under = machine;
    const saves = [
      await admin.post('/api/settings/experimental', { ftcRobotControlUnverified: true, acknowledgeUnverified: true, adminCode: ADMIN }),
      await admin.post('/api/settings/network', { bindings: [], port: 9123 }),
    ];
    full.under = null;
    for (const r of saves) expect(r).toEqual({ status: 500, body: { ok: false, says: says('setup.notSaved') } });
    expect(core!.machine.settings).toEqual(before);
  });

  it('a refused mode switch leaves the log and the settings in the same mode', async () => {
    await boot();
    const admin = await signIn();
    const { source } = (await desk()).programs.find((p) => p.programId === 'ftc')!.fieldSystems[0]!;
    full.under = join(root, 'shop-a', 'event.json');
    expect((await admin.post('/api/event/mode', { mode: 'linked', fieldSystem: source, reason: 'The field system arrived.', adminCode: ADMIN })).body).toMatchObject({ ok: false, says: says('setup.notSaved') });
    full.under = logFile('shop-a');
    expect((await admin.post('/api/event/mode', { mode: 'linked', fieldSystem: source, reason: 'The field system arrived.', adminCode: ADMIN })).body.ok).toBe(false);
    full.under = null;
    expect(core!.state().mode.fieldMode).toBe('allInOne');
    expect((await desk()).event!.fieldSystemMode).toBe('allInOne');
    expect(JSON.parse(readFileSync(join(root, 'shop-a', 'event.json'), 'utf8'))).toMatchObject({ fieldSystemMode: 'allInOne' });
  });
});
