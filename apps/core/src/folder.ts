/**
 * The event folder. One folder per event:
 *
 *   event.json  teams.json  schedule.json
 *   logs/       the append-only NDJSON event log, one file per stream
 *   snapshots/  state snapshots for fast start
 *   audit/      the audit trail for corrections and settings
 *   exports/    result exports
 *
 * Every JSON write is atomic: write a temporary file, flush it, then rename.
 */

import { closeSync, existsSync, fsyncSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const FOLDER_PARTS = ['logs', 'snapshots', 'audit', 'exports'] as const;

export class EventFolder {
  constructor(readonly root: string) {}

  /** Creates the folder and its parts. Throws if the disk refuses. */
  ensure(): void {
    mkdirSync(this.root, { recursive: true });
    for (const part of FOLDER_PARTS) mkdirSync(join(this.root, part), { recursive: true });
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
    atomicWrite(this.path(name), `${JSON.stringify(value, null, 2)}\n`);
  }
}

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
