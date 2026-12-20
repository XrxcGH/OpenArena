/**
 * The append-only event log.
 *
 * - One NDJSON file per stream under logs/. `seq` starts at 1, increases by
 *   exactly 1, and survives restarts: on open the writer resumes after the
 *   last good line.
 * - Every append is validated first (catalog types only) and flushed to disk
 *   before it is acknowledged.
 * - A torn final line (a crash mid-write, never acknowledged) is cut off.
 *   Any other damage is never rewritten: the writer starts a new stream whose
 *   `log.opened` names the old one.
 * - Every open writes `log.opened`.
 */

import { closeSync, existsSync, fsyncSync, openSync, readFileSync, truncateSync, writeSync } from 'node:fs';
import {
  SCHEMA_VERSION,
  createUlidFactory,
  formatAt,
  toNdjsonLine,
  validateEnvelope,
  type AnyEnvelope,
  type EnvelopeInput,
  type FieldMode,
  type LogMode,
  type ProgramRegistry,
} from '@fieldside/event-log';
import type { EventFolder } from './folder.js';

export class LogAppendError extends Error {
  constructor(
    message: string,
    readonly problems: Array<{ path: string; message: string }>,
  ) {
    super(message);
    this.name = 'LogAppendError';
  }
}

export interface LogOpenOptions {
  folder: EventFolder;
  /** Base stream name, such as `fieldside:<eventKey>`. */
  stream: string;
  program: string;
  eventKey: string;
  writerVersion: string;
  mode: LogMode;
  fieldMode: FieldMode | null;
  programs?: ProgramRegistry;
  now?: () => Date;
  /** Offset to the reference clock in ms, when measured. */
  clockOffsetMs?: number | null;
}

export interface LogReadResult {
  events: AnyEnvelope[];
  /** True when the file was damaged somewhere other than a torn final line. */
  damaged: boolean;
  /** True when a torn final line was cut off. */
  tornTail: boolean;
}

/** File name for a stream; `:` is not allowed in Windows file names. */
export function streamFileName(stream: string): string {
  return `${encodeURIComponent(stream)}.ndjson`;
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
      if (isLast && !endsClean) return { events, damaged: false, tornTail: true };
      return { events, damaged: true, tornTail: false };
    }
    const ev = parsed as AnyEnvelope;
    const check = validateEnvelope(ev);
    if (!check.ok || ev.stream !== stream || ev.seq !== events.length + 1) return { events, damaged: true, tornTail: false };
    events.push(ev);
  }
  return { events, damaged: false, tornTail: false };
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
  #fd: number;
  #opts: LogOpenOptions;
  #ulid = createUlidFactory();
  #closed = false;

  private constructor(opts: LogOpenOptions, stream: string, previous: AnyEnvelope[], events: AnyEnvelope[], previousStream: string | null, torn: boolean) {
    this.#opts = opts;
    this.stream = stream;
    this.file = opts.folder.path('logs', streamFileName(stream));
    this.previous = previous;
    this.events = events;
    this.previousStream = previousStream;
    this.tornTailCut = torn;
    this.#fd = openSync(this.file, 'a');
  }

  /** Opens (or resumes) the log and writes `log.opened`. */
  static open(opts: LogOpenOptions): EventLog {
    opts.folder.ensure();
    let stream = opts.stream;
    let previous: AnyEnvelope[] = [];
    let previousStream: string | null = null;
    let torn = false;
    for (let n = 2; ; n += 1) {
      const file = opts.folder.path('logs', streamFileName(stream));
      const read = readStreamFile(file, stream);
      if (read.tornTail) {
        // Cut the unacknowledged partial line so the file ends after the last good event.
        const good = read.events.map((e) => toNdjsonLine(e)).join('');
        truncateSync(file, Buffer.byteLength(good, 'utf8'));
        torn = true;
      }
      if (!read.damaged) {
        const log = new EventLog(opts, stream, previous, read.events, previousStream, torn);
        log.append({
          program: opts.program,
          eventKey: opts.eventKey,
          source: 'fieldside',
          confidence: 'authoritative',
          visibility: 'private',
          type: 'log.opened',
          data: {
            writer: 'fieldside',
            writerVersion: opts.writerVersion,
            mode: opts.mode,
            ...(previousStream ? { previousStream } : {}),
            clockOffsetMs: opts.clockOffsetMs ?? null,
            fieldMode: opts.fieldMode,
          },
        });
        return log;
      }
      previous = [...previous, ...read.events];
      previousStream = stream;
      // The next stream may already exist from an earlier start; it is read the same way.
      stream = `${opts.stream}:${n}`;
    }
  }

  get lastSeq(): number {
    return this.events.length;
  }

  /** Validates, writes, and flushes one event, then returns it. Throws LogAppendError with plain problems. */
  append(input: EnvelopeInput): AnyEnvelope {
    if (this.#closed) throw new LogAppendError('The event log is closed.', []);
    const now = this.#opts.now?.() ?? new Date();
    // Envelope keys first, in the order the schema lists them; the log owns stream, seq, and id.
    const event = {
      schemaVersion: SCHEMA_VERSION,
      stream: this.stream,
      seq: this.events.length + 1,
      id: this.#ulid(now.getTime()),
      at: input.at ?? formatAt(now),
    } as AnyEnvelope;
    for (const [key, value] of Object.entries(input)) {
      if (key !== 'at' && value !== undefined) (event as unknown as Record<string, unknown>)[key] = value;
    }
    const check = validateEnvelope(event, { requireKnownType: true, programs: this.#opts.programs });
    if (!check.ok) throw new LogAppendError(`Fieldside refused to log a ${String(input.type)} event.`, check.problems);
    writeSync(this.#fd, toNdjsonLine(event));
    fsyncSync(this.#fd);
    this.events.push(event);
    return event;
  }

  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    closeSync(this.#fd);
  }
}
