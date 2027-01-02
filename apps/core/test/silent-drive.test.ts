/**
 * A backup drive that does not answer, under a real core. An asynchronous call on it holds one of the system's four
 * file threads for good, as a dead drive does, and a synchronous one holds the core's own thread.
 */

import { pbkdf2 } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { blankEvent } from '@openarena/domain';
import type { EnvelopeInput } from '@openarena/event-log';
import { BACKUP_SAYS, BackupStore } from '../src/allinone/backup.js';
import { startCore, type RunningCore, type StartOptions } from '../src/core.js';
import { resolveEventFolder } from '../src/desk/library.js';
import { Line } from '../src/folder.js';
import { askOutside, DriveBusyError, DriveSilentError, DrivesFullError, drivesFull, holdSilent, readFirst, readOutside, writtenWithin } from '../src/outside.js';
import { Device } from './device.js';
import { until } from './held-disk.js';

const ADMIN = 'Kestrel-Harbor-42';
const KEY = 'shop-silent';
const DRIVE = /[\\/]backups([\\/]|$)/;

/** `only`: while it is set, just the reads of such a file hang. */
const drive = { dead: false, open: 0, most: 0, sync: 0, only: null as RegExp | null };
/** Holds one of the system's file threads until the drive is back. */
const hang = async (): Promise<void> => {
  drive.open += 1;
  drive.most = Math.max(drive.most, drive.open);
  while (drive.dead) await new Promise<void>((done) => pbkdf2('x', 'y', 400_000, 64, 'sha512', () => done()));
  drive.open -= 1;
};

let undo: () => void;
beforeAll(() => {
  const ASYNC = ['access', 'readFile', 'mkdir'];
  const LATER = ['readdir', 'stat', 'readFile', 'mkdir', 'access'];
  const SYNC = ['existsSync', 'readdirSync', 'readFileSync', 'statSync', 'openSync'];
  const pick = (from: object, names: string[]) => Object.fromEntries(names.map((n) => [n, (from as any)[n]]));
  const real = { fs: pick(fs, [...ASYNC, ...SYNC]), fsp: pick(fsp, LATER) } as Record<string, Record<string, (...args: any[]) => any>>;
  const onDrive = (path: unknown): boolean => drive.dead && DRIVE.test(String(path));
  for (const name of LATER) {
    (fsp as any)[name] = async (path: string, ...rest: unknown[]) => {
      if (onDrive(path) && (!drive.only || (name === 'readFile' && drive.only.test(String(path))))) await hang();
      return real.fsp![name]!(path, ...rest);
    };
  }
  for (const name of ASYNC) {
    (fs as any)[name] = (path: string, ...rest: unknown[]) => void (onDrive(path) ? hang().then(() => real.fs![name]!(path, ...rest)) : real.fs![name]!(path, ...rest));
  }
  for (const name of SYNC) {
    (fs as any)[name] = (path: string, ...rest: unknown[]) => {
      if (onDrive(path)) {
        drive.sync += 1;
        // The first one is enough to see it, and the test ends.
        if (drive.sync === 1) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 3000);
      }
      return real.fs![name]!(path, ...rest);
    };
  }
  syncBuiltinESMExports();
  undo = () => {
    Object.assign(fs, real.fs);
    Object.assign(fsp, real.fsp);
    syncBuiltinESMExports();
  };
});
afterAll(() => undo());

let dir: string;
let core: RunningCore;
let admin: Device;
const backups = () => join(dir, 'backups', `openarena-backup-${KEY}`);

const event = (key: string) => JSON.stringify({ ...blankEvent(), eventKey: key, name: `Shop ${key}`, shortName: key, startDate: '2027-01-16', endDate: '2027-01-16', timeZone: 'America/Chicago', hostKind: 'groundworkInHouse', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', fieldSystemMode: 'allInOne', wizardCompletedAt: '2026-12-20T12:00:00.000Z' });
async function boot(options: StartOptions = {}): Promise<void> {
  const cfg = { dataDir: join(dir, 'unused'), settingsDir: join(dir, 'machine'), eventsDir: join(dir, 'events'), pinned: false, surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, eventKey: 'unconfigured', program: 'ftc', version: 'test', lan: false } as Parameters<typeof resolveEventFolder>[0];
  const opened = resolveEventFolder(cfg);
  core = await startCore({ ...cfg, dataDir: opened.dataDir, eventKey: opened.eventKey }, { library: opened.library, home: opened.home, currentId: opened.currentId, robotManualLoop: true, backupWaitMs: 3000, ...options });
}
const log = (type: string, data: object) => core.append({ program: 'ftc', eventKey: KEY, source: 'openarena', confidence: 'authoritative', visibility: 'public', type, data } as unknown as EnvelopeInput);
const SIDES = [{ id: 'red', teams: ['99901', '99902'] }, { id: 'blue', teams: ['99903', '99904'] }];
function match(n: number, ...then: string[]): string {
  const matchKey = `qm${n}`;
  log('match.scheduled', { matchKey, level: 'qualification', number: n, fieldId: '1', scheduledStart: '2027-02-06T09:00:00.000-08:00', sides: SIDES });
  for (const type of then) log(type, { matchKey, fieldId: '1', isReplay: false, sides: SIDES, reviewerRole: 'official' });
  return matchKey;
}

beforeEach(async () => {
  Object.assign(drive, { dead: false, open: 0, most: 0, sync: 0, only: null });
  dir = mkdtempSync(join(tmpdir(), 'openarena-silent-'));
  for (const id of ['default', 'other']) mkdirSync(join(dir, 'events', id, 'logs'), { recursive: true });
  writeFileSync(join(dir, 'events', 'default', 'event.json'), event(KEY));
  writeFileSync(join(dir, 'events', 'other', 'event.json'), event('shop-other'));
  await boot();
  admin = new Device(() => `http://127.0.0.1:${core.port}`);
  expect((await admin.post('/api/wizard/admin-code', { code: ADMIN, confirm: ADMIN })).status).toBe(200);
  match(1, 'match.loaded', 'match.started', 'match.ended', 'score.review.started', 'match.committed');
  await core.saved();
  expect((await admin.post('/api/backup/now')).status).toBe(200);
  expect((await admin.post('/api/backup/restore', { path: backups(), confirm: true, adminCode: ADMIN })).status).toBe(200);
}, 60_000);
afterEach(async () => {
  drive.dead = false;
  await until(() => drive.open === 0);
  await core.close();
  rmSync(dir, { recursive: true, force: true });
});

const status = () => admin.get('/api/backup');
const check = () => admin.post('/api/backup/restore/check', { path: backups() });
const details = async () => admin.get(`/api/events/details?id=${encodeURIComponent((await admin.get('/api/events')).body.events.find((e: { eventKey: string }) => e.eventKey === 'shop-other').id)}`);

/** This answers as fast as on any day. */
async function soon<T extends { status: number }>(what: string, call: () => Promise<T>): Promise<T> {
  const from = performance.now();
  const r = await call();
  expect(r.status, `${what}: ${JSON.stringify(r)}`).toBe(200);
  expect(performance.now() - from, what).toBeLessThan(1000);
  return r;
}
/** The stops, a score, and the admin code. */
async function everythingElse(): Promise<void> {
  const [first, second] = [match(2, 'match.loaded', 'match.started'), match(3, 'match.loaded', 'match.started')];
  await soon('STOP MATCH', () => admin.post('/api/match/abort', { matchKey: first }));
  expect(core.state().matches.byKey[first]!.state).toBe('aborted');
  await soon('EMERGENCY', () => admin.post('/api/emergency/raise', { kind: 'medical', confirm: true }));
  await soon('Stop All', () => admin.post('/api/robot/stop-all'));
  expect(core.state().matches.byKey[second]!.state).toBe('aborted');
  await soon('the save of a score', async () => {
    match(4, 'match.committed');
    await core.saved();
    return { status: 200 };
  });
  await soon('the admin code', () => new Device(() => `http://127.0.0.1:${core.port}`).post('/api/session', { role: 'desk', code: ADMIN }));
}

// Off Windows, sameDrive asks the drive itself (backup.ts). OpenArena is released for Windows only.
describe.skipIf(process.platform !== 'win32')('a backup drive that never answers', () => {
  it.each([
    ['the check of a backup', check, { status: 503, body: { ok: false, says: BACKUP_SAYS.silent } }],
    ['the backup status with a restore that waits', status, { status: 200, body: { staged: { compare: null }, warnings: expect.arrayContaining([BACKUP_SAYS.silent]) } }],
    ['the Delete event dialog', details, { status: 200, body: { details: { backup: null, backupUnknown: true } } }],
    ['a new backup folder', () => admin.post('/api/backup/location', { path: join(dir, 'backups', 'new') }), { status: 422, body: { problems: [BACKUP_SAYS.silent] } }],
  ])('%s holds up no stop, and says it in the end', async (_what, ask, says) => {
    drive.dead = true;
    const asked = ask();
    await soon('a Stop All right after it', () => admin.post('/api/robot/stop-all'));
    await until(() => drive.open === 1 || drive.sync > 0);
    await everythingElse();
    if (says.status !== 503) expect(await asked).toMatchObject(says);
    expect(drive).toMatchObject({ sync: 0, most: 1 });
    // The check waits for 30 seconds, so here only its drive comes back.
    drive.dead = false;
    await asked;
  }, 40_000);

  it('gives every page one answer while one read hangs, and a backup beside it holds one thread more at most', async () => {
    drive.dead = true;
    const asked = Promise.all([status(), status(), status(), status(), check(), details()]);
    await until(() => drive.open === 1 || drive.sync > 0);
    await everythingElse();
    const [one, , , , checked, dialog] = await asked;
    expect(one!.body.warnings).toContain(BACKUP_SAYS.silent);
    expect(checked).toMatchObject({ status: 503, body: { says: BACKUP_SAYS.silent } });
    expect(dialog!.body.details).toMatchObject({ backup: null, backupUnknown: true });
    // From memory now, and the next backup says the same.
    for (let i = 0; i < 4; i += 1) expect((await soon('the status', status)).body.warnings).toContain(BACKUP_SAYS.silent);
    expect((await admin.post('/api/backup/now')).body.says).toContain(BACKUP_SAYS.noAnswer);
    await soon('Stop All', () => admin.post('/api/robot/stop-all'));
    expect(drive).toMatchObject({ sync: 0, most: 1 });
    drive.dead = false;
    await until(() => drive.open === 0);
    await until(async () => (await status()).body.staged.compare !== null);
    expect((await admin.post('/api/backup/now')).status).toBe(200);
  }, 60_000);

  it('a backup that hangs first keeps every read of its drive away', async () => {
    drive.dead = true;
    expect((await admin.post('/api/backup/now')).body.says).toContain(BACKUP_SAYS.noAnswer);
    expect((await soon('the status', status)).body.warnings).toContain(BACKUP_SAYS.silent);
    expect(await check()).toMatchObject({ status: 503 });
    expect(drive).toMatchObject({ sync: 0, most: 1 });
  }, 30_000);

  it('counts two backups that wait for one drive as one hang', async () => {
    drive.dead = true;
    await Promise.all([admin.post('/api/backup/now'), admin.post('/api/backup/now')]);
    expect(drivesFull()).toBe(false);
  }, 30_000);

  it('says busy, not silent, to a poll that waits behind a long check', async () => {
    const long = askOutside(backups(), 30_000, (ask) => ask(() => new Promise<void>((done) => setTimeout(done, 5000))));
    const { body } = await status();
    expect(body.staged).toMatchObject({ compare: null, compareState: 'busy' });
    expect(body.warnings).not.toContain(BACKUP_SAYS.silent);
    await long;
    expect((await status()).body.staged).toMatchObject({ compare: { behind: false }, compareState: 'done' });
  }, 30_000);

  it('uses a log that was read too late the next time', async () => {
    // A longer log than the one that was read for the restore.
    match(2, 'match.loaded', 'match.started', 'match.ended', 'score.review.started', 'match.committed');
    await core.saved();
    expect((await admin.post('/api/backup/now')).status).toBe(200);
    Object.assign(drive, { dead: true, only: /\.ndjson$/ });
    await expect(readOutside(backups(), 300, () => true)).rejects.toBeInstanceOf(DriveSilentError);
    drive.dead = false;
    await until(() => drive.open === 0);
    await new Promise((done) => setTimeout(done, 100));
    // The log would hang again, were it read again.
    drive.dead = true;
    expect(await readOutside(backups(), 1000, () => true)).toBe(true);
  }, 30_000);
});

describe('a drive that is back after the start', () => {
  it.each([[undefined, false], [0, true]])('compares the log with its backup only while no match runs, and with one always on, after a while anyway (%s)', async (compareLatestMs, whileRunning) => {
    const file = join(dir, 'events', 'default', 'logs', `${encodeURIComponent(`openarena:${KEY}`)}.ndjson`);
    const before = readFileSync(file, 'utf8').split('\n').findIndex((l) => l.includes('"match.scheduled"'));
    await core.close();
    // The result of the first match is only in the backup now.
    rmSync(join(dir, 'events', 'default', 'snapshots'), { recursive: true, force: true });
    writeFileSync(file, `${readFileSync(file, 'utf8').split('\n').slice(0, before).join('\n')}\n`);
    drive.dead = true;
    await boot({ ...(compareLatestMs === undefined ? {} : { compareLatestMs }) });
    drive.dead = false;
    await until(() => drive.open === 0);
    const missing = async () => (await admin.get('/api/desk')).body.health.logDamage.flatMap((d: { missingMatches?: string[] }) => d.missingMatches ?? []);
    const matchKey = match(5, 'match.loaded', 'match.started');
    expect((await admin.post('/api/backup/now')).status).toBe(200);
    await new Promise((done) => setTimeout(done, 500));
    expect(await missing()).toEqual(whileRunning ? ['Q1'] : []);
    expect((await admin.post('/api/match/abort', { matchKey })).status).toBe(200);
    expect((await admin.post('/api/backup/now')).status).toBe(200);
    await until(async () => (await missing()).length === 1);
  }, 40_000);
});

describe('one reader of a drive', () => {
  it('asks nothing more after the first call that is out of time', async () => {
    const asked: number[] = [];
    let back = (): void => undefined;
    const job = askOutside('E:\\x', 50, async (ask) => {
      for (const n of [1, 2, 3]) await ask(() => (asked.push(n), n < 2 ? Promise.resolve() : new Promise<void>((done) => (back = done))));
    });
    await expect(job).rejects.toBeInstanceOf(DriveSilentError);
    expect(asked).toEqual([1, 2]);
    await expect(askOutside('E:\\x', 50, (ask) => ask(async () => void asked.push(4)))).rejects.toBeInstanceOf(DriveSilentError);
    back();
    await new Promise((done) => setTimeout(done, 5));
    await askOutside('E:\\x', 50, (ask) => ask(async () => void asked.push(5)));
    expect(asked).toEqual([1, 2, 5]);
  });
});

// Off Windows every folder counts as one drive.
describe.skipIf(process.platform !== 'win32')('drives that do not answer', () => {
  /** A read of this drive that comes back only when told to. */
  async function hung(path: string): Promise<() => Promise<void>> {
    let back = (): void => undefined;
    await expect(askOutside(path, 30, (ask) => ask(() => new Promise<void>((done) => (back = done))))).rejects.toBeInstanceOf(DriveSilentError);
    return async () => {
      back();
      await new Promise((done) => setTimeout(done, 5));
    };
  }
  const answers = (path: string) => askOutside(path, 1000, (ask) => ask(async () => 'there'));

  it('leave another drive to be chosen, a third one not while two hang, and are asked again once back', async () => {
    const machine = mkdtempSync(join(tmpdir(), 'openarena-drives-'));
    const store = new BackupStore(machine);
    const choose = () => store.setTarget(join(machine, 'stick'), 'Stick', join(machine, 'event'));
    const e = await hung('E:\\x');
    await expect(answers('E:\\y')).rejects.toBeInstanceOf(DriveSilentError);
    expect(await choose()).toEqual([]);
    const f = await hung('F:\\x');
    await expect(answers('G:\\x')).rejects.toBeInstanceOf(DrivesFullError);
    expect(await choose()).toEqual([BACKUP_SAYS.twoSilent]);
    await e();
    expect(await answers('E:\\y')).toBe('there');
    await f();
    expect(await answers('G:\\x')).toBe('there');
    rmSync(machine, { recursive: true, force: true });
  });

  it('hold two calls of one drive, and another drive still works, with one call at a time', async () => {
    const back = [await hung('E:\\x'), holdSilent('E:\\y')];
    try {
      expect(drivesFull()).toBe(false);
      expect(await answers('F:\\x')).toBe('there');
      let wrote = (): void => undefined;
      const backup = writtenWithin('F:\\x', new Promise<void>((done) => (wrote = done)), 5000);
      await expect(answers('F:\\x')).rejects.toBeInstanceOf(DriveBusyError);
      wrote();
      expect(await backup).toBe(true);
      const read = askOutside('F:\\x', 1000, (ask) => ask(async () => readFirst()));
      expect(await read).toBe(true);
      expect(readFirst()).toBe(false);
      back.push(holdSilent('F:\\x'));
      await expect(answers('G:\\x')).rejects.toBeInstanceOf(DrivesFullError);
    } finally {
      for (const b of back) await b();
    }
    expect(await answers('E:\\x')).toBe('there');
  });

  it('keep one file thread free while a backup to the first drive is still waited for', async () => {
    const back = await hung('E:\\x');
    const wrote: Array<() => void> = [];
    const backup = (path: string) => writtenWithin(path, new Promise<void>((done) => wrote.push(done)), 5000);
    const going = [backup('E:\\x')];
    try {
      expect(readFirst()).toBe(false);
      going.push(backup('F:\\x'));
      await expect(answers('F:\\x')).rejects.toBeInstanceOf(DriveBusyError);
    } finally {
      for (const w of wrote) w();
      await Promise.all(going);
      await back();
    }
    expect(await answers('F:\\x')).toBe('there');
  });

  it('do not hold up a write to another folder in the line of slow writes', async () => {
    const machine = mkdtempSync(join(tmpdir(), 'openarena-drives-'));
    const slow = new Line();
    let back = (): void => undefined;
    void slow.add(() => new Promise<void>((done) => (back = done)));
    const store = new BackupStore(machine, { defaultPath: join(machine, 'stick'), line: slow });
    mkdirSync(join(machine, 'event', 'logs'), { recursive: true });
    const write = () => store.write(join(machine, 'event'), 'shop');
    vi.spyOn(store, 'target').mockReturnValueOnce({ path: '\\\\nobody\\there\\x', label: 'x', isDefault: false });
    const first = write();
    expect(await write()).toMatchObject({ ok: true });
    back();
    expect(await first).toMatchObject({ ok: false });
    expect(await write()).toMatchObject({ ok: true });
    rmSync(machine, { recursive: true, force: true });
  });

  it('are not what a drive is called that is only busy, and a job that gave up in the line never runs', async () => {
    const long = askOutside('E:\\x', 1000, (ask) => ask(() => new Promise<void>((done) => setTimeout(done, 300))));
    let ran = false;
    await expect(askOutside('E:\\y', 50, async () => void (ran = true))).rejects.toBeInstanceOf(DriveBusyError);
    await long;
    expect(await answers('E:\\y')).toBe('there');
    expect(ran).toBe(false);
  });
});
