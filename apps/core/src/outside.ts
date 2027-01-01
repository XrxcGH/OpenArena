/**
 * Reads of a backup folder while the core runs. It can be on a USB drive or a network that does not answer, and such a
 * read never ends: it would hold the core's own thread, or for good one of the system's four file threads, which the
 * event log and the admin code use too. So the core reads one outside folder at a time, never waits longer than asked,
 * and while a read has not come back every other one gets that answer at once.
 *
 * The folder is read into memory first. Then `use` looks at it with the four calls below, which are the ones of node:fs
 * for every other path.
 */

import * as fs from 'node:fs';
import * as later from 'node:fs/promises';
import { join, resolve, sep, win32 } from 'node:path';
import { endsWithin } from './watchdog.js';

/** The drive of an outside folder did not answer in time. */
export class DriveSilentError extends Error {
  constructor() {
    super('The drive does not answer.');
  }
}

/** What a folder's entry is: a folder with these names, a file with these bytes, only there, or an error to throw. */
interface Found {
  names?: string[];
  bytes?: Buffer;
  size?: number;
  mtimeMs?: number;
  error?: NodeJS.ErrnoException;
}
type Seen = { root: string; files: Map<string, Found> };

/** The setup files of a backup, and its own. The logs are read too. */
const FILES = ['event.json', 'teams.json', 'backup.json'] as const;

/** The outside folder in memory, while `use` runs. */
let seen: Seen | null = null;
/** The last folder read: the desk asks for the staged restore every few seconds, and a log that did not change is not read again. */
let last: Seen | null = null;
/** The one job that runs, and those that wait for it. */
let line: Promise<unknown> = Promise.resolve();
/** A read that has not come back in time, and a backup (held by core.ts). */
const silent = new Set<{ path: string }>();

const sameRoot = (a: string, b: string): boolean => process.platform !== 'win32' || win32.parse(resolve(a)).root.toLowerCase() === win32.parse(resolve(b)).root.toLowerCase();
/** Something on the drive of this folder has not come back yet. */
export const driveSilent = (path: string): boolean => [...silent].some((s) => sameRoot(s.path, path));

/** Says that a call on this folder does not come back. The result says that it did. */
export function holdSilent(path: string): () => void {
  const mine = { path };
  silent.add(mine);
  return () => void silent.delete(mine);
}

let reading = false;
type Ask = <T>(call: (signal: AbortSignal) => Promise<T>) => Promise<T>;

/** Runs a job that asks an outside folder, one call after another, when no other job does. It stops at the first call that is out of time. */
export async function askOutside<T>(path: string, waitMs: number, job: (ask: Ask) => Promise<T>): Promise<T> {
  const until = performance.now() + waitMs;
  const mustAnswer = (): void => {
    if (reading || driveSilent(path) || performance.now() >= until) throw new DriveSilentError();
  };
  const ask: Ask = async (call) => {
    mustAnswer();
    const stop = new AbortController();
    const going = call(stop.signal);
    if (await endsWithin(going, until - performance.now())) return going;
    // A whole file is read in parts: it goes no further than the one that hangs.
    stop.abort();
    reading = true;
    const back = holdSilent(path);
    void going.catch(() => undefined).finally(() => {
      reading = false;
      back();
    });
    throw new DriveSilentError();
  };
  mustAnswer();
  const mine = line.then(() => job(ask));
  line = mine.catch(() => undefined);
  if (await endsWithin(mine, waitMs + 50)) return mine;
  throw new DriveSilentError();
}

/** The files of a backup folder that anybody here looks at, as they are now. */
async function load(dir: string, ask: Ask): Promise<Seen> {
  const root = resolve(dir);
  const files: Seen['files'] = new Map();
  const note = async (path: string, call: () => Promise<Found>): Promise<Found> => {
    const found = await call().catch((error: NodeJS.ErrnoException): Found => {
      if (error instanceof DriveSilentError) throw error;
      return { error };
    });
    files.set(path, found);
    return found;
  };
  const names = async (path: string): Promise<string[]> => {
    const found = await note(path, async () => ({ names: await ask(() => later.readdir(path)) }));
    for (const n of found.names ?? []) files.set(join(path, n), {});
    return found.names ?? [];
  };
  const bytes = (path: string) =>
    note(path, async () => {
      const { size, mtimeMs } = await ask(() => later.stat(path));
      const old = last?.files.get(path);
      if (old?.bytes && old.size === size && old.mtimeMs === mtimeMs) return old;
      return { size, mtimeMs, bytes: await ask((signal) => later.readFile(path, { signal })) };
    });
  await names(root);
  if (!files.get(root)!.error) {
    const logs = join(root, 'logs');
    for (const n of await names(logs)) if (n.endsWith('.ndjson')) await bytes(join(logs, n));
    for (const n of FILES) await bytes(join(root, n));
  }
  return (last = { root, files });
}

/** Reads a backup folder, then gives what `use` says about it. Rejects with DriveSilentError when the drive does not answer within `waitMs`. */
export function readOutside<T>(dir: string, waitMs: number, use: () => T): Promise<T> {
  return askOutside(dir, waitMs, async (ask) => {
    seen = await load(dir, ask);
    try {
      return use();
    } finally {
      seen = null;
    }
  });
}

const missing = (path: string): Found => ({ error: Object.assign(new Error(`ENOENT: no such file or directory, '${path}'`), { code: 'ENOENT' }) });

/** What is known of a path in the folder that is in memory. Null: it is not in there, so the disk says. */
function at(path: string): Found | null {
  if (!seen) return null;
  const full = resolve(path);
  if (full !== seen.root && !full.startsWith(seen.root.endsWith(sep) ? seen.root : seen.root + sep)) return null;
  return seen.files.get(full) ?? missing(path);
}
function take<K extends keyof Found>(found: Found, what: K): NonNullable<Found[K]> {
  if (found.error) throw found.error;
  if (found[what] === undefined) throw new Error('This part of the backup was not read.');
  return found[what]!;
}

export function existsSync(path: string): boolean {
  const found = at(path);
  return found ? !found.error : fs.existsSync(path);
}
export function readdirSync(path: string): string[] {
  const found = at(path);
  return found ? take(found, 'names') : fs.readdirSync(path);
}
export function readFileSync(path: string): Buffer {
  const found = at(path);
  return found ? take(found, 'bytes') : fs.readFileSync(path);
}
/** The first bytes of a file. */
export function firstBytes(path: string, count: number): Buffer {
  const found = at(path);
  if (found) return take(found, 'bytes').subarray(0, count);
  const fd = fs.openSync(path, 'r');
  try {
    const buf = Buffer.alloc(count);
    return buf.subarray(0, fs.readSync(fd, buf, 0, count, 0));
  } finally {
    fs.closeSync(fd);
  }
}
export function statSync(path: string): { size: number; mtimeMs: number } {
  const found = at(path);
  return found ? { size: take(found, 'size'), mtimeMs: take(found, 'mtimeMs') } : fs.statSync(path);
}
