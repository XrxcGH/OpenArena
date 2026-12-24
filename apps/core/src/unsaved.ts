/**
 * The Stop All, match end, emergency banner, and emergency call changes the event log could not take, kept
 * in a file beside the machine settings (often another disk). A restart, a
 * crash, or a watchdog kill then loses none of them: the next start puts them
 * in the log before it reads the state, so a stopped or ended match stays so and
 * the banner stays up. One file per event folder.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { validateEnvelope, type AnyEnvelope } from '@openarena/event-log';
import { atomicWrite, atomicWriteLater, removeLater, type Line } from './folder.js';

/** The only events that act before the log has them. */
export const SAFETY_TYPES: readonly string[] = ['desk.robot.stopAll', 'match.aborted', 'match.ended', 'emergency.raised', 'emergency.cleared', 'desk.emergency.called', 'desk.emergency.answered'];

/** Names the newest event and its place: a refused save beside it may have moved it up. */
const mark = (events: readonly AnyEnvelope[]): string | null => (events.length === 0 ? null : `${events.at(-1)!.seq}:${events.at(-1)!.id}`);

export class UnsavedFile {
  readonly file: string;
  #onDisk: boolean;
  /** The last event in the file (see `mark`), or null when the file does not hold them all. */
  #through: string | null = null;
  /** What keepLater was last asked to keep, and whether it is at work. */
  #want: readonly AnyEnvelope[] = [];
  #working: Promise<void> | null = null;

  constructor(machineDir: string, eventDir: string) {
    this.file = join(machineDir, `unsaved-${createHash('sha256').update(resolve(eventDir)).digest('hex').slice(0, 16)}.json`);
    this.#onDisk = existsSync(this.file);
  }

  /** What an earlier run left, oldest first. Anything that is not a whole safety event is left out. */
  read(): AnyEnvelope[] {
    if (!this.#onDisk) return [];
    try {
      const { events } = JSON.parse(readFileSync(this.file, 'utf8')) as { events: AnyEnvelope[] };
      return events.filter((ev) => validateEnvelope(ev, { requireKnownType: true }).ok && SAFETY_TYPES.includes(ev.type));
    } catch {
      console.error('OpenArena could not read the Stop All and banner changes kept from the last run.');
      return [];
    }
  }

  /** Makes the file match what the log still lacks. Never throws; `holds` says whether it worked. */
  keep(events: readonly AnyEnvelope[]): void {
    const last = mark(events);
    if (last === null) return this.remove();
    if (last === this.#through) return;
    this.#through = null;
    try {
      atomicWrite(this.file, `${JSON.stringify({ events })}\n`);
      this.#onDisk = true;
      this.#through = last;
    } catch {
      // The desk says a restart would lose them, and the next try is with the next log write.
    }
  }

  /** `keep`, without holding up the core's thread: resolves once the file matches the newest events asked for, or could not be written. */
  keepLater(events: readonly AnyEnvelope[], line: Line): Promise<void> {
    this.#want = events;
    this.#working ??= line.add(() => this.#catchUp()).finally(() => (this.#working = null));
    return this.#working;
  }

  async #catchUp(): Promise<void> {
    for (;;) {
      const events = this.#want;
      const last = mark(events);
      if (last === null ? !this.#onDisk : last === this.#through) return;
      this.#through = null;
      try {
        if (last === null) {
          await removeLater(this.file);
          this.#onDisk = false;
        } else {
          await atomicWriteLater(this.file, `${JSON.stringify({ events })}\n`);
          this.#onDisk = true;
          this.#through = last;
        }
      } catch {
        // As in keep and remove. The next change or the save timer tries again.
        if (events === this.#want) return;
      }
    }
  }

  remove(): void {
    this.#through = null;
    if (!this.#onDisk) return;
    try {
      rmSync(this.file, { force: true });
      this.#onDisk = false;
    } catch {
      // The next start leaves out what the log already has.
    }
  }

  holds(events: readonly AnyEnvelope[]): boolean {
    return events.length === 0 || mark(events) === this.#through;
  }
}
