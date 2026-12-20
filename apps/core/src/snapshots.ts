/**
 * State snapshots: every 500 events or every 60 seconds, whichever comes
 * first. A snapshot only speeds up a start; the log stays the record.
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
  writtenAt: string;
  state: OpenArenaState;
}

export class Snapshotter {
  #lastSeq = 0;
  #lastAt = 0;

  constructor(
    private readonly folder: EventFolder,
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
      return snap.stream === stream ? snap : null;
    } catch {
      return null;
    }
  }

  /** Writes a snapshot when due; returns true when written. */
  maybeWrite(state: OpenArenaState, force = false): boolean {
    const stream = state.meta.stream;
    if (!stream) return false;
    const due = force || state.meta.lastSeq - this.#lastSeq >= SNAPSHOT_EVERY_EVENTS || this.now() - this.#lastAt >= SNAPSHOT_EVERY_MS;
    if (!due || state.meta.lastSeq === this.#lastSeq) return false;
    const snap: Snapshot = { stream, throughSeq: state.meta.lastSeq, writtenAt: new Date(this.now()).toISOString(), state };
    atomicWrite(this.file(stream), JSON.stringify(snap));
    this.#lastSeq = state.meta.lastSeq;
    this.#lastAt = this.now();
    return true;
  }
}
