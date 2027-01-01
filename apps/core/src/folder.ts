/**
 * The event folder. One folder per event:
 *
 *   event.json  teams.json  schedule.json
 *   logs/       the append-only NDJSON event log, one file per stream
 *   snapshots/  state snapshots for fast start
 *   audit/      the audit trail for corrections and settings
 *   exports/    result exports
 */

import { access, close, closeSync, fstat, fsync, fsyncSync, mkdir, mkdirSync, open, openSync, readFile, rename, renameSync, rm, rmSync, truncate, write, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { existsSync, readFileSync } from './outside.js';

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
    return JSON.parse(readFileSync(file).toString('utf8')) as T;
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

/** A new content of a file, whole and on the disk beside it. The file changes only with `place`. */
export interface ReadyFile {
  place(): Promise<void>;
  drop(): Promise<void>;
}

/** The first half of atomicWriteLater, for a change that may still be called off. */
export async function prepareLater(file: string, content: string | Uint8Array): Promise<ReadyFile> {
  await makeDirLater(dirname(file));
  const tmp = `${file}.${process.pid}.later.tmp`;
  const drop = (): Promise<void> => removeLater(tmp).catch(() => undefined);
  try {
    const fd = await later<number>((done) => open(tmp, 'w', done));
    try {
      await writeAllLater(fd, typeof content === 'string' ? Buffer.from(content, 'utf8') : content);
      await fsyncLater(fd);
    } finally {
      await later((done) => close(fd, done));
    }
  } catch (err) {
    await drop(); // The first error is the one to report.
    throw err;
  }
  return {
    drop,
    async place() {
      try {
        await renameLater(tmp, file);
      } catch (err) {
        await drop();
        throw err;
      }
    },
  };
}

/** atomicWrite, without holding up the core's thread. Two of these for one file must not run at once (see Line). */
export async function atomicWriteLater(file: string, content: string | Uint8Array): Promise<void> {
  await (await prepareLater(file, content)).place();
}

/** readFileSync, without holding up the core's thread. */
export const readLater = (file: string): Promise<Buffer> => later<Buffer>((done) => readFile(file, done));

/** existsSync, without holding up the core's thread. */
export const existsLater = (file: string): Promise<boolean> => later((done) => access(file, done)).then(() => true, () => false);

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

/** Rejects when a file cannot be opened to add to it. With `trial`, also when it does not take these bytes; they are taken out again. */
export async function checkOpensLater(file: string, trial: Uint8Array | null): Promise<void> {
  const fd = await later<number>((done) => open(file, 'a', done));
  try {
    if (!trial) return;
    const size = await sizeLater(fd);
    try {
      await writeAllLater(fd, trial);
      await fsyncLater(fd);
    } finally {
      // A kill here, or a disk that is almost full, leaves some of them. Every reader of a log skips them, also after a last line that a crash cut off.
      await truncateLater(file, size);
    }
  } finally {
    await later((done) => close(fd, done));
  }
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
