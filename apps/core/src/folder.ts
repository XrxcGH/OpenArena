/**
 * The event folder. One folder per event:
 *
 *   event.json  teams.json  schedule.json
 *   logs/       the append-only NDJSON event log, one file per stream
 *   snapshots/  state snapshots for fast start
 *   audit/      the audit trail for corrections and settings
 *   exports/    result exports
 */

import { close, closeSync, existsSync, fstat, fsync, fsyncSync, mkdir, mkdirSync, open, openSync, readFileSync, rename, renameSync, rm, rmSync, truncate, write, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const FOLDER_PARTS = ['logs', 'snapshots', 'audit', 'exports'] as const;

export class EventFolder {
  constructor(readonly root: string) {}

  ensure(): void {
    mkdirSync(this.root, { recursive: true });
    for (const part of FOLDER_PARTS) mkdirSync(join(this.root, part), { recursive: true });
  }

  /** ensure, without holding up the core's thread. */
  async ensureLater(): Promise<void> {
    for (const part of FOLDER_PARTS) await makeDirLater(join(this.root, part));
  }

  path(...parts: string[]): string {
    return join(this.root, ...parts);
  }

  readJson<T>(name: string): T | null {
    const file = this.path(name);
    if (!existsSync(file)) return null;
    return JSON.parse(readFileSync(file, 'utf8')) as T;
  }

  /** Like readJson, but a damaged file reads as missing instead of stopping the core. */
  readJsonSafe<T>(name: string): T | null {
    try {
      return this.readJson<T>(name);
    } catch {
      return null;
    }
  }

  writeJson(name: string, value: unknown): void {
    atomicWrite(this.path(name), jsonText(value));
  }
}

/** A setup file's text. */
export const jsonText = (value: unknown): string => `${JSON.stringify(value, null, 2)}\n`;

/** Writes every byte. The system may write only some of them (a disk that is filling up), so it goes on from there. */
export function writeAll(fd: number, bytes: Uint8Array): void {
  for (let done = 0; done < bytes.length; ) {
    const wrote = writeSync(fd, bytes, done, bytes.length - done);
    if (wrote <= 0) throw Object.assign(new Error('The disk took no more data.'), { code: 'ENOSPC' });
    done += wrote;
  }
}

/** Writes a file so a crash leaves either the old or the new content, never half of one. */
export function atomicWrite(file: string, content: string | Uint8Array): void {
  mkdirSync(dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  try {
    const fd = openSync(tmp, 'w');
    try {
      writeAll(fd, typeof content === 'string' ? Buffer.from(content, 'utf8') : content);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(tmp, file);
  } catch (err) {
    try {
      rmSync(tmp, { force: true });
    } catch {
      // The first error is the one to report.
    }
    throw err;
  }
}

/** One call of node:fs that does not hold up the core's thread, however long the disk takes. */
function later<T = void>(call: (done: (err: NodeJS.ErrnoException | null, value?: T) => void) => void): Promise<T> {
  return new Promise((resolve, reject) => call((err, value) => (err ? reject(err) : resolve(value as T))));
}

export const fsyncLater = (fd: number): Promise<void> => later((done) => fsync(fd, done));
export const sizeLater = async (fd: number): Promise<number> => (await later<{ size: number }>((done) => fstat(fd, done))).size;
export const truncateLater = (file: string, length: number): Promise<void> => later((done) => truncate(file, length, done));

/** writeAll, without holding up the core's thread. */
export async function writeAllLater(fd: number, bytes: Uint8Array): Promise<void> {
  for (let done = 0; done < bytes.length; ) {
    const wrote = await later<number>((cb) => write(fd, bytes, done, bytes.length - done, null, cb));
    if (wrote <= 0) throw Object.assign(new Error('The disk took no more data.'), { code: 'ENOSPC' });
    done += wrote;
  }
}

/** atomicWrite, without holding up the core's thread. Two of these for one file must not run at once (see Line). */
export async function atomicWriteLater(file: string, content: string | Uint8Array): Promise<void> {
  await makeDirLater(dirname(file));
  const tmp = `${file}.${process.pid}.later.tmp`;
  try {
    const fd = await later<number>((done) => open(tmp, 'w', done));
    try {
      await writeAllLater(fd, typeof content === 'string' ? Buffer.from(content, 'utf8') : content);
      await fsyncLater(fd);
    } finally {
      await later((done) => close(fd, done));
    }
    await renameLater(tmp, file);
  } catch (err) {
    await removeLater(tmp).catch(() => undefined); // The first error is the one to report.
    throw err;
  }
}

/** Makes a folder and the ones above it, without holding up the core's thread. */
export const makeDirLater = (dir: string): Promise<void> => later((done) => mkdir(dir, { recursive: true }, (err) => done(err)));

export const renameLater = (from: string, to: string): Promise<void> => later((done) => rename(from, to, done));

/** Adds text to a file, on the disk before it resolves. */
export async function appendLater(file: string, text: string): Promise<void> {
  await makeDirLater(dirname(file));
  const fd = await later<number>((done) => open(file, 'a', done));
  try {
    await writeAllLater(fd, Buffer.from(text, 'utf8'));
    await fsyncLater(fd);
  } finally {
    await later((done) => close(fd, done));
  }
}

/** Rejects when a file cannot be opened to add to it. */
export async function checkOpensLater(file: string): Promise<void> {
  const fd = await later<number>((done) => open(file, 'a', done));
  await later((done) => close(fd, done));
}

export const removeLater = (file: string): Promise<void> => later((done) => rm(file, { force: true }, done));

/** Jobs for one disk, one after another, so a disk that hangs holds one of the system's few file threads and not all. */
export class Line {
  #last: Promise<unknown> = Promise.resolve();

  add<T>(job: () => Promise<T>): Promise<T> {
    const mine = this.#last.then(job);
    this.#last = mine.catch(() => undefined);
    return mine;
  }

  /** Resolves once every job added so far is over, however it went. */
  async empty(): Promise<void> {
    await this.#last;
  }
}
