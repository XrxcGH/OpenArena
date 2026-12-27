import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { blankEvent, type DeskInfo, type StoredEvent } from '@openarena/domain';
import type { CoreConfig } from '../src/config.js';
import { startCore, type RunningCore } from '../src/core.js';
import { BackupStore, RestoreStager, backupFolderName, writeRestoreGo } from '../src/allinone/backup.js';
import { EventLibrary, LIBRARY_SAYS, resolveEventFolder } from '../src/desk/library.js';
import { matchRoute } from '../src/routes.js';
import { Device } from './device.js';

const ADMIN = 'Kestrel-Harbor-42';

let dir: string;
let root: string;
let machine: string;
let core: RunningCore;

const config = (): CoreConfig => ({
  dataDir: join(dir, 'unused'),
  settingsDir: machine,
  eventsDir: root,
  pinned: false,
  surfacesDir: null,
  uiDir: null,
  host: '127.0.0.1',
  port: 0,
  eventKey: 'unconfigured',
  program: 'ftc',
  version: 'test',
  lan: false,
});

/** Starts the core the way core/src/main.ts does: the library picks the folder. */
async function boot(): Promise<RunningCore> {
  const cfg = config();
  const opened = resolveEventFolder(cfg);
  cfg.dataDir = opened.dataDir;
  cfg.eventKey = opened.eventKey;
  return startCore(cfg, { library: opened.library, home: opened.home, currentId: opened.currentId, robotManualLoop: true });
}

/** The planned restart: close, then start again. */
async function restart(): Promise<void> {
  await core.close();
  core = await boot();
}

function readyEvent(eventKey: string): StoredEvent {
  return {
    ...blankEvent(),
    eventKey,
    name: `Shop practice ${eventKey.slice(-1).toUpperCase()}`,
    shortName: `Practice ${eventKey.slice(-1).toUpperCase()}`,
    startDate: '2027-01-16',
    endDate: '2027-01-16',
    timeZone: 'America/Chicago',
    hostKind: 'groundworkInHouse',
    programId: 'ftc',
    seasonPackId: 'demo-fictional-ftc',
    fieldSystemMode: 'allInOne',
    wizardCompletedAt: '2026-12-20T12:00:00.000Z',
  };
}

/** Logs that start with the same entry are one event's: a copy a restore moved aside, or a backup. */
function writeLog(folder: string, eventKey: string, first: string, matches = 0): void {
  mkdirSync(join(folder, 'logs'), { recursive: true });
  const lines = [{ id: first, seq: 1, type: 'log.opened', data: {} }, ...Array.from({ length: matches }, (_, i) => ({ id: `${first}-${i}`, seq: i + 2, type: 'match.committed', data: { matchKey: `qm${i + 1}` } }))];
  writeFileSync(join(folder, 'logs', `${encodeURIComponent(`openarena:${eventKey}`)}.ndjson`), lines.map((l) => `${JSON.stringify(l)}\n`).join(''));
}

function writeEvent(id: string, event: StoredEvent): void {
  mkdirSync(join(root, id), { recursive: true });
  writeFileSync(join(root, id, 'event.json'), JSON.stringify(event));
}

/** Every line of an event folder's logs, in order. */
function logLines(id: string): Array<{ type: string; data: Record<string, unknown> }> {
  const logs = join(root, id, 'logs');
  return readdirSync(logs)
    .filter((f) => f.endsWith('.ndjson'))
    .flatMap((f) => readFileSync(join(logs, f), 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)));
}

const url = (path = '') => `http://127.0.0.1:${core.port}${path}`;
const admin = new Device(() => url());
const scorer = new Device(() => url());
const stranger = new Device(() => url());
const desk = async (): Promise<DeskInfo> => (await admin.get('/api/desk')).body as DeskInfo;
const types = () => core.log.events.map((e) => e.type);

beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'openarena-events-'));
  root = join(dir, 'events');
  machine = join(dir, 'machine');
  writeEvent('shop-a', readyEvent('shop-practice-a'));
  writeEvent('shop-b', readyEvent('shop-practice-b'));
  await new EventLibrary({ root, machineDir: machine }).setCurrent('shop-a', null);
  core = await boot();
  expect((await admin.post('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN })).status).toBe(200);
});

afterAll(async () => {
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

describe('the Events list and the switch refusals', () => {
  it('GET /api/events is loopback only and marks the open event', async () => {
    expect(matchRoute('GET', '/api/events')).toMatchObject({ role: 'desk', loopbackOnly: true });
    for (const p of ['/api/events/new', '/api/events/open', '/api/events/close']) expect(matchRoute('POST', p)).toMatchObject({ role: 'admin', loopbackOnly: true });
    const r = await admin.get('/api/events');
    expect(r.status).toBe(200);
    expect(r.body.events.map((e: { id: string; current: boolean }) => [e.id, e.current])).toEqual([
      ['shop-a', true],
      ['shop-b', false],
    ]);
    expect(core.log.stream).toBe('openarena:shop-practice-a');
    const info = (await desk()).library!;
    expect(info).toMatchObject({ enabled: true, home: false, currentId: 'shop-a', restartPending: false, firstEvent: false, pinnedSays: null });
    expect(info.recent.map((e) => e.id)).toEqual(['shop-a']);
  });

  it('open needs an admin session', async () => {
    const r = await stranger.post('/api/events/open', { id: 'shop-b' });
    expect(r.status).toBe(401);
    expect(r.body.signIn).toBe('admin');
  });

  it('refuses an unknown id, a path, the open event, and a duplicate key, each with its sentence', async () => {
    expect((await admin.post('/api/events/open', { id: 'nope' })).body).toMatchObject({ ok: false, says: LIBRARY_SAYS.unknown });
    expect((await admin.post('/api/events/open', { id: '../shop-b' })).status).toBe(404);
    expect((await admin.post('/api/events/open', { id: 'shop-a' })).body).toMatchObject({ ok: false, says: LIBRARY_SAYS.current });
    writeEvent('shop-c', readyEvent('shop-practice-b'));
    const dup = await admin.post('/api/events/open', { id: 'shop-b' });
    expect(dup.status).toBe(409);
    expect(dup.body.says).toBe('Another event on this computer uses the key shop-practice-b. Move one of the two event folders out of the events folder first.');
    rmSync(join(root, 'shop-c'), { recursive: true, force: true });
    expect(types()).not.toContain('desk.event.closed');
  });

  it('refuses a switch while a bench test runs, and Stop All still stops the bench run', async () => {
    let running = true;
    core.robot.setBenchRun({ running: () => running, stopAll: () => ((running = false), true), close: () => undefined });
    const r = await admin.post('/api/events/open', { id: 'shop-b' });
    expect(r.status).toBe(409);
    expect(r.body.says).toBe(LIBRARY_SAYS.benchRunning);
    const stop = await core.robot.act('stop-all', {}, { roles: ['desk'], label: 'desk' });
    expect(stop.ok).toBe(true);
    expect(running).toBe(false);
    core.robot.setBenchRun(null);
    expect(types()).not.toContain('desk.event.closed');
  });

  it('a wizard save may not take another event\'s key', async () => {
    const r = await admin.post('/api/event/settings', { settings: { eventKey: 'shop-practice-b' } });
    expect(r.status).toBe(409);
    expect(r.body.says).toBe(LIBRARY_SAYS.keyTaken('shop-practice-b'));
  });

  it('is refused while the emergency banner is up', async () => {
    expect((await admin.post('/api/emergency/raise', { kind: 'hold', confirm: true })).status).toBe(200);
    const r = await admin.post('/api/events/open', { id: 'shop-b' });
    expect(r.status).toBe(409);
    expect(r.body.says).toBe(LIBRARY_SAYS.emergency);
    expect((await admin.post('/api/emergency/clear', { confirm: true, id: core.state().alerts.emergency?.eventId })).status).toBe(200);
  });
});

describe('deleting an event while another is open', () => {
  it('needs the admin, refuses the open event and bad ids, and keeps every backup and the other events', async () => {
    expect(matchRoute('POST', '/api/events/delete')).toMatchObject({ role: 'admin', loopbackOnly: true });
    writeEvent('old-a', readyEvent('shop-practice-old'));
    writeEvent('old-a-before-restore-1766000000000', readyEvent('shop-practice-old'));
    writeEvent('old-a-before-restore-1766000000001', readyEvent('shop-practice-other'));
    writeLog(join(root, 'old-a'), 'shop-practice-old', 'OLD', 2);
    writeLog(join(root, 'old-a-before-restore-1766000000000'), 'shop-practice-old', 'OLD', 1);
    writeLog(join(root, 'old-a-before-restore-1766000000001'), 'shop-practice-other', 'OTHER', 1);
    const backup = join(dir, 'backups', backupFolderName('shop-practice-old'));
    writeLog(backup, 'shop-practice-old', 'OLD', 1);
    writeFileSync(join(backup, 'event.json'), '{}');
    writeFileSync(join(backup, 'backup.json'), JSON.stringify({ eventKey: 'shop-practice-old', writtenAt: '2026-12-20T18:00:00.000Z' }));
    expect((await desk()).library!.backupFolder).toBe(join(dir, 'backups'));
    // A restore staged in the old event goes with it.
    await new RestoreStager(machine, join(root, 'old-a')).stage({ path: backup, label: 'usb', eventKey: 'shop-practice-old', writtenAt: null, throughSeq: null });

    // What the dialog says before anything goes.
    expect(matchRoute('GET', '/api/events/details')).toMatchObject({ role: 'admin', loopbackOnly: true });
    expect((await stranger.get('/api/events/details?id=old-a')).status).toBe(401);
    expect((await admin.get('/api/events/details?id=../machine')).status).toBe(404);
    expect((await admin.get('/api/events/details?id=old-a')).body.details).toEqual({ matchesScored: 2, lastChangedAt: expect.any(String), backupFolder: join(dir, 'backups'), backup: { path: backup, writtenAt: '2026-12-20T18:00:00.000Z', compare: { behind: true, backupScored: 1, eventScored: 2, missingMatches: ['qm2'], missingSince: null } } });
    // Another event's backup under the same key is not this event's.
    expect((await admin.get('/api/events/details?id=old-a-before-restore-1766000000001')).body.details).toMatchObject({ matchesScored: 1, backup: null });

    const sure = { confirm: true, adminCode: ADMIN };
    expect((await stranger.post('/api/events/delete', { id: 'old-a', ...sure })).status).toBe(401);
    expect((await admin.post('/api/events/delete', { id: 'old-a', adminCode: ADMIN })).status).toBe(400);
    expect((await admin.post('/api/events/delete', { id: 'old-a', confirm: true })).status).toBe(403);
    expect((await admin.post('/api/events/delete', { id: 'old-a', confirm: true, adminCode: 'wrong-code-1' })).status).toBe(403);
    expect((await admin.post('/api/events/delete', { id: 'shop-a', ...sure })).body).toMatchObject({ ok: false, says: LIBRARY_SAYS.deleteOpen });
    expect((await admin.post('/api/events/delete', { id: '../machine', ...sure })).status).toBe(404);
    expect(existsSync(join(root, 'shop-a', 'event.json'))).toBe(true);
    expect(existsSync(join(root, 'old-a', 'event.json'))).toBe(true);

    const listed = (await admin.get('/api/events')).body.events as Array<{ id: string; restoreCopies: number }>;
    expect(listed.find((e) => e.id === 'old-a')!.restoreCopies).toBe(1);
    expect((await admin.post('/api/events/delete', { id: 'old-a', ...sure })).body).toEqual({ ok: true, cleared: true, logged: true });
    expect(readdirSync(root).sort()).toEqual(['old-a-before-restore-1766000000001', 'shop-a', 'shop-b']);
    rmSync(join(root, 'old-a-before-restore-1766000000001'), { recursive: true, force: true });
    expect(existsSync(join(backup, 'event.json'))).toBe(true);
    expect(existsSync(join(machine, 'restore-pending.json'))).toBe(false);
    expect(core.log.events.at(-1)).toMatchObject({ type: 'desk.event.deleted', data: { eventKey: 'shop-practice-old', copies: 1, byRole: 'admin' } });
  });

  it('refuses while the backup folder is inside that event', async () => {
    writeEvent('old-a', readyEvent('shop-practice-old'));
    const target = vi.spyOn(BackupStore.prototype, 'target').mockReturnValue({ path: join(root, 'old-a', 'backups'), label: 'Old', isDefault: false });
    expect((await admin.post('/api/events/delete', { id: 'old-a', confirm: true, adminCode: ADMIN })).body).toMatchObject({ ok: false, says: LIBRARY_SAYS.deleteHoldsBackups });
    expect(existsSync(join(root, 'old-a'))).toBe(true);
    // Nor when it is inside a copy that would go with it.
    writeEvent('old-a-before-restore-1', readyEvent('shop-practice-old'));
    for (const f of ['old-a', 'old-a-before-restore-1']) writeLog(join(root, f), 'shop-practice-old', 'OLD');
    target.mockReturnValue({ path: join(root, 'old-a-before-restore-1', 'backups'), label: 'Old', isDefault: false });
    expect((await admin.post('/api/events/delete', { id: 'old-a', confirm: true, adminCode: ADMIN })).body).toMatchObject({ ok: false, says: LIBRARY_SAYS.deleteHoldsBackups });
    rmSync(join(root, 'old-a-before-restore-1'), { recursive: true, force: true });
    target.mockRestore();
    rmSync(join(root, 'old-a'), { recursive: true, force: true });
  });
});

describe('opening another event', () => {
  it('Stop All first, then robot control off, a backup, sessions ended, and desk.event.closed', async () => {
    // A scorer tablet signed in, a backup folder set, and the simulator robot on.
    expect((await scorer.post('/api/session', { role: 'scorer', code: ADMIN })).status).toBe(200);
    await core.machine.update({ experimental: { ...core.machine.settings.experimental, ftcRobotControlUnverified: true } });
    expect((await admin.post('/api/backup/location', { path: join(dir, 'usb'), label: 'Shop USB' })).status).toBe(200);
    const on = await core.robot.act('setting', { value: 'test', transport: 'sim', reason: 'Bench session.', acknowledgeUnverified: true, adminCode: ADMIN, fieldLeadConfirmed: true, team: '1001' }, { roles: ['admin'], label: 'admin' });
    expect(on.ok, JSON.stringify(on)).toBe(true);
    (core.robot as unknown as { engine: { world: { run(ms: number): void } } }).engine.world.run(3000);
    expect(core.robot.active()).toBe(true);

    const r = await admin.post('/api/events/open', { id: 'shop-b' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ ok: true, restartNeeded: true, robotStop: 'confirmed', matchesAborted: [], id: 'shop-b' });
    expect(r.body.sessionsEnded).toBeGreaterThanOrEqual(1);

    const t = types();
    const stopAt = t.lastIndexOf('desk.robot.stopAll');
    const offAt = t.lastIndexOf('desk.robot.setting');
    const backupAt = t.lastIndexOf('desk.backup.written');
    const closedAt = t.lastIndexOf('desk.event.closed');
    expect(stopAt).toBeGreaterThan(-1);
    expect(stopAt).toBeLessThan(offAt);
    expect(offAt).toBeLessThan(backupAt);
    expect(backupAt).toBeLessThan(closedAt);
    expect(core.state().robot.setting.value).toBe('off');
    expect(core.log.events.at(-1)).toMatchObject({ type: 'desk.event.closed', visibility: 'private', data: { next: 'open', byRole: 'admin', robotStop: 'confirmed', matchesAborted: [], sessionsEnded: r.body.sessionsEnded } });

    // The scorer signs in again; this computer's admin stays signed in.
    expect((await scorer.get('/api/session')).body.session).toBeNull();
    expect((await admin.get('/api/session')).body.session).toMatchObject({ role: 'admin' });
    expect(JSON.parse(readFileSync(join(machine, 'library.json'), 'utf8')).roots[root].current).toBe('shop-b');
    const info = await desk();
    expect(info.library!.restartPending).toBe(true);
    expect(info.lan.restartReasons).toContain('eventSwitch');
    expect((await admin.post('/api/events/close', {})).body.says).toBe(LIBRARY_SAYS.switching);
    expect((await admin.post('/api/events/delete', { id: 'shop-b', confirm: true, adminCode: ADMIN })).body.says).toBe(LIBRARY_SAYS.switching);
    expect(existsSync(join(root, 'shop-b'))).toBe(true);
  });

  it('after the restart the other event is open, its log says who opened it, and the old log closed with the reason', async () => {
    await restart();
    expect(core.log.stream).toBe('openarena:shop-practice-b');
    expect(core.log.events.find((e) => e.type === 'desk.event.opened')?.data).toEqual({ byRole: 'admin', fromEventKey: 'shop-practice-a' });
    const a = logLines('shop-a');
    expect(a.at(-1)).toMatchObject({ type: 'log.closed', data: { reason: 'The event was closed in OpenArena.' } });
    expect(core.state().robot.setting.value).toBe('off');
    expect((await desk()).library).toMatchObject({ currentId: 'shop-b', restartPending: false });
    expect((await desk()).library!.recent.map((e) => e.id)).toEqual(['shop-b', 'shop-a']);
  });

  it('a restore staged in one event waits for that event', async () => {
    const backup = join(dir, 'usb', backupFolderName('shop-practice-a'));
    expect(existsSync(join(backup, 'logs'))).toBe(true);
    const staged = await new RestoreStager(machine, join(root, 'shop-a')).stage({ path: backup, label: 'usb', eventKey: 'shop-practice-a', writtenAt: null, throughSeq: null });
    // A clean stop from here lets the next start apply it, but shop-b opens next, so it waits.
    writeRestoreGo(machine, staged.id);
    await restart();
    expect(types()).not.toContain('desk.backup.restored');
    expect(existsSync(join(machine, 'restore-pending.json'))).toBe(true);
    expect((await admin.post('/api/events/open', { id: 'shop-a' })).status).toBe(200);
    // The go file is one-shot, so the restart into shop-a needs a clean stop from here again.
    writeRestoreGo(machine, staged.id);
    await restart();
    expect(core.log.stream).toBe('openarena:shop-practice-a');
    expect(types()).toContain('desk.backup.restored');
    expect(existsSync(join(machine, 'restore-pending.json'))).toBe(false);
    // The folder the restore moved aside is kept, and never listed as a second event with the same key.
    expect(readdirSync(root).some((n) => n.startsWith('shop-a-before-restore-'))).toBe(true);
    expect((await admin.get('/api/events')).body.events.map((e: { id: string; keyClash: boolean }) => [e.id, e.keyClash])).toEqual([
      ['shop-a', false],
      ['shop-b', false],
    ]);
  });

  it('quitting with a robot active sends Stop All before log.closed and turns robot control off', async () => {
    await core.machine.update({ experimental: { ...core.machine.settings.experimental, ftcRobotControlUnverified: true } });
    const on = await core.robot.act('setting', { value: 'test', transport: 'sim', reason: 'Bench session.', acknowledgeUnverified: true, adminCode: ADMIN, fieldLeadConfirmed: true, team: '1001' }, { roles: ['admin'], label: 'admin' });
    expect(on.ok, JSON.stringify(on)).toBe(true);
    (core.robot as unknown as { engine: { world: { run(ms: number): void } } }).engine.world.run(3000);
    await restart();
    const lines = logLines('shop-a').map((l) => l.type);
    const closedAt = lines.lastIndexOf('log.closed');
    const stopAt = lines.lastIndexOf('desk.robot.stopAll');
    expect(stopAt).toBeGreaterThan(-1);
    expect(stopAt).toBeLessThan(closedAt);
    expect(lines.lastIndexOf('desk.robot.setting')).toBeLessThan(closedAt);
    expect(core.state().robot.setting.value).toBe('off');
    expect(lines.slice(stopAt)).not.toContain('desk.event.closed');
  });
});

describe('the Events home', () => {
  it('closing goes to the lobby, where setup routes refuse and Stop All still works', async () => {
    const r = await admin.post('/api/events/close', {});
    expect(r.body).toMatchObject({ ok: true, id: null, robotStop: 'none' });
    expect(core.log.events.at(-1)).toMatchObject({ type: 'desk.event.closed', data: { next: 'home' } });
    await restart();
    expect(core.log.stream).toBe('openarena:home');
    const info = await desk();
    expect(info.library).toMatchObject({ home: true, currentId: null });
    expect(info.wizard.needed).toBe(true);
    for (const [path, body] of [
      ['/api/event/settings', { settings: { name: 'X' } }],
      ['/api/wizard/finish', {}],
      ['/api/teams/save', { teams: [] }],
      ['/api/event/mode', { mode: 'linked' }],
    ] as const) {
      const res = await admin.post(path, body);
      expect(res.status, path).toBe(409);
      expect(res.body.says, path).toBe('No event is open. Open an event or set up a new one first.');
    }
    const stop = await fetch(url('/api/robot/stop-all'), { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(stop.status).toBe(200);
    expect(types()).toContain('desk.robot.stopAll');
    expect(existsSync(join(machine, 'lobby', 'logs'))).toBe(true);
    const on = await core.robot.act('setting', { value: 'test', transport: 'sim', reason: 'Bench session.', acknowledgeUnverified: true, adminCode: ADMIN, fieldLeadConfirmed: true }, { roles: ['admin'], label: 'admin' });
    expect(on.ok).toBe(false);
    expect((await admin.post('/api/events/close', {})).body.says).toBe(LIBRARY_SAYS.alreadyHome);
  });

  it('a new event opens in setup, and the open marker names no previous event', async () => {
    expect((await stranger.post('/api/events/new', {})).status).toBe(401);
    const r = await admin.post('/api/events/new', {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.id).toMatch(/^\d{4}-\d{2}-\d{2}-1$/);
    // The lobby is not an event: no desk.event.closed there.
    expect(types()).not.toContain('desk.event.closed');
    await restart();
    expect(core.log.stream).toBe('openarena:unconfigured');
    expect(core.log.events.find((e) => e.type === 'desk.event.opened')?.data).toEqual({ byRole: 'admin', fromEventKey: null });
    const listed = (await admin.get('/api/events')).body.events as Array<{ id: string; status: string; current: boolean }>;
    expect(listed.find((e) => e.id === r.body.id)).toMatchObject({ status: 'setup', current: true });
    expect((await admin.post('/api/event/settings', { settings: { eventKey: 'shop-practice-a' } })).body.says).toBe(LIBRARY_SAYS.keyTaken('shop-practice-a'));
    expect((await admin.post('/api/event/settings', { settings: { eventKey: 'shop-practice-c' } })).status).toBe(200);
  });

  it('closing an event still in setup never writes over the shared setup backup folder', async () => {
    // The new event from the test above is open and still in setup, under the key every setup event shares.
    expect(core.log.stream).toBe('openarena:unconfigured');
    expect(new BackupStore(machine).target()).not.toBeNull();
    const shared = join(dir, 'usb', backupFolderName('unconfigured'));
    mkdirSync(shared, { recursive: true });
    writeFileSync(join(shared, 'backup.json'), 'another setup event');
    const r = await admin.post('/api/events/close', {});
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(readFileSync(join(shared, 'backup.json'), 'utf8')).toBe('another setup event');
    expect(existsSync(join(shared, 'logs'))).toBe(false);
    expect(types()).not.toContain('desk.backup.written');
    await restart();
  });

  it('deletes an old event from the Events home, and writes it in the lobby log', async () => {
    expect(core.log.stream).toBe('openarena:home');
    writeEvent('old-b', readyEvent('shop-practice-old'));
    expect((await stranger.post('/api/events/delete', { id: 'old-b' })).status).toBe(401);
    expect(existsSync(join(root, 'old-b'))).toBe(true);
    const r = await admin.post('/api/events/delete', { id: 'old-b', confirm: true, adminCode: ADMIN });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toEqual({ ok: true, cleared: true, logged: true });
    expect(existsSync(join(root, 'old-b'))).toBe(false);
    expect(core.log.events.at(-1)).toMatchObject({ type: 'desk.event.deleted', visibility: 'private', data: { eventKey: 'shop-practice-old', copies: 0, byRole: 'admin' } });
    expect((await admin.post('/api/events/delete', { id: 'old-b', confirm: true, adminCode: ADMIN })).body).toMatchObject({ ok: false, says: LIBRARY_SAYS.unknown });
    expect((await admin.post('/api/events/delete', {})).status).toBe(400);
  });

  it('a pinned run cannot switch, and says why', async () => {
    const d = mkdtempSync(join(tmpdir(), 'openarena-pinned-'));
    const pinned = await startCore({ ...config(), dataDir: join(d, 'event'), settingsDir: join(d, 'machine'), pinned: true });
    const info = (await (await fetch(`http://127.0.0.1:${pinned.port}/api/desk`)).json()) as DeskInfo;
    expect(info.library).toMatchObject({ enabled: false, pinnedSays: LIBRARY_SAYS.pinned, home: false });
    const r = await fetch(`http://127.0.0.1:${pinned.port}/api/events/new`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    expect(((await r.json()) as { says: string }).says).toBe(LIBRARY_SAYS.pinned);
    const del = await fetch(`http://127.0.0.1:${pinned.port}/api/events/delete`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"id":"shop-a"}' });
    expect(del.status).toBe(409);
    expect(((await del.json()) as { says: string }).says).toBe(LIBRARY_SAYS.pinned);
    await pinned.close();
    rmSync(d, { recursive: true, force: true });
  });
});

describe('a folder a restore moved aside', () => {
  it('is named to the desk as a kept copy, with its date, while it is open', async () => {
    expect((await desk()).library!.keptCopy).toBeNull();
    for (const id of ['shop-c', 'shop-c-before-restore-1766000000000']) {
      writeEvent(id, readyEvent('shop-practice-c'));
      writeLog(join(root, id), 'shop-practice-c', 'c');
    }
    await new EventLibrary({ root, machineDir: machine }).setCurrent('shop-c-before-restore-1766000000000', null);
    await restart();
    expect((await desk()).library).toMatchObject({ currentId: 'shop-c-before-restore-1766000000000', keptCopy: { at: new Date(1766000000000).toISOString() } });
  });
});
