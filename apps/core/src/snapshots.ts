/**
 * State snapshots only speed up a start; the log stays the record. So one that
 * cannot be written never fails anything, and one from another version is
 * ignored: that version may have computed the state another way.
 */

import { existsSync, readFileSync } from 'node:fs';
import type { OpenArenaState } from '@openarena/domain';
import { atomicWrite, atomicWriteLater, type EventFolder, type Line } from './folder.js';
import { streamFileName } from './log.js';

export const SNAPSHOT_EVERY_EVENTS = 500;
export const SNAPSHOT_EVERY_MS = 60_000;

export interface Snapshot {
  stream: string;
  throughSeq: number;
  /** The core version that computed `state`. Absent before beta 6. */
  version?: string;
  writtenAt: string;
  state: OpenArenaState;
}

export class Snapshotter {
  #lastSeq = 0;
  #lastAt = 0;
  #ok = true;
  /** Where snapshots are written without holding up the core's thread; null while the core starts. */
  #line: Line | null = null;
  #writing = false;

  constructor(
    private readonly folder: EventFolder,
    private readonly version: string,
    private readonly now: () => number = Date.now,
  ) {}

  file(stream: string): string {
    return this.folder.path('snapshots', streamFileName(stream).replace(/\.ndjson$/, '.json'));
  }

  load(stream: string): Snapshot | null {
    const file = this.file(stream);
    if (!existsSync(file)) return null;
    try {
      const snap = JSON.parse(readFileSync(file, 'utf8')) as Snapshot;
      return snap.stream === stream && snap.version === this.version ? snap : null;
    } catch {
      return null;
    }
  }

  /** False after a snapshot that could not be written, until one is. */
  get ok(): boolean {
    return this.#ok;
  }

  /** From here on no snapshot holds up this thread. */
  runLater(line: Line): void {
    this.#line = line;
  }

  /** Writes a snapshot when due; returns true when written, or on its way. Never throws: after a failure it waits SNAPSHOT_EVERY_MS and tries again. */
  maybeWrite(state: OpenArenaState, force = false): boolean {
    const stream = state.meta.stream;
    if (!stream || this.#writing) return false;
    const elapsed = this.now() - this.#lastAt;
    // A clock set back leaves the last write in the future: due now, not once the clock catches up.
    const due = force || (this.#ok && state.meta.lastSeq - this.#lastSeq >= SNAPSHOT_EVERY_EVENTS) || elapsed < 0 || elapsed >= SNAPSHOT_EVERY_MS;
    if (!due || state.meta.lastSeq === this.#lastSeq) return false;
    const snap: Snapshot = { stream, throughSeq: state.meta.lastSeq, version: this.version, writtenAt: new Date(this.now()).toISOString(), state };
    this.#lastAt = this.now();
    const wrote = (ok: boolean): boolean => {
      this.#ok = ok;
      if (ok) this.#lastSeq = snap.throughSeq;
      return ok;
    };
    if (this.#line) {
      this.#writing = true;
      void this.#line
        .add(() => atomicWriteLater(this.file(stream), JSON.stringify(snap)))
        .then(() => wrote(true), () => wrote(false))
        .finally(() => (this.#writing = false));
      return true;
    }
    try {
      atomicWrite(this.file(stream), JSON.stringify(snap));
    } catch {
      return wrote(false);
    }
    return wrote(true);
  }
}
