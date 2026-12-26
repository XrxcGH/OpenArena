/**
 * The Stop All, match end, emergency banner, and emergency call changes the event log could not take, kept
 * in a file beside the machine settings (often another disk). A restart, a
 * crash, or a watchdog kill then loses none of them: the next start puts them
 * in the log before it reads the state, so a stopped or ended match stays so and
 * the banner stays up. One file per event folder.
 *
 * A second file names what the disk refused and then did not let the log cut off again. Whoever asked was told that it
 * was not saved, so the next start takes it out before anything reads the log.
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync, rmSync, truncateSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { validateEnvelope, type AnyEnvelope } from '@openarena/event-log';
import { atomicWrite, atomicWriteLater, removeLater, type EventFolder, type Line } from './folder.js';
import type { UncutEntries } from './log.js';

/** The only events that act before the log has them. */
export const SAFETY_TYPES: readonly string[] = ['desk.robot.stopAll', 'match.aborted', 'match.ended', 'emergency.raised', 'emergency.cleared', 'desk.emergency.called', 'desk.emergency.answered'];

/** Names the newest event and its place: a refused save beside it may have moved it up. */
const mark = (events: readonly AnyEnvelope[]): string | null => (events.length === 0 ? null : `${events.at(-1)!.seq}:${events.at(-1)!.id}`);

/** The id of an entry's line, or '' for half a line. */
function idOf(line: string): string {
  try {
    return String((JSON.parse(line) as { id?: unknown } | null)?.id ?? '');
  } catch {
    return '';
  }
}

export class UnsavedFile {
  readonly file: string;
  readonly #refusedFile: string;
  #onDisk: boolean;
  /** The last event in the file (see `mark`), or null when the file does not hold them all. */
  #through: string | null = null;
  /** What keepLater was last asked to keep, and whether it is at work. */
  #want: readonly AnyEnvelope[] = [];
  #working: Promise<void> | null = null;

  constructor(machineDir: string, eventDir: string) {
    const id = createHash('sha256').update(resolve(eventDir)).digest('hex').slice(0, 16);
    this.file = join(machineDir, `unsaved-${id}.json`);
    this.#refusedFile = join(machineDir, `refused-${id}.json`);
    this.#onDisk = existsSync(this.file);
  }

  /** Notes the refused entries that are still in the log. Never rejects: the log tries again to cut them off meanwhile. */
  keepRefused(uncut: UncutEntries, line: Line): Promise<void> {
    return line.add(() => atomicWriteLater(this.#refusedFile, `${JSON.stringify(uncut)}\n`)).catch((err: Error) => console.error(`OpenArena could not note what the event log still has to take out: ${err.message}`));
  }

  /**
   * At a start: cuts off the refused entries an earlier run could not. A stop saved with them is in the other file, and
   * goes back in the log from there. Any other entry after them means that an older version went on, and then nothing is
   * cut. Throws when the disk still refuses.
   */
  cutRefused(folder: EventFolder): void {
    if (!existsSync(this.#refusedFile)) return;
    let uncut: UncutEntries | null = null;
    try {
      uncut = JSON.parse(readFileSync(this.#refusedFile, 'utf8')) as UncutEntries;
    } catch {
      console.error('OpenArena could not read what the last run could not take out of the event log.');
    }
    if (uncut && Array.isArray(uncut.ids) && Number.isInteger(uncut.bytes) && uncut.bytes >= 0 && basename(String(uncut.file)) === uncut.file) {
      const file = folder.path('logs', uncut.file);
      const after = existsSync(file) ? readFileSync(file).subarray(uncut.bytes).toString('utf8') : '';
      const refused = new Set(uncut.ids);
      const held = new Set(this.read().map((ev) => ev.id));
      const there = after.split('\n').map(idOf).filter((id) => id !== '');
      if (there.some((id) => refused.has(id))) {
        if (there.every((id) => refused.has(id) || held.has(id))) truncateSync(file, uncut.bytes);
        else console.error('The event log still has entries that OpenArena said were not saved, because others follow them.');
      }
    }
    rmSync(this.#refusedFile, { force: true });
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
