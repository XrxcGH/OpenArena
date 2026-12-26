/**
 * The append-only event log.
 *
 * - One NDJSON file per stream under logs/. `seq` starts at 1, increases by
 *   exactly 1, and survives restarts: on open the writer resumes after the
 *   last good line and writes `log.opened`.
 * - Every append is validated first (catalog types only) and flushed to disk
 *   before it is acknowledged.
 * - A running core never waits for that on its own thread: queue() gives an
 *   event its place, the disk takes everything that waits in one save, and
 *   settled() says when it did. Whoever asked for the event is answered after.
 * - A Stop All or an emergency banner change cannot wait for the disk: it is
 *   held, with its seq, and written in its place. One the disk refuses stays,
 *   and is written before anything else once a write works. What else waited
 *   with it is taken back, so the log never has a gap.
 * - An append that fails part way is cut back off, so the file ends after the
 *   last good event. While it cannot be cut, the log refuses every append.
 * - A torn final line (a crash mid-write, never acknowledged) is cut off.
 *   Any other damage is never rewritten: the writer starts a new stream whose
 *   `log.opened` names the old one. Zeros are damage, and so is a file that
 *   ends before the last entry known to have been in it (log-known.ts).
 */

import { closeSync, existsSync, fstatSync, fsyncSync, openSync, readFileSync, readSync, truncateSync } from 'node:fs';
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
import { atomicWriteLater, checkOpensLater, existsLater, fsyncLater, removeLater, sizeLater, truncateLater, writeAll, writeAllLater, type EventFolder } from './folder.js';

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

/** An event that has its place in the log and is not in the file yet. */
interface Waiting {
  event: AnyEnvelope;
  /** In force already, so it stays until the disk takes it. */
  safety: boolean;
  since: number;
  /** On the disk, or refused by it: it waits no more. */
  over?: true;
}

/** The last of `list` that is a safety event, or that is not one. */
function lastWaiting(list: readonly Waiting[], safety: boolean): Waiting | undefined {
  for (let i = list.length - 1; i >= 0; i -= 1) if (list[i]!.safety === safety) return list[i];
  return undefined;
}

/** Refused entries that may still be in a log file, from `bytes` on: the disk neither saved them nor let them be cut off. */
export interface UncutEntries {
  file: string;
  bytes: number;
  ids: string[];
}

/** What a running core does when the disk took, or refused, what waited. */
export interface LogHooks {
  /** These are on the disk now, in this order. `safety`: it was held, so it was in force before. The next save, and whoever asked for these, wait until this is done. */
  saved(entries: ReadonlyArray<{ event: AnyEnvelope; safety: boolean }>): Promise<void> | void;
  /** Of the safety events a refused save left, the ones that still apply without the events that were lost. */
  stillApply(held: readonly AnyEnvelope[]): readonly AnyEnvelope[];
  /** `lost` never happened. What is still held goes on from the last saved event; `moved`: some of it has a new seq. */
  refused(err: LogWriteError, lost: readonly AnyEnvelope[], moved: boolean): void;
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
const CHECK_TEXT = 'OpenArena checks here that it can write to this folder.\n'.padEnd(CHECK_BYTES);

/**
 * Rejects when the disk would refuse this stream's log: a read only file or folder, or a full disk. Adds nothing to the
 * log. `really`: also writes spaces to the log and takes them out again, because a lock another program holds on the
 * file shows only then. Only for a log no core has open. The running core goes on meanwhile, however long the disk takes.
 */
export async function checkLogWritesLater(folder: EventFolder, base: string, really = false): Promise<void> {
  await folder.ensureLater();
  let last: string | null = null;
  for (let n = 1; ; n += 1) {
    const file = folder.path('logs', streamFileName(streamName(base, n)));
    if (!(await existsLater(file))) break;
    last = file;
  }
  if (last) await checkOpensLater(last, really ? Buffer.alloc(CHECK_BYTES, ' ') : null);
  const probe = folder.path('logs', 'write-check');
  await atomicWriteLater(probe, CHECK_TEXT);
  await removeLater(probe);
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
  #fd: number | null;
  #opts: LogOpenOptions;
  #ulid = createUlidFactory();
  /** The time in the next id is never before this, so a new entry sorts after every one here, also when the clock was set back. */
  #idMs: number;
  #closed = false;
  /** Where the file must be cut after an append that failed and could not be taken back out; null when it ends clean. */
  #cutTo: number | null = null;
  /** What such an append left in the file. */
  #uncut: UncutEntries | null = null;
  /** Events the file does not have yet, oldest first. Until hooks are set, only safety events. */
  #queue: Waiting[] = [];
  #hooks: LogHooks | null = null;
  #saving = false;
  /** Resolves once the save that runs now, if any, is over. */
  #save = Promise.resolve();
  /** What it just wrote, while the core is still told of it. */
  #telling: readonly Waiting[] = [];
  /** Only a stop or a banner change is still taken: the last line is in the log. */
  #sealed = false;
  #soon = false;
  /** Who waits for the queue up to and with `last`. */
  #waiters: Array<{ last: Waiting; done: (saved: LogWriteError | null) => void }> = [];
  /** The size of the file up to the last saved event. */
  #bytes = 0;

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
    return this.#wait(input, true);
  }

  /** Writes the held events, in order. Throws LogWriteError at the first the disk refuses, and keeps that one and the rest. */
  writeHeld(): void {
    while (!this.#closed && this.#queue.length > 0) {
      const { event } = this.#queue[0]!;
      this.#write(toNdjsonLine(event));
      this.events.push(event);
      this.#queue.shift();
    }
  }

  /** Events in force that are not in the file, oldest first. */
  get held(): readonly AnyEnvelope[] {
    return this.#queue.filter((w) => w.safety).map((w) => w.event);
  }

  /** Everything asked for that is not on the disk yet, oldest first. */
  get waiting(): readonly AnyEnvelope[] {
    return this.#queue.map((w) => w.event);
  }

  /** What was refused and is still in the file, or null. saveSoon tries again to take it out. */
  get uncut(): UncutEntries | null {
    return this.#uncut;
  }

  /** From here on no save holds up this thread: use queue, hold and settled, and not append. */
  runLater(hooks: LogHooks): void {
    this.#hooks = hooks;
  }

  /** Validates one event and gives it the next seq. It is on the disk once settled() resolves. */
  queue(input: EnvelopeInput): AnyEnvelope {
    if (this.#sealed) throw new LogAppendError('The event log is closed.', []);
    return this.#wait(input, false);
  }

  /** How long the oldest event has waited for the disk, in ms; 0 when none does. */
  get waitedMs(): number {
    return this.#queue.length === 0 ? 0 : performance.now() - this.#queue[0]!.since;
  }

  /** Resolves once everything asked for so far is on the disk. Rejects with LogWriteError when the disk refused it. A held event waits for the next save that works, so this never rejects for one. */
  settled(): Promise<void> {
    const last = lastWaiting(this.#queue, false) ?? lastWaiting(this.#telling, false);
    if (!last) return Promise.resolve();
    return new Promise((resolve, reject) => this.#waiters.push({ last, done: (err) => (err ? reject(err) : resolve()) }));
  }

  /** Resolves true once everything held now is on the disk, and false as soon as the disk refuses it. */
  heldSettled(): Promise<boolean> {
    const last = lastWaiting(this.#queue, true);
    if (!last) return Promise.resolve(true);
    return new Promise((resolve) => this.#waiters.push({ last, done: (err) => resolve(err === null) }));
  }

  /** Tries again to save what is held. */
  saveSoon(): void {
    if (this.#soon || this.#saving || !this.#hooks) return;
    this.#soon = true;
    // After the code that is running now, so all it logs goes in one save.
    queueMicrotask(() => {
      this.#soon = false;
      if (!this.#saving) this.#save = this.#saveAll();
    });
  }

  /** Takes nothing more but stops and banner changes. */
  seal(): void {
    this.#sealed = true;
  }

  /** The file, its size and its last seq, as far as everything in it is saved. A copy of just that much is a whole log. */
  get saved(): { name: string; bytes: number; seq: number } {
    return { name: streamFileName(this.stream), bytes: this.#bytes, seq: this.events.length };
  }

  #wait(input: EnvelopeInput, safety: boolean): AnyEnvelope {
    if (this.#closed) throw new LogAppendError('The event log is closed.', []);
    const event = this.#make(input);
    this.#queue.push({ event, safety, since: performance.now() });
    this.saveSoon();
    return event;
  }

  /** Saves everything that waits, all that came meanwhile in one next save, until nothing waits or the disk refuses. */
  async #saveAll(): Promise<void> {
    this.#saving = true;
    // Asked for only to take a refused entry back out of the file.
    if (this.#queue.length === 0 && !this.#closed) await this.#cutBackLater().catch(() => undefined);
    while (this.#queue.length > 0 && !this.#closed) {
      const batch = [...this.#queue];
      try {
        await this.#writeLater(batch.map((w) => toNdjsonLine(w.event)).join(''));
      } catch (err) {
        // What is held was refused beside other events, or came after them. It gets one try without them.
        if (this.#refuse(err as LogWriteError)) continue;
        break;
      }
      this.#queue.splice(0, batch.length);
      for (const w of batch) {
        w.over = true;
        this.events.push(w.event);
      }
      this.#telling = batch;
      await this.#tell((h) => h.saved(batch));
      this.#telling = [];
      this.#answer(null);
    }
    this.#saving = false;
    // Asked for while the refusal was told.
    if (lastWaiting(this.#queue, false)) this.saveSoon();
  }

  /** A fault in what the core does with a save never stops the saves after it. */
  async #tell(tell: (hooks: LogHooks) => Promise<void> | void): Promise<void> {
    try {
      if (this.#hooks) await tell(this.#hooks);
    } catch (err) {
      console.error(`OpenArena hit an error after a save: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Takes back everything that is not in force. True when that leaves something to save without it. */
  #refuse(err: LogWriteError): boolean {
    const waiting = this.#queue;
    const lost = waiting.filter((w) => !w.safety);
    const held = waiting.filter((w) => w.safety);
    const still = lost.length === 0 ? null : new Set(this.#hooks?.stillApply(held.map((w) => w.event)));
    let moved = false;
    this.#queue = held.filter((w) => !still || still.has(w.event));
    // While it cannot be cut nothing more is written, so the first refusal has them all.
    if (this.#cutTo !== null && lost.length > 0) this.#uncut ??= { file: streamFileName(this.stream), bytes: this.#cutTo, ids: waiting.filter((w) => !this.#queue.includes(w)).map((w) => w.event.id) };
    this.#queue.forEach((w, i) => {
      const seq = this.events.length + 1 + i;
      if (w.event.seq === seq) return;
      moved = true;
      w.event = { ...w.event, seq } as AnyEnvelope;
    });
    void this.#tell((h) => h.refused(err, lost.map((w) => w.event), moved || this.#queue.length < held.length));
    const again = lost.length > 0 && this.#queue.length > 0;
    for (const w of lost) w.over = true;
    for (const w of held) if (!this.#queue.includes(w)) w.over = true;
    this.#answer(err, !again);
    return again;
  }

  /** Tells whoever waits for something that is over, or everyone, how it went. */
  #answer(err: LogWriteError | null, everyone = false): void {
    const waiters = this.#waiters;
    this.#waiters = everyone ? [] : waiters.filter((x) => !x.last.over);
    for (const x of waiters) if (everyone || x.last.over) x.done(err);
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
      seq: this.events.length + this.#queue.length + 1,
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

  /** The open file's number. A closed one's may be another file's by now, so every step asks. */
  #file(): number {
    if (this.#fd === null) throw new Error('The event log is closed.');
    return this.#fd;
  }

  /** Writes and flushes `text`, or leaves the file as it was. */
  #write(text: string): void {
    this.#cutBack();
    let size: number;
    try {
      size = fstatSync(this.#file()).size;
    } catch (err) {
      throw new LogWriteError('log.writeFailed', err);
    }
    try {
      const bytes = Buffer.from(text, 'utf8');
      writeAll(this.#file(), bytes);
      fsyncSync(this.#file());
      this.#bytes = size + bytes.length;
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
      fsyncSync(this.#file());
    } catch (err) {
      throw new LogWriteError('log.notRepaired', err);
    }
    this.#cutTo = null;
    this.#uncut = null;
  }

  /** #write, without holding up this thread. */
  async #writeLater(text: string): Promise<void> {
    await this.#cutBackLater();
    let size: number;
    try {
      size = await sizeLater(this.#file());
    } catch (err) {
      throw new LogWriteError('log.writeFailed', err);
    }
    try {
      const bytes = Buffer.from(text, 'utf8');
      await writeAllLater(this.#file(), bytes);
      await fsyncLater(this.#file());
      this.#bytes = size + bytes.length;
    } catch (err) {
      this.#cutTo = size;
      await this.#cutBackLater();
      throw new LogWriteError('log.writeFailed', err);
    }
  }

  async #cutBackLater(): Promise<void> {
    if (this.#cutTo === null) return;
    try {
      await truncateLater(this.file, this.#cutTo);
      await fsyncLater(this.#file());
    } catch (err) {
      throw new LogWriteError('log.notRepaired', err);
    }
    this.#cutTo = null;
    this.#uncut = null;
  }

  /** A crash can lose only the last line's end. That event is whole, so it stays, and the next one gets its own line. */
  #endLastLine(): void {
    const bytes = readFileSync(this.file);
    if (bytes.length > 0 && bytes[bytes.length - 1] !== 0x0a) this.#write('\n');
  }

  /** Closes the file once the save that runs now is over: the number of a closed file is soon another file's. At once when none runs. */
  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    if (this.#saving) await this.#save;
    try {
      this.#cutBack();
    } catch {
      // The next open cuts a partial last line.
    }
    closeSync(this.#file());
    this.#fd = null;
    this.#answer(new LogWriteError('log.writeFailed', new Error('The event log is closed.')), true);
  }
}
