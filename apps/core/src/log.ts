/**
 * The append-only event log.
 *
 * - One NDJSON file per stream under logs/. `seq` starts at 1, increases by
 *   exactly 1, and survives restarts: on open the writer resumes after the
 *   last good line and writes `log.opened`.
 * - Every append is validated first (catalog types only) and flushed to disk
 *   before it is acknowledged.
 * - A Stop All or an emergency banner change cannot wait for the disk: it is
 *   held, with its seq, and written before anything else once a write works.
 * - An append that fails part way is cut back off, so the file ends after the
 *   last good event. While it cannot be cut, the log refuses every append.
 * - A torn final line (a crash mid-write, never acknowledged) is cut off.
 *   Any other damage is never rewritten: the writer starts a new stream whose
 *   `log.opened` names the old one. Zeros are damage, and so is a file that
 *   ends before the last entry known to have been in it (log-known.ts).
 */

import { closeSync, existsSync, fstatSync, fsyncSync, openSync, readFileSync, readSync, rmSync, truncateSync } from 'node:fs';
import {
  SCHEMA_VERSION,
  createUlidFactory,
  formatAt,
  toNdjsonLine,
  ulidTime,
  validateEnvelope,
  type AnyEnvelope,
  type EnvelopeInput,
  type FieldMode,
  type LogMode,
  type ProgramRegistry,
} from '@openarena/event-log';
import { says, type LogDamage } from '@openarena/domain';
import { atomicWrite, writeAll, type EventFolder } from './folder.js';

export class LogAppendError extends Error {
  constructor(
    message: string,
    readonly problems: Array<{ path: string; message: string }>,
  ) {
    super(message);
    this.name = 'LogAppendError';
  }
}

/** The disk refused an append. The event is not in the log. */
export class LogWriteError extends Error {
  readonly code: string;
  readonly problems: Array<{ path: string; message: string }>;

  constructor(messageId: 'log.writeFailed' | 'log.notRepaired', cause: unknown) {
    super(says(messageId), { cause });
    this.name = 'LogWriteError';
    this.code = (cause as NodeJS.ErrnoException | undefined)?.code ?? 'write';
    this.problems = [{ path: '', message: this.message }];
  }
}

export interface LogOpenOptions {
  folder: EventFolder;
  /** Base stream name, such as `openarena:<eventKey>`. */
  stream: string;
  program: string;
  eventKey: string;
  writerVersion: string;
  mode: LogMode;
  fieldMode: FieldMode | null;
  programs?: ProgramRegistry;
  now?: () => Date;
  /** Events an earlier run held and could not write (unsaved.ts), oldest first. They go in before `log.opened`. */
  held?: readonly AnyEnvelope[];
  /** The last entry a stream is known to have had, by a snapshot or a backup; 0 when nothing says. */
  knownThrough?: (stream: string) => number;
}

export interface LogReadResult {
  events: AnyEnvelope[];
  /** True when the file was damaged somewhere other than a torn final line. */
  damaged: boolean;
  /** True when the final line was torn by a crash. */
  tornTail: boolean;
}

/** File name for a stream; `:` is not allowed in Windows file names. */
export function streamFileName(stream: string): string {
  return `${encodeURIComponent(stream)}.ndjson`;
}

/**
 * The id of a log file's first entry, or null. Every entry's id is its own, so two folders whose logs start with
 * the same one hold the same event's log: a backup, or a copy a restore moved aside.
 */
export function firstEntryId(file: string): string | null {
  let fd: number | null = null;
  try {
    fd = openSync(file, 'r');
    const buf = Buffer.alloc(64 * 1024);
    const text = buf.subarray(0, readSync(fd, buf, 0, buf.length, 0)).toString('utf8');
    const end = text.indexOf('\n');
    const id = end < 0 ? null : (JSON.parse(text.slice(0, end)) as { id?: unknown }).id;
    return typeof id === 'string' && id ? id : null;
  } catch {
    return null;
  } finally {
    if (fd !== null) closeSync(fd);
  }
}

/** Reads one stream's file: good events in order, stopping at the first damage. */
export function readStreamFile(file: string, stream: string): LogReadResult {
  if (!existsSync(file)) return { events: [], damaged: false, tornTail: false };
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  const endsClean = text.length === 0 || text.endsWith('\n');
  const events: AnyEnvelope[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]!.trim();
    if (!line) continue;
    const isLast = i === lines.length - 1;
    let parsed: unknown;
    try {
      parsed = JSON.parse(line);
    } catch {
      // A crash leaves the start of a line. A disk that lost what it had saved leaves zeros.
      if (isLast && !endsClean && !line.includes('\0')) return { events, damaged: false, tornTail: true };
      return { events, damaged: true, tornTail: false };
    }
    const ev = parsed as AnyEnvelope;
    const check = validateEnvelope(ev);
    if (!check.ok || ev.stream !== stream || ev.seq !== events.length + 1) return { events, damaged: true, tornTail: false };
    events.push(ev);
  }
  return { events, damaged: false, tornTail: false };
}

/** A stream, then the ones an open goes on in after damage. */
export const streamName = (base: string, n: number): string => (n === 1 ? base : `${base}:${n}`);

/**
 * Every entry of an event's files, oldest first. An older version may have gone on in an earlier file after a later one
 * was started, so the order of the files alone does not say. Ids sort by time. An entry never goes before one that is
 * above it in its own file.
 */
function inOrder(entries: AnyEnvelope[]): AnyEnvelope[] {
  const newest = new Map<string, string>();
  const keyed = entries.map((e) => {
    const key = e.id > (newest.get(e.stream) ?? '') ? e.id : newest.get(e.stream)!;
    newest.set(e.stream, key);
    return { key, e };
  });
  return keyed.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)).map((k) => k.e);
}

/** Every event an open of this stream would read, in order, damaged files up to their damage. Writes nothing. */
export function readStreams(folder: EventFolder, base: string): AnyEnvelope[] {
  let events: AnyEnvelope[] = [];
  for (let n = 1; ; n += 1) {
    const stream = streamName(base, n);
    const read = readStreamFile(folder.path('logs', streamFileName(stream)), stream);
    events = events.concat(read.events);
    if (!read.damaged && !existsSync(folder.path('logs', streamFileName(streamName(base, n + 1))))) return n === 1 ? events : inOrder(events);
  }
}

/** More than the first entries of a start need: a disk with only a few bytes left takes one byte, and then not the start. */
const CHECK_BYTES = 16 * 1024;

/**
 * Throws when the disk would refuse this stream's log: a read only file or folder, or a full disk. Adds nothing to the
 * log. `really`: also writes spaces to the log and takes them out again, because a lock another program holds on the
 * file shows only then. Only for a log no core has open.
 */
export function checkLogWrites(folder: EventFolder, base: string, really = false): void {
  folder.ensure();
  let last: string | null = null;
  for (let n = 1; ; n += 1) {
    const file = folder.path('logs', streamFileName(streamName(base, n)));
    if (!existsSync(file)) break;
    last = file;
  }
  if (last) {
    const fd = openSync(last, 'a');
    try {
      if (really) {
        const size = fstatSync(fd).size;
        try {
          writeAll(fd, Buffer.alloc(CHECK_BYTES, ' '));
          fsyncSync(fd);
        } finally {
          // A kill here, or a disk that is almost full, leaves some of them. Every reader skips them, also after a last line that a crash cut off.
          truncateSync(last, size);
        }
      }
    } finally {
      closeSync(fd);
    }
  }
  const probe = folder.path('logs', 'write-check');
  atomicWrite(probe, 'OpenArena checks here that it can write to this folder.\n'.padEnd(CHECK_BYTES));
  rmSync(probe, { force: true });
}

export class EventLog {
  readonly stream: string;
  readonly file: string;
  /** Events of earlier streams carried into state (after a damaged log). */
  readonly previous: AnyEnvelope[];
  /** Every event of the current stream, in order. */
  readonly events: AnyEnvelope[];
  /** Set when the writer had to start a new stream; names the old one. */
  readonly previousStream: string | null;
  readonly tornTailCut: boolean;
  /** The files earlier streams could not be read to the end of. */
  readonly damaged: LogDamage[];
  /** Held events of an earlier run that no longer follow the last entry here, so they could not go in as they were. */
  readonly displaced: AnyEnvelope[] = [];
  #fd: number;
  #opts: LogOpenOptions;
  #ulid = createUlidFactory();
  /** The time in the next id is never before this, so a new entry sorts after every one here, also when the clock was set back. */
  #idMs: number;
  #closed = false;
  /** Where the file must be cut after an append that failed and could not be taken back out; null when it ends clean. */
  #cutTo: number | null = null;
  /** Events already in force that the file does not have yet, oldest first. */
  #held: AnyEnvelope[] = [];

  private constructor(opts: LogOpenOptions, stream: string, previous: AnyEnvelope[], events: AnyEnvelope[], previousStream: string | null, torn: boolean, damaged: LogDamage[]) {
    this.#opts = opts;
    this.stream = stream;
    this.file = opts.folder.path('logs', streamFileName(stream));
    this.previous = previous;
    this.events = events;
    this.previousStream = previousStream;
    this.tornTailCut = torn;
    this.damaged = damaged;
    this.#idMs = [...previous, ...events].reduce((ms, e) => Math.max(ms, ulidTime(e.id) + 1), 0);
    this.#fd = openSync(this.file, 'a');
  }

  static open(opts: LogOpenOptions): EventLog {
    opts.folder.ensure();
    let stream = opts.stream;
    let previous: AnyEnvelope[] = [];
    let previousStream: string | null = null;
    let torn = false;
    const damaged: LogDamage[] = [];
    for (let n = 2; ; n += 1) {
      const file = opts.folder.path('logs', streamFileName(stream));
      const next = streamName(opts.stream, n);
      const nextFile = opts.folder.path('logs', streamFileName(next));
      const read = readStreamFile(file, stream);
      const lacks = (opts.knownThrough?.(stream) ?? 0) > read.events.length;
      // An earlier start may have gone on in the next file already, when more was known than now.
      const ends = !read.damaged && !lacks && !existsSync(nextFile);
      if (ends && read.tornTail) {
        // Cut the unacknowledged partial line so the file ends after the last good event.
        truncateSync(file, readFileSync(file).lastIndexOf(0x0a) + 1);
        torn = true;
      }
      if (ends) {
        const log = new EventLog(opts, stream, previous, read.events, previousStream, torn, damaged);
        try {
          log.#endLastLine();
          log.#putBack(opts.held ?? []);
          log.append({
            program: opts.program,
            eventKey: opts.eventKey,
            source: 'openarena',
            confidence: 'authoritative',
            visibility: 'private',
            type: 'log.opened',
            data: {
              writer: 'openarena',
              writerVersion: opts.writerVersion,
              mode: opts.mode,
              ...(previousStream ? { previousStream } : {}),
              clockOffsetMs: null,
              fieldMode: opts.fieldMode,
            },
          });
        } catch (err) {
          log.close();
          throw err;
        }
        return log;
      }
      previous = [...previous, ...read.events];
      previousStream = stream;
      const last = read.events.at(-1);
      const nextId = firstEntryId(nextFile);
      // An older version went on in this file after the next one was started. It lacks nothing.
      const wentOn = !read.damaged && !lacks && last && nextId && last.id > nextId;
      if (!wentOn) damaged.push({ file: streamFileName(stream), lastGoodSeq: last?.seq ?? 0, lastGoodAt: last?.at ?? null });
      // One that is gone gets an empty file in its place, so every later start still finds the ones after it.
      if (!existsSync(file)) closeSync(openSync(file, 'a'));
      // The next stream may already exist from an earlier start; it is read the same way.
      stream = next;
    }
  }

  /** Every entry of every file, oldest first. */
  all(): AnyEnvelope[] {
    return this.previous.length === 0 ? [...this.events] : inOrder([...this.previous, ...this.events]);
  }

  get lastSeq(): number {
    return this.events.length;
  }

  /** Validates, writes, and flushes one event, then returns it. Throws LogAppendError with plain problems, or LogWriteError when the disk refuses. */
  append(input: EnvelopeInput): AnyEnvelope {
    if (this.#closed) throw new LogAppendError('The event log is closed.', []);
    this.writeHeld();
    const event = this.#make(input);
    this.#write(toNdjsonLine(event));
    this.events.push(event);
    return event;
  }

  /** Validates one event and gives it the next seq without writing it. Every append writes it first; so does writeHeld. */
  hold(input: EnvelopeInput): AnyEnvelope {
    if (this.#closed) throw new LogAppendError('The event log is closed.', []);
    const event = this.#make(input);
    this.#held.push(event);
    return event;
  }

  /** Writes the held events, in order. Throws LogWriteError at the first the disk refuses, and keeps that one and the rest. */
  writeHeld(): void {
    while (!this.#closed && this.#held.length > 0) {
      const event = this.#held[0]!;
      this.#write(toNdjsonLine(event));
      this.events.push(event);
      this.#held.shift();
    }
  }

  /** Events in force that are not in the file, oldest first. */
  get held(): readonly AnyEnvelope[] {
    return this.#held;
  }

  /** Writes what an earlier run held, unchanged, where it still follows the last entry. An entry the log has is left out. */
  #putBack(held: readonly AnyEnvelope[]): void {
    const have = new Set([...this.previous, ...this.events].map((e) => e.id));
    for (const event of held) {
      if (have.has(event.id)) continue;
      if (event.stream !== this.stream || event.seq !== this.events.length + 1) {
        this.displaced.push(event);
        continue;
      }
      this.#write(toNdjsonLine(event));
      this.events.push(event);
    }
  }

  #make(input: EnvelopeInput): AnyEnvelope {
    const now = this.#opts.now?.() ?? new Date();
    this.#idMs = Math.max(this.#idMs, now.getTime());
    // Envelope keys first, in the order the schema lists them; the log owns stream, seq, and id.
    const event = {
      schemaVersion: SCHEMA_VERSION,
      stream: this.stream,
      seq: this.events.length + this.#held.length + 1,
      id: this.#ulid(this.#idMs),
      at: input.at ?? formatAt(now),
    } as AnyEnvelope;
    for (const [key, value] of Object.entries(input)) {
      if (key !== 'at' && value !== undefined) (event as unknown as Record<string, unknown>)[key] = value;
    }
    const check = validateEnvelope(event, { requireKnownType: true, programs: this.#opts.programs });
    if (!check.ok) throw new LogAppendError(`OpenArena refused to log a ${String(input.type)} event.`, check.problems);
    return event;
  }

  /** Writes and flushes `text`, or leaves the file as it was. */
  #write(text: string): void {
    this.#cutBack();
    let size: number;
    try {
      size = fstatSync(this.#fd).size;
    } catch (err) {
      throw new LogWriteError('log.writeFailed', err);
    }
    try {
      writeAll(this.#fd, Buffer.from(text, 'utf8'));
      fsyncSync(this.#fd);
    } catch (err) {
      this.#cutTo = size;
      this.#cutBack();
      throw new LogWriteError('log.writeFailed', err);
    }
  }

  /** Takes a failed append back out of the file. Throws while it cannot, so nothing is ever written after a partial line. */
  #cutBack(): void {
    if (this.#cutTo === null) return;
    try {
      truncateSync(this.file, this.#cutTo);
      fsyncSync(this.#fd);
    } catch (err) {
      throw new LogWriteError('log.notRepaired', err);
    }
    this.#cutTo = null;
  }

  /** A crash can lose only the last line's end. That event is whole, so it stays, and the next one gets its own line. */
  #endLastLine(): void {
    const bytes = readFileSync(this.file);
    if (bytes.length > 0 && bytes[bytes.length - 1] !== 0x0a) this.#write('\n');
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    try {
      this.#cutBack();
    } catch {
      // The next open cuts a partial last line.
    }
    closeSync(this.#fd);
  }
}
