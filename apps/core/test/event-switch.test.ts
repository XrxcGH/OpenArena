/**
 * Opening another event when something goes wrong: a folder that cannot be
 * written, an emergency or a match in the middle of it, a damaged settings
 * file, and a disk that refuses. Staff always keep an event or the Events home.
 */

import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { blankEvent, says, type DeskInfo, type StoredEvent } from '@openarena/domain';
import type { CoreConfig } from '../src/config.js';
import type { RunningCore, StartOptions } from '../src/core.js';
import { EventLibrary, LIBRARY_SAYS } from '../src/desk/library.js';
import { openCore } from '../src/open.js';
import { Device } from './device.js';

type Write = (fd: number, data: Uint8Array, offset: number, length: number) => number;
const real = vi.hoisted(() => ({ write: null as unknown as Write }));
/** While `on`, every write to a file under a folder it names fails as on a full disk. */
const full = vi.hoisted(() => ({ under: null as string | null, open: new Map<number, string>() }));

vi.mock('node:fs', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs')>();
  real.write = fs.writeSync as unknown as Write;
  return {
    ...fs,
    openSync: (...args: Parameters<typeof fs.openSync>) => {
      const fd = fs.openSync(...args);
      full.open.set(fd, String(args[0]));
      return fd;
    },
    writeSync: (fd: number, data: Uint8Array | string, offset?: number, length?: number) => {
      const bytes = typeof data === 'string' ? Buffer.from(data) : data;
      if (full.under && full.open.get(fd)?.startsWith(full.under)) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      return real.write(fd, bytes, offset ?? 0, length ?? bytes.length - (offset ?? 0));
    },
  };
});

const ADMIN = 'Kestrel-Harbor-42';
let dir: string;
let root: string;
let machine: string;
let core: RunningCore | null = null;
let readOnly: string[] = [];

const config = (): CoreConfig => ({ dataDir: join(dir, 'unused'), settingsDir: machine, eventsDir: root, pinned: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'unconfigured', program: 'ftc', version: 'test', lan: false });
const boot = async (options: StartOptions = {}) => (core = await openCore(config(), { robotManualLoop: true, ...options }));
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

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-switch-'));
  root = join(dir, 'events');
  machine = join(dir, 'machine');
  for (const id of ['shop-a', 'shop-b']) {
    mkdirSync(join(root, id, 'logs'), { recursive: true });
    writeFileSync(join(root, id, 'event.json'), JSON.stringify(readyEvent(id)));
  }
  library().setCurrent('shop-a', null);
});
afterEach(async () => {
  full.under = null;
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
    expect((await d.post('/api/emergency/clear', { confirm: true })).status).toBe(200);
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
    expect((await admin.post('/api/emergency/clear', { confirm: true })).status).toBe(200);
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

  it('an event that is not open is listed by the name in its log, and opening it repairs its settings file', async () => {
    await withTeams();
    const bad = readFileSync(eventFile(), 'utf8').slice(0, 40);
    writeFileSync(eventFile(), bad);
    library().setCurrent('shop-b', null);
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
    library().setCurrent(null, null);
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
