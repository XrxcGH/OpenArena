/** What the core does while a save is on its way, and after the disk refused it. */

import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { blankEvent } from '@openarena/domain';
import { BACKUP_SAYS } from '../src/allinone/backup.js';
import { EventLibrary, LIBRARY_SAYS } from '../src/desk/library.js';
import { openCore } from '../src/open.js';
import { Device } from './device.js';
import { CODE, HeldEvent, LOGS, disk, until, useHeldDisk, wait, within } from './held-disk.js';

let giveBack: () => void;
let x: HeldEvent;
beforeAll(() => {
  giveBack = useHeldDisk();
});
afterAll(() => giveBack());
beforeEach(async () => {
  x = await new HeldEvent().setUp();
});
afterEach(() => x.end());

describe('a screen that was away while the log changed behind its last entry', () => {
  /** A real audience screen (surfaces/shared/client.js). While `away`, it cannot connect. It goes on after its test, so the page it is in does too. */
  async function screen() {
    const s = { state: null as any, status: '', away: false, sockets: [] as WebSocket[] };
    const realFetch = fetch;
    vi.stubGlobal('location', { protocol: 'http:', host: `127.0.0.1:${x.core.port}`, pathname: '/s/display', search: '' });
    vi.stubGlobal('fetch', (url: string, init?: RequestInit) => realFetch(url.startsWith('/') ? `${x.base}${url}` : url, init));
    vi.stubGlobal('WebSocket', class extends WebSocket {
      constructor(url: string) {
        super(s.away ? 'ws://127.0.0.1:1/' : url);
        this.on('error', () => undefined);
        s.sockets.push(this);
      }
    });
    const { connect } = (await import(/* @vite-ignore */ '../../../surfaces/shared/client.js' as string)) as { connect: (o: object) => void };
    connect({ onState: (state: unknown) => (s.state = state), onUrgent: (change: (state: unknown) => unknown) => s.state && (s.state = change(s.state)), onStatus: (status: string) => (s.status = status) });
    await until(() => s.state);
    return s;
  }

  it('takes down a cleared banner whose number the clear got, after a refused save moved it', async () => {
    const tv = await screen();
    disk.hold = true;
    x.log('desk.config.changed', { section: 'refused', byRole: 'desk' }, 'private');
    await x.ok('/api/emergency/raise', { kind: 'evacuate', message: 'Leave now.', confirm: true });
    await until(() => tv.state.alerts.emergency);
    const { lastSeq } = tv.state.meta;
    disk.refuse = (text) => text.includes('"refused"');
    disk.release();
    await x.core.saved().catch(() => undefined);
    await until(() => x.core.log.held.length === 0);
    disk.refuse = null;
    await x.ok('/api/emergency/clear', { confirm: true, id: x.core.state().alerts.emergency?.eventId });
    expect(x.core.state().meta.lastSeq).toBe(lastSeq);
    await until(() => tv.state.alerts.emergency === null, 8000);
  });

  it('gets an event that was saved late, behind a stop it already had', async () => {
    const matchKey = await x.practice();
    const tv = await screen();
    await until(() => tv.state.matches.byKey[matchKey]?.state === 'running');
    disk.hold = true;
    x.log('match.scheduled', { matchKey: 'qm9', level: 'qualification', number: 9, fieldId: '1', scheduledStart: '2027-02-06T09:00:00.000-08:00', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }] });
    await x.ok('/api/robot/stop-all');
    await until(() => tv.state.matches.byKey[matchKey].state === 'aborted');
    tv.away = true;
    for (const link of tv.sockets) link.terminate();
    await until(() => tv.status === 'reconnecting');
    disk.release();
    await x.core.saved();
    expect(tv.state.matches.byKey.qm9).toBeUndefined();
    tv.away = false;
    await until(() => tv.state.matches.byKey.qm9, 8000);
  });

  it('is told by hello, and so is a page from before that counter', async () => {
    const hello = () =>
      new Promise<any>((done) => {
        const ws = new WebSocket(`${x.base.replace('http', 'ws')}/ws?surface=display`);
        ws.once('message', (raw) => {
          ws.terminate();
          done(JSON.parse(String(raw)));
        });
      });
    const before = await hello();
    disk.hold = true;
    x.log('desk.config.changed', { section: 'late', byRole: 'desk' }, 'private');
    await x.ok('/api/emergency/raise', { kind: 'evacuate', message: 'Leave now.', confirm: true });
    disk.release();
    await x.core.saved();
    const after = await hello();
    expect([before.rewrites, after.rewrites]).toEqual([0, 1]);
    expect(after.startedAt).not.toBe(before.startedAt);
  });
});

/** Queues one entry and refuses only it, once what stood still goes on. */
const refuseNext = (section: string): void => {
  x.log('desk.config.changed', { section, byRole: 'desk' }, 'private');
  disk.refuse = (text) => text.includes(`"${section}"`);
};

describe('an answer', () => {
  it('to a commit the disk refuses says that nothing changed, and the next try works', async () => {
    const matchKey = await x.qualification(1);
    await x.toReview(matchKey);
    const before = x.entries().length;
    disk.refuse = () => true;
    const refused = await x.commit(matchKey);
    expect(refused).toMatchObject({ status: 500, body: { ok: false } });
    expect(refused.body.says).toContain('Nothing was changed');
    expect(x.core.state().matches.byKey[matchKey]!.state).not.toBe('committed');
    expect(x.core.state().scoring.results[matchKey]).toBeUndefined();
    expect(x.entries()).toHaveLength(before);
    disk.refuse = null;
    expect(await x.commit(matchKey)).toMatchObject({ status: 200, body: { ok: true } });
    expect(x.entries().some((e) => e.type === 'score.final')).toBe(true);
    expect(x.entries().map((e) => e.seq)).toEqual(x.entries().map((_, i) => i + 1));
    // A correction too: its score, the rankings, and what else it changes are one save.
    const committed = x.core.state().scoring.results[matchKey];
    const ref = new Device(() => x.base);
    await x.ok('/api/session/sign-in', { role: 'official', code: CODE }, ref);
    const correct = () => ref.post('/api/correction', { matchKey, values: { 's.blue.autoGears': 9 }, reason: 'Checked the sheet.', confirm: true });
    disk.refuse = () => true;
    expect(await correct()).toMatchObject({ status: 500, body: { ok: false } });
    expect(x.core.state().scoring.results[matchKey]).toEqual(committed);
    disk.refuse = null;
    expect(await correct()).toMatchObject({ status: 200, body: { ok: true } });
    expect(x.core.state().scoring.results[matchKey]).not.toEqual(committed);
  });

  it('to a practice match or a mode switch the disk refuses says so, and nothing of it stays', async () => {
    const before = x.entries().length;
    disk.refuse = () => true;
    const open = await x.admin.post('/api/practice/open', {});
    expect(open).toMatchObject({ status: 500, body: { ok: false, says: 'OpenArena could not do that. Nothing was changed. Try again.' } });
    expect(x.core.state().matches.order).toEqual([]);
    const mode = { mode: 'linked', fieldSystem: 'ftclive', reason: 'Field system arrived', adminCode: CODE };
    expect(await x.admin.post('/api/event/mode', mode)).toMatchObject({ status: 500, body: { ok: false } });
    expect(x.core.events.event!.fieldSystemMode).toBe('allInOne');
    expect(x.core.state().mode.fieldMode).toBe('allInOne');
    expect(x.entries()).toHaveLength(before);
    disk.refuse = null;
    expect(await x.admin.post('/api/event/mode', mode)).toMatchObject({ status: 200 });
    expect(x.core.state().mode.fieldMode).toBe('linked');
  });

  it('to a saved commit does not depend on what someone else changes after it', async () => {
    await x.core.close();
    await x.start({ defaultBackupDir: `${x.dir}/backups` });
    const matchKey = await x.qualification(1);
    await x.toReview(matchKey);
    disk.hold = true;
    const committed = x.commit(matchKey);
    await until(() => x.core.state().matches.byKey[matchKey]!.state === 'committed');
    // The save of the commit runs, so this goes in the next one.
    refuseNext('someone-else');
    disk.release();
    expect(await committed).toMatchObject({ status: 200, body: { ok: true, backup: { ok: true } } });
    expect(x.entries().some((e) => e.type === 'score.final')).toBe(true);
  });

  it('to an entry the disk refuses leaves the station with the tablet that had it', async () => {
    const matchKey = await x.practice();
    const entry = (device: string, seq: number, on = x.tablet) => on.post('/api/score/entry', { matchKey, stationId: 'red', device, seq, values: { 's.red.autoGears': seq } });
    const other = new Device(() => x.base);
    await x.ok('/api/session/sign-in', { role: 'scorer', code: CODE }, other);
    expect((await entry('tablet-a', 1)).status).toBe(200);
    const holder = () => x.core.engine.claims.get('red')?.device;
    const had = holder();
    // It went quiet, so another may take over.
    x.core.engine.claims.get('red')!.seenAt = 0;
    disk.refuse = () => true;
    expect((await entry('tablet-b', 1, other)).status).toBe(500);
    disk.refuse = null;
    await until(() => holder() === had);
    x.core.engine.claims.get('red')!.seenAt = Date.now();
    expect((await entry('tablet-a', 2)).status).toBe(200);
  });
});

describe('export files', () => {
  it('hold only what is saved, and are not written when the disk refuses it', async () => {
    const matchKey = await x.qualification(1);
    await x.toReview(matchKey);
    disk.hold = true;
    const committed = x.commit(matchKey);
    await until(() => x.core.state().matches.byKey[matchKey]!.state === 'committed');
    const wrote = x.admin.post('/api/export/write', {});
    const folder = join(x.dir, 'data', 'exports');
    expect(await within(wrote, 300)).toBe('pending');
    expect(readdirSync(folder)).toEqual([]);
    disk.refuse = () => true;
    disk.release();
    expect([(await committed).status, (await wrote).status]).toEqual([500, 500]);
    expect(readdirSync(folder)).toEqual([]);
    disk.refuse = null;
    await x.ok('/api/export/write');
    expect(readFileSync(join(folder, 'results.csv'), 'utf8')).not.toContain('qm1');
  });
});

describe('the match console', () => {
  it('gives the cause of the newest stop, also while the log does not have it', async () => {
    await x.ok('/api/session/sign-in', { role: 'official', code: CODE });
    const matchKey = await x.qualification(1);
    await x.ok('/api/match/abort', { matchKey });
    await x.ok('/api/match/replay', { matchKey });
    await x.ok('/api/match/load', { matchKey });
    await x.ok('/api/match/start', { matchKey, override: true });
    const cause = async () => (await x.admin.get(`/api/match/console?match=${matchKey}`)).body.stopped?.cause ?? null;
    expect(await cause()).toBeNull();
    disk.hold = true;
    await x.ok('/api/robot/stop-all');
    expect(await cause()).toBe('stopAll');
  });
});

describe('many entries that wait for the disk', () => {
  it('are taken in steps, so a stop acts between them', async () => {
    const matchKey = await x.practice();
    disk.hold = true;
    const saves: Array<Promise<void>> = [];
    for (let i = 0; i < 5000; i += 1) {
      x.log('score.realtime', { matchKey, sides: [{ id: 'red', score: i }, { id: 'blue', score: 0 }] });
      saves.push(x.core.saved());
    }
    // In how many turns of the thread the entries go out. A stop is taken between two of them.
    let turn = 0;
    let going = true;
    const next = () => void ((turn += 1), going && setImmediate(next));
    next();
    const turns = new Set<number>();
    x.core.bus.subscribe((ev) => {
      if (ev.type !== 'score.realtime') return;
      turns.add(turn);
      // What the links of many screens cost.
      for (const end = performance.now() + 0.05; performance.now() < end; );
    });
    disk.release();
    await until(() => x.core.log.lastSeq > 5000);
    await x.ok('/api/robot/stop-all');
    expect(x.core.state().matches.byKey[matchKey]!.state).toBe('aborted');
    await Promise.all(saves);
    going = false;
    expect(turns.size).toBeGreaterThan(3);
    expect(x.entries().filter((e) => e.type === 'score.realtime')).toHaveLength(5000);
  });
});

describe('a backup drive that does not answer', () => {
  const BACKUPS = /[\\/]backups[\\/]/;
  beforeEach(async () => {
    await x.core.close();
    await x.start({ defaultBackupDir: join(x.dir, 'backups'), backupWaitMs: 200 });
  });

  it('does not keep a commit or the next backup waiting, and both say that it is missing', async () => {
    const matchKey = await x.qualification(1);
    await x.toReview(matchKey);
    disk.only = BACKUPS;
    disk.hold = true;
    expect(await within(x.commit(matchKey), 3000)).toMatchObject({ status: 200, body: { ok: true, backup: { ok: false, reason: BACKUP_SAYS.noAnswer } } });
    expect(await within(x.admin.post('/api/backup/now', {}), 1000)).toMatchObject({ status: 500, body: { says: expect.stringContaining(BACKUP_SAYS.noAnswer) } });
    disk.release();
    await until(() => x.core.state().ops.lastBackup?.ok === true);
  });

  it('does not keep the core from closing, and its log line never follows the last one', async () => {
    disk.only = BACKUPS;
    disk.hold = true;
    void x.admin.post('/api/backup/now', {}).catch(() => undefined);
    await until(() => x.core.state().ops.lastBackup?.ok === false);
    expect(await within(x.core.close().then(() => 'closed'), 5000)).toBe('closed');
    disk.release();
    await wait(200);
    expect(x.entries().at(-1)!.type).toBe('log.closed');
    await x.start();
  });
});

describe('closing', () => {
  it('waits for a backup on its way, and writes its line before the last one', async () => {
    await x.core.close();
    await x.start({ defaultBackupDir: join(x.dir, 'backups') });
    disk.only = /[\\/]backups[\\/]/;
    disk.hold = true;
    void x.admin.post('/api/backup/now', {}).catch(() => undefined);
    await wait(200);
    const closed = x.core.close();
    await wait(300);
    disk.release();
    await closed;
    expect(x.entries().slice(-2).map((e) => e.type)).toEqual(['desk.backup.written', 'log.closed']);
    await x.start();
  });

  it('keeps a stop pressed meanwhile', async () => {
    const matchKey = await x.practice();
    disk.hold = true;
    x.log('desk.config.changed', { section: 'slow', byRole: 'desk' }, 'private');
    const closed = x.core.close();
    await wait(50);
    await x.ok('/api/robot/stop-all');
    disk.release();
    await closed;
    await x.start();
    expect(x.core.state().matches.byKey[matchKey]!.state).toBe('aborted');
  });
});

describe('a setup change on a disk that does not answer', () => {
  /** Every page that saves a file of its own while a match may run. */
  const teams = [{ number: '99901', displayName: 'One' }, { number: '99902', displayName: 'Two' }];
  const changes: Array<[string, () => object]> = [
    ['/api/event/settings', () => ({ settings: { eventTheme: 'graphite' } })],
    ['/api/event/mode', () => ({ mode: 'linked', fieldSystem: 'ftclive', reason: 'Trial', adminCode: CODE })],
    ['/api/teams/save', () => ({ teams })],
    ['/api/teams/import', () => ({ csv: 'number,displayName\n99901,One\n' })],
    ['/api/settings/network', () => ({ bindings: [], port: 8879 })],
    ['/api/settings/desk-trust', () => ({ trustBrowsersOnThisComputer: true, adminCode: CODE })],
    ['/api/settings/experimental', () => ({ ftcRobotControlUnverified: true, acknowledgeUnverified: true, adminCode: CODE })],
    ['/api/codes/change', () => ({ code: 'Heron-Canyon-58', confirm: 'Heron-Canyon-58', adminCode: CODE })],
    ['/api/backup/location', () => ({ path: join(x.dir, 'usb') })],
  ];

  it.each(changes)('%s answers once it is saved, and a Stop All meanwhile acts at once', async (path, body) => {
    // A mode never changes while a match runs.
    const matchKey = path === '/api/event/mode' ? null : await x.practice();
    disk.only = /./;
    disk.hold = true;
    const change = x.admin.post(path, body());
    expect(await within(change, 500)).toBe('pending');
    expect(await within(x.ok('/api/robot/stop-all'), 4000)).toMatchObject({ saved: false });
    if (matchKey) expect(x.core.state().matches.byKey[matchKey]!.state).toBe('aborted');
    expect(disk.stood).toEqual([]);
    disk.release();
    expect(await change).toMatchObject({ status: 200 });
  });

  it.each(changes.filter(([path]) => !path.startsWith('/api/backup')))('%s says so when the disk refuses it, and nothing changed', async (path, body) => {
    const now = () => JSON.stringify([x.core.events.event, x.core.events.teams, x.core.machine.settings]);
    const before = now();
    disk.only = /^((?![\\/]logs[\\/]).)*$/;
    disk.refuse = () => true;
    expect(await x.admin.post(path, body())).toMatchObject({ status: 500, body: { ok: false } });
    expect(now()).toBe(before);
    disk.refuse = null;
    expect(await x.admin.post(path, body())).toMatchObject({ status: 200 });
  });

  it('is checked again once it is saved: a match that was loaded meanwhile keeps its rules, and the file stays as it was', async () => {
    disk.only = /event\.json/;
    disk.hold = true;
    const file = join(x.dir, 'data', 'event.json');
    const before = readFileSync(file, 'utf8');
    const change = x.admin.post('/api/event/mode', { mode: 'linked', fieldSystem: 'ftclive', reason: 'Trial', adminCode: CODE });
    expect(await within(change, 500)).toBe('pending');
    await x.practice();
    disk.release();
    expect(await change).toMatchObject({ status: 409 });
    await x.core.events.line.empty();
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(x.core.events.event!.fieldSystemMode).toBe('allInOne');
  });

  const mode = { mode: 'linked', fieldSystem: 'ftclive', reason: 'Trial', adminCode: CODE };
  const onDisk = (name: string): string => readFileSync(join(x.dir, 'data', name), 'utf8');

  it.each([
    ['event.json', () => x.admin.post('/api/event/mode', mode), () => x.practice(), '"linked"'],
    ['teams.json', () => x.admin.post('/api/teams/save', { teams: [{ number: '99905', displayName: 'Five' }] }), () => x.qualification(1), '99905'],
  ])('that a match refuses meanwhile never gets into %s, also when the disk takes nothing after it', async (name, send, match, mark) => {
    await x.ok('/api/teams/save', { teams: ['99901', '99902', '99903', '99904'].map((number) => ({ number, displayName: number })) });
    const before = onDisk(name);
    disk.only = new RegExp(name.replace('.', '\\.'));
    disk.hold = true;
    const change = send();
    expect(await within(change, 300)).toBe('pending');
    await match();
    disk.refuse = (text) => !text.includes(mark);
    disk.release();
    expect(await change).toMatchObject({ status: 409 });
    expect(onDisk(name)).toBe(before);
  });

  it('to the mode is not in event.json when the log refuses it, also when the disk takes nothing after it', async () => {
    const before = onDisk('event.json');
    disk.only = /[\\/]logs[\\/]|event\.json/;
    disk.refuse = (text) => text.includes('event.mode.set') || text.includes('"fieldSystemMode": "allInOne"');
    expect(await x.admin.post('/api/event/mode', mode)).toMatchObject({ status: 500, body: { ok: false } });
    expect(onDisk('event.json')).toBe(before);
    expect(x.core.state().mode.fieldMode).toBe('allInOne');
  });

  it('to the mode stands once the log has it, also when the disk does not let event.json follow', async () => {
    disk.refusePlace = (file) => file.endsWith('event.json');
    expect(await x.admin.post('/api/event/mode', mode)).toMatchObject({ status: 200 });
    expect(JSON.parse(onDisk('event.json')).fieldSystemMode).toBe('allInOne');
    disk.refusePlace = null;
    await x.core.close();
    await x.start();
    expect(x.core.state().mode.fieldMode).toBe('linked');
    await x.core.events.line.empty();
    expect(JSON.parse(onDisk('event.json'))).toMatchObject({ fieldSystemMode: 'linked', fieldSystemSource: 'ftclive' });
  });

  it('to the teams stands once the log has it, also when teams.json does not follow, and the answer says so', async () => {
    const teams = (name: string, number = '99901') => ({ teams: [{ number, displayName: name, notes: `${name} notes` }] });
    const now = () => x.core.events.teams.map((t) => [t.number, t.displayName, t.notes]);
    await x.ok('/api/teams/save', teams('One'));
    disk.refusePlace = (file) => file.endsWith('teams.json');
    const answer = await x.admin.post('/api/teams/save', teams('Two'));
    expect(answer).toMatchObject({ status: 500, body: { ok: false, says: expect.stringContaining('The change is in the event log') } });
    disk.refusePlace = null;
    expect(JSON.parse(onDisk('teams.json'))[0].displayName).toBe('One');
    await x.core.close();
    await x.start();
    expect(now()).toEqual([['99901', 'Two', 'One notes']]);
    expect(x.core.state().teams.byNumber['99901']!.displayName).toBe('Two');
    await x.core.events.line.empty();
    expect(JSON.parse(onDisk('teams.json'))[0].displayName).toBe('Two');
  });

  it('to the teams that a match refuses never comes back after a restart, whatever teams.json says', async () => {
    await x.ok('/api/teams/save', { teams: ['99901', '99902', '99903', '99904'].map((number) => ({ number, displayName: number })) });
    await x.qualification(1);
    await x.core.close();
    writeFileSync(join(x.dir, 'data', 'teams.json'), JSON.stringify([{ number: '99905', displayName: 'Five' }]));
    await x.start();
    expect(x.core.events.teams.map((t) => t.number)).toEqual(['99901', '99902', '99903', '99904']);
    expect(x.core.state().teams.order).toEqual(['99901', '99902', '99903', '99904']);
  });

  it('to turn robot control on never comes after a later one to turn it off', async () => {
    const experimental = (on: boolean) => x.admin.post('/api/settings/experimental', { ftcRobotControlUnverified: on, ...(on ? { acknowledgeUnverified: true, adminCode: CODE } : {}) });
    disk.only = /[\\/]machine[\\/]/;
    disk.hold = true;
    const first = experimental(true);
    expect(await within(first, 300)).toBe('pending');
    const second = experimental(true);
    await wait(100);
    const off = experimental(false);
    await wait(100);
    disk.release();
    expect((await off).status).toBe(200);
    expect([(await first).status, (await second).status]).toEqual([409, 409]);
    expect(x.core.machine.settings.experimental.ftcRobotControlUnverified).toBe(false);
    expect((await experimental(true)).status).toBe(200);
  });

  it('to the mode is the one in the log after a restart, whatever event.json says', async () => {
    await x.core.close();
    const file = join(x.dir, 'data', 'event.json');
    writeFileSync(file, JSON.stringify({ ...JSON.parse(readFileSync(file, 'utf8')), fieldSystemMode: 'linked', fieldSystemSource: 'ftclive' }));
    await x.start();
    expect(x.core.state().mode.fieldMode).toBe('allInOne');
    expect(x.core.events.event).toMatchObject({ fieldSystemMode: 'allInOne', fieldSystemSource: null });
    await x.core.events.line.empty();
    expect(JSON.parse(onDisk('event.json'))).toMatchObject({ fieldSystemMode: 'allInOne', fieldSystemSource: null });
  });

  it.each([
    ['settings', /event\.json/, () => x.admin.post('/api/event/settings', { settings: { eventTheme: 'graphite' } })],
    ['a mode switch that waits for the log', LOGS, () => x.admin.post('/api/event/mode', mode)],
  ])('(%s) keeps no one from signing officials out or turning robot control off', async (_name, only, send) => {
    const ref = new Device(() => x.base);
    await x.ok('/api/session/sign-in', { role: 'official', code: CODE }, ref);
    await x.ok('/api/settings/experimental', { ftcRobotControlUnverified: true, acknowledgeUnverified: true, adminCode: CODE });
    await x.ok('/api/robot/setting', { value: 'test', transport: 'sim', adminCode: CODE, reason: 'Shop trial', acknowledgeUnverified: true, fieldLeadConfirmed: true });
    if (only === LOGS) {
      // Linked mode never drives a robot, so robot control goes off first.
      expect(await send()).toMatchObject({ status: 409, body: { says: expect.stringContaining('Turn it off on the Robot page first') } });
      await x.ok('/api/robot/setting', { value: 'off', reason: 'Linked now' });
    }
    await x.core.saved();
    disk.only = only;
    disk.hold = true;
    const change = send();
    expect(await within(change, 300)).toBe('pending');
    const off = x.admin.post('/api/settings/experimental', { ftcRobotControlUnverified: false });
    const out = x.admin.post('/api/codes/sign-out', { role: 'official' });
    await until(async () => (await x.admin.get('/api/robot')).body.stations.length === 0, 2000);
    await until(async () => !(await ref.get('/api/session')).body.roles?.includes('official'), 2000);
    disk.release();
    expect(await change).toMatchObject({ status: 200 });
    expect(await off).toMatchObject({ status: 200 });
    expect(await out).toMatchObject({ status: 200, body: { ended: 1 } });
  });
});

describe('two saves of one file of this computer', () => {
  const both = () => {
    disk.only = /probe\.json/;
    disk.hold = true;
    const saves = [{ one: 1 }, { one: 1, two: 2 }].map((v) => x.core.machine.writeLater('probe.json', v));
    return Promise.allSettled(saves).then((r) => r.map((s) => s.status));
  };

  it('the second is done only once the disk has it, also when it refused the first', async () => {
    const done = both();
    let writes = 0;
    disk.refuse = () => (writes += 1) === 1;
    disk.release();
    expect(await done).toEqual(['rejected', 'fulfilled']);
    expect(JSON.parse(readFileSync(x.core.machine.path('probe.json'), 'utf8'))).toEqual({ one: 1, two: 2 });
  });

  it('neither is done when the disk refuses both', async () => {
    const done = both();
    disk.refuse = () => true;
    disk.release();
    expect(await done).toEqual(['rejected', 'rejected']);
  });
});

describe('a page', () => {
  it('is told to load again when a stopped match goes on and when a team gets another name', async () => {
    const reloads: number[] = [];
    const ws = new WebSocket(`${x.base.replace('http', 'ws')}/ws?surface=display`);
    ws.on('message', (raw) => {
      const m = JSON.parse(String(raw));
      if (m.t === 'hello') ws.send(JSON.stringify({ t: 'resume', stream: m.stream, afterSeq: m.lastSeq }));
      if (m.t === 'reload') reloads.push(1);
    });
    const told = async (change: () => Promise<unknown>) => {
      const from = reloads.length;
      await change();
      await until(() => reloads.length > from, 1000);
    };
    await x.ok('/api/teams/save', { teams: [{ number: '99901', displayName: 'Old' }] });
    const matchKey = await x.practice();
    await x.ok('/api/match/abort', { matchKey });
    await wait(200);
    await told(() => x.ok('/api/match/resume', { matchKey }));
    await told(() => x.ok('/api/teams/save', { teams: [{ number: '99901', displayName: 'New' }] }));
    ws.terminate();
  });
});

describe('robot control while the disk does not take the log', () => {
  const ON = { value: 'test', transport: 'sim', adminCode: CODE, reason: 'Shop trial', acknowledgeUnverified: true, fieldLeadConfirmed: true };
  const robot = async () => (await x.admin.get('/api/robot')).body as { setting: { value: string }; stations: unknown[] };
  const logged = () => x.core.log.all().filter((e) => e.type === 'desk.robot.setting').map((e) => (e.data as { value: string }).value);

  beforeEach(async () => {
    await x.ok('/api/settings/experimental', { ftcRobotControlUnverified: true, acknowledgeUnverified: true, adminCode: CODE });
    await x.core.saved();
  });

  it('is on only once that is saved', async () => {
    disk.hold = true;
    const on = x.admin.post('/api/robot/setting', ON);
    expect(await within(on, 700)).toBe('pending');
    expect(await robot()).toMatchObject({ setting: { value: 'off' }, stations: [] });
    disk.release();
    expect(await on).toMatchObject({ status: 200, body: { ok: true } });
    expect(await robot()).toMatchObject({ setting: { value: 'test' }, stations: [{}] });
    expect(logged()).toEqual(['test']);
  });

  it('stays off when the disk refuses it, and says so', async () => {
    disk.refuse = (text) => text.includes('desk.robot.setting');
    expect(await x.admin.post('/api/robot/setting', ON)).toMatchObject({ status: 500, body: { ok: false } });
    expect(await robot()).toMatchObject({ setting: { value: 'off' }, stations: [] });
    expect(logged()).toEqual([]);
    disk.refuse = null;
    expect(await x.admin.post('/api/robot/setting', ON)).toMatchObject({ status: 200 });
  });

  it('stays off when a Stop All comes before the save is done, and the log ends with off', async () => {
    disk.hold = true;
    const on = x.admin.post('/api/robot/setting', ON);
    expect(await within(on, 500)).toBe('pending');
    await x.ok('/api/robot/stop-all');
    disk.release();
    expect(await on).toMatchObject({ status: 409 });
    await x.core.saved();
    expect(await robot()).toMatchObject({ setting: { value: 'off' }, stations: [] });
    expect(logged()).toEqual(['test', 'off']);
  });

  it('turning it off acts at once, and the answer says what the log does not have yet', async () => {
    await x.ok('/api/robot/setting', ON);
    disk.hold = true;
    const off = x.admin.post('/api/robot/setting', { value: 'off', reason: 'Done' });
    await until(async () => (await robot()).stations.length === 0);
    expect(await within(off, 4000)).toMatchObject({ status: 200, body: { ok: true, saved: false } });
    disk.release();
    await x.core.saved();
    expect((await x.admin.post('/api/robot/setting', { value: 'off', reason: 'Again' })).body).not.toHaveProperty('saved');
  });
});

/** An event in the Events library, set up. */
const shop = (root: string, id: string): void => {
  mkdirSync(join(root, id, 'logs'), { recursive: true });
  writeFileSync(join(root, id, 'event.json'), JSON.stringify({ ...blankEvent(), eventKey: id, name: id, shortName: id, startDate: '2027-01-16', endDate: '2027-01-16', timeZone: 'America/Chicago', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', fieldSystemMode: 'allInOne', wizardCompletedAt: '2026-12-20T12:00:00.000Z' }));
};
const inLibrary = (root: string, settingsDir: string) => ({ dataDir: join(x.dir, 'unused'), settingsDir, eventsDir: root, pinned: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'unconfigured', program: 'ftc', version: 'test', lan: false });

it('the Events home that stands in for an event asks its disk without standing still itself', async () => {
  const root = join(x.dir, 'events');
  const settingsDir = join(x.dir, 'home-machine');
  shop(root, 'shop-a');
  await new EventLibrary({ root, machineDir: settingsDir }).setCurrent('shop-a', null);
  await (await openCore(inLibrary(root, settingsDir), { defaultBackupDir: null })).close();
  disk.only = /shop-a[\\/]logs[\\/]/;
  disk.refuse = () => true;
  let asked = 0;
  const home = await openCore(inLibrary(root, settingsDir), { defaultBackupDir: null, requestRestart: () => (asked += 1), reopenMs: 40 });
  try {
    const anyone = new Device(() => `http://127.0.0.1:${home.port}`);
    expect((await anyone.get('/api/desk')).body.library.home).toBe(true);
    disk.hold = true;
    disk.refuse = null;
    await wait(400);
    expect(await within(anyone.post('/api/robot/stop-all'), 2000)).toMatchObject({ status: 200 });
    expect(asked).toBe(0);
    expect(disk.stood).toEqual([]);
    disk.release();
    await until(() => asked === 1);
  } finally {
    disk.reset();
    await home.close();
  }
});

it.each([['the check before it', 0], ['the choice itself', 2]])('an emergency raised while another event is chosen and the disk stands still at %s keeps this event', async (_name, after) => {
  const root = join(x.dir, 'events');
  const settingsDir = join(x.dir, 'switch-machine');
  for (const id of ['shop-a', 'shop-b']) shop(root, id);
  const library = new EventLibrary({ root, machineDir: settingsDir });
  await library.setCurrent('shop-a', null);
  const core = await openCore(inLibrary(root, settingsDir), { defaultBackupDir: null });
  try {
    const admin = new Device(() => `http://127.0.0.1:${core.port}`);
    await x.ok('/api/wizard/admin-code', { code: CODE, confirm: CODE }, admin);
    // Each save of the file is a write and an fsync.
    let calls = 0;
    disk.only = { test: (file: string) => file.includes('library.json') && (calls += 1) > after } as RegExp;
    disk.hold = true;
    const open = admin.post('/api/events/open', { id: 'shop-b' });
    await until(() => calls > after);
    expect(await within(admin.post('/api/emergency/raise', { kind: 'evacuate', confirm: true }), 4000)).toMatchObject({ status: 200, body: { ok: true } });
    disk.release();
    expect(await open).toMatchObject({ body: { ok: false, says: LIBRARY_SAYS.emergency } });
    expect(library.current()).toBe('shop-a');
    expect(core.state().alerts.emergency).toMatchObject({ kind: 'evacuate' });
    expect(disk.stood).toEqual([]);
  } finally {
    await core.close();
  }
});
