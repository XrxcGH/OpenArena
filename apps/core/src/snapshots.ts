/**
 * State snapshots: every 500 events or every 60 seconds, whichever comes
 * first. A snapshot only speeds up a start; the log stays the record. So a
 * snapshot that cannot be written never fails anything, and one from another
 * version is ignored: that version may have computed the state another way.
 */

import { existsSync, readFileSync } from 'node:fs';
import type { OpenArenaState } from '@openarena/domain';
import { atomicWrite, type EventFolder } from './folder.js';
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

  /** Writes a snapshot when due; returns true when written. Never throws: after a failure it waits SNAPSHOT_EVERY_MS and tries again. */
  maybeWrite(state: OpenArenaState, force = false): boolean {
    const stream = state.meta.stream;
    if (!stream) return false;
    const elapsed = this.now() - this.#lastAt;
    // A clock set back leaves the last write in the future: due now, not once the clock catches up.
    const due = force || (this.#ok && state.meta.lastSeq - this.#lastSeq >= SNAPSHOT_EVERY_EVENTS) || elapsed < 0 || elapsed >= SNAPSHOT_EVERY_MS;
    if (!due || state.meta.lastSeq === this.#lastSeq) return false;
    const snap: Snapshot = { stream, throughSeq: state.meta.lastSeq, version: this.version, writtenAt: new Date(this.now()).toISOString(), state };
    this.#lastAt = this.now();
    try {
      atomicWrite(this.file(stream), JSON.stringify(snap));
    } catch {
      this.#ok = false;
      return false;
    }
    this.#ok = true;
    this.#lastSeq = state.meta.lastSeq;
    return true;
  }
}
