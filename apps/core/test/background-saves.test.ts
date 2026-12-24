/** What the core does while a save is on its way, and after the disk refused it. */

import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import { BACKUP_SAYS } from '../src/allinone/backup.js';
import { Device } from './device.js';
import { CODE, HeldEvent, disk, until, useHeldDisk, wait, within } from './held-disk.js';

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
    await x.ok('/api/emergency/clear', { confirm: true });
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
    let from = performance.now();
    let longest = 0;
    const beat = setInterval(() => {
      longest = Math.max(longest, performance.now() - from);
      from = performance.now();
    }, 1);
    await wait(20);
    longest = 0;
    disk.release();
    await until(() => x.core.log.lastSeq > 5000);
    await x.ok('/api/robot/stop-all');
    expect(x.core.state().matches.byKey[matchKey]!.state).toBe('aborted');
    await Promise.all(saves);
    clearInterval(beat);
    expect(longest).toBeLessThan(800);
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
