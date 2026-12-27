/** A disk for a real core in this process: what it is asked to do stands still, or is refused, until the test says otherwise. */

import fs from 'node:fs';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { EnvelopeInput } from '@openarena/event-log';
import { startCore, type RunningCore, type StartOptions } from '../src/core.js';
import { Device } from './device.js';

type Done = (err: unknown, value?: unknown) => void;

/** The event log's files. */
export const LOGS = /[\\/]logs[\\/]/;

export const disk = {
  /** From now on nothing on `only` moves until release(). */
  hold: false,
  /** Writes of this text fail. */
  refuse: null as ((text: string) => boolean) | null,
  /** Writes go in the file, but the disk does not say that they are saved, and nothing can be cut off again. */
  stuck: false,
  /** Asked before a new file takes this one's place: true refuses it. */
  refusePlace: null as ((file: string) => boolean) | null,
  /** The files both are about. */
  only: LOGS,
  /** Files that a call held up the core's thread for while `hold` was set. */
  stood: [] as string[],
  /** Lets everything that stands still go on. */
  release(): void {
    disk.hold = false;
    for (const go of waiting.splice(0)) go();
  },
  reset(): void {
    disk.refuse = null;
    disk.refusePlace = null;
    disk.stuck = false;
    disk.release();
    disk.only = LOGS;
    disk.stood = [];
  },
};
const waiting: Array<() => void> = [];
const names = new Map<number, string>();
const mine = (fd: number): boolean => disk.only.test(names.get(fd) ?? '');

/** Puts the disk under node:fs; the result takes it out again. */
export function useHeldDisk(): () => void {
  const real = { open: fs.open, openSync: fs.openSync, rename: fs.rename, truncate: fs.truncate, write: fs.write, writeSync: fs.writeSync, fsync: fs.fsync, fsyncSync: fs.fsyncSync } as Record<string, (...args: any[]) => any>;
  const gate = (fd: number, go: () => void) => void (disk.hold && mine(fd) ? waiting.push(go) : go());
  const refused = (fd: number, data: Uint8Array): boolean => disk.refuse !== null && mine(fd) && disk.refuse(Buffer.from(data).toString('utf8'));
  const error = () => Object.assign(new Error('The disk refused it.'), { code: 'EIO' });
  const now = (fd: number) => void (disk.hold && mine(fd) && disk.stood.push(names.get(fd)!));
  Object.assign(fs, {
    openSync: (path: string, ...rest: unknown[]) => {
      const fd = real.openSync!(path, ...rest) as number;
      names.set(fd, String(path));
      return fd;
    },
    open: (path: string, ...rest: unknown[]) => {
      const done = rest.pop() as Done;
      real.open!(path, ...rest, (err: unknown, fd: number) => {
        if (!err) names.set(fd, String(path));
        done(err, fd);
      });
    },
    write: (fd: number, data: Uint8Array, offset: number, length: number, position: number | null, done: Done) =>
      gate(fd, () => (refused(fd, data) ? void setImmediate(done, error()) : real.write!(fd, data, offset, length, position, done))),
    fsync: (fd: number, done: Done) => gate(fd, () => (disk.stuck && mine(fd) ? void setImmediate(done, error()) : real.fsync!(fd, done))),
    truncate: (path: string, length: number, done: Done) => void (disk.stuck && disk.only.test(String(path)) ? setImmediate(done, error()) : real.truncate!(path, length, done)),
    rename: (from: string, to: string, done: Done) => void (disk.refusePlace?.(String(to)) ? setImmediate(done, error()) : real.rename!(from, to, done)),
    writeSync: (fd: number, data: Uint8Array, ...rest: unknown[]) => {
      now(fd);
      if (typeof data !== 'string' && refused(fd, data)) throw error();
      return real.writeSync!(fd, data, ...rest);
    },
    fsyncSync: (fd: number) => {
      now(fd);
      return real.fsyncSync!(fd);
    },
  });
  syncBuiltinESMExports();
  return () => {
    disk.reset();
    Object.assign(fs, real);
    syncBuiltinESMExports();
  };
}

export const CODE = 'Kestrel-Harbor-42';
export const EVENT = 'shop-held';
const SETTINGS = { eventKey: EVENT, name: 'Shop held', shortName: 'Shop held', startDate: '2027-02-06', endDate: '2027-02-06', timeZone: 'America/Los_Angeles', programId: 'ftc', seasonPackId: 'demo-fictional-ftc', eventTier: 'standard', fieldSystemMode: 'allInOne', official: false, hostKind: 'groundworkInHouse', hostName: 'Shop', fields: [{ fieldId: '1', label: 'Field 1' }] };

export const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
/** What a promise gave within `ms`, or 'pending'. */
export const within = <T>(p: Promise<T>, ms: number): Promise<T | 'pending'> => Promise.race([p, wait(ms).then(() => 'pending' as const)]);
export async function until(ok: () => unknown, ms = 5000): Promise<void> {
  for (const end = performance.now() + ms; !(await ok()); await wait(5)) if (performance.now() > end) throw new Error(`Not within ${ms} ms: ${ok}`);
}

/** A set up event in a real core, its desk, and a scorer's tablet. */
export class HeldEvent {
  readonly dir = mkdtempSync(join(tmpdir(), 'openarena-held-'));
  core!: RunningCore;
  readonly admin = new Device(() => this.base);
  readonly tablet = new Device(() => this.base);
  #sent = 0;

  get base(): string {
    return `http://127.0.0.1:${this.core.port}`;
  }

  async start(options: StartOptions = {}): Promise<this> {
    this.core = await startCore({ dataDir: join(this.dir, 'data'), settingsDir: join(this.dir, 'machine'), surfacesDir: null, uiDir: null, host: '127.0.0.1', port: 0, lan: false, eventKey: EVENT, program: 'ftc', version: 'test' } as Parameters<typeof startCore>[0], { defaultBackupDir: null, ...options });
    return this;
  }

  async setUp(options?: StartOptions): Promise<this> {
    await this.start(options);
    await this.ok('/api/wizard/admin-code', { code: CODE, confirm: CODE });
    await this.ok('/api/event/settings', { settings: SETTINGS });
    await this.ok('/api/wizard/finish');
    await this.ok('/api/session/sign-in', { role: 'scorer', code: CODE }, this.tablet);
    return this;
  }

  async ok(path: string, body: object = {}, device = this.admin): Promise<any> {
    const r = await device.post(path, body);
    if (r.status !== 200) throw new Error(`${path}: ${r.status} ${JSON.stringify(r.body)}`);
    return r.body;
  }

  log(type: string, data: object, visibility = 'public') {
    return this.core.append({ program: 'ftc', eventKey: EVENT, source: 'openarena', confidence: 'authoritative', visibility, type, data } as unknown as EnvelopeInput);
  }

  /** A practice match, running. */
  async practice(): Promise<string> {
    const { result } = await this.ok('/api/practice/open', { fieldId: '1', sides: [{ id: 'red', teams: ['99901'] }, { id: 'blue', teams: ['99902'] }] });
    await this.ok('/api/match/start', { matchKey: result.matchKey });
    return result.matchKey;
  }

  /** A qualification match, running. */
  async qualification(n: number): Promise<string> {
    const matchKey = `qm${n}`;
    const sides = [{ id: 'red', teams: ['99901', '99902'] }, { id: 'blue', teams: ['99903', '99904'] }];
    this.log('match.scheduled', { matchKey, level: 'qualification', number: n, fieldId: '1', scheduledStart: '2027-02-06T09:00:00.000-08:00', sides });
    this.log('match.loaded', { matchKey, fieldId: '1', isReplay: false, sides });
    this.log('match.started', { matchKey, fieldId: '1' });
    await this.core.saved();
    return matchKey;
  }

  /** Ends a match and sends every final score. */
  async toReview(matchKey: string): Promise<void> {
    await this.ok('/api/match/end', { matchKey });
    for (const { stationId } of this.core.engine.stations()) {
      await this.ok('/api/score/entry', { matchKey, stationId, device: `tablet-${stationId}`, seq: (this.#sent += 1), values: stationId === 'red' ? { 's.red.autoGears': 3 } : {}, final: true }, this.tablet);
    }
  }

  commit(matchKey: string) {
    return this.admin.post('/api/review/commit', { matchKey, screen: 'desk', confirm: true, dq: [] });
  }

  /** The log file's entries. */
  entries(): Array<{ seq: number; type: string; matchKey?: string; data: any }> {
    return readFileSync(join(this.dir, 'data', 'logs', `${encodeURIComponent(`openarena:${EVENT}`)}.ndjson`), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
  }

  async end(): Promise<void> {
    disk.reset();
    await this.core.close();
    rmSync(this.dir, { recursive: true, force: true });
  }
}

/** `until` for what a file says. Windows refuses to replace a file that is open, so it is read seldom, and the save goes first. */
export async function untilFile(check: () => boolean): Promise<void> {
  for (let i = 0; i < 20; i += 1) {
    await wait(250);
    if (check()) return;
  }
  throw new Error(`Not within 5000 ms: ${check}`);
}
