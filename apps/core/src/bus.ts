/**
 * The in-memory event bus. Every logged event passes through it, in order.
 * It keeps the last 5000 events so a surface that reconnects can resume with
 * `afterSeq` instead of reloading everything.
 */

import type { AnyEnvelope } from '@openarena/event-log';

export const RING_SIZE = 5000;

/** `late`: an event with a higher seq went out before this one (a stop, while the disk was still taking this one). */
export type BusListener = (event: AnyEnvelope, late: boolean) => void;

export type SinceResult = { ok: true; events: AnyEnvelope[]; more?: true } | { ok: false; reason: 'gap' | 'otherStream' };

/** How much of each window the shared turns may use, in ms. The rest belongs to the match timer, the robot link, and the desk. */
const TURNS_MS = 5;
const WINDOW_MS = 20;

/**
 * Small jobs anyone on the network can ask for, such as resending missed
 * events, one after another in the order asked. Together they never use more
 * than a quarter of the core's time, however many screens (or floods) ask.
 */
export class Turns {
  #jobs: Array<() => void> = [];
  #waiting = false;
  #from = 0;
  #spent = 0;

  add(job: () => void): void {
    this.#jobs.push(job);
    this.#next();
  }

  #next(): void {
    if (this.#waiting || this.#jobs.length === 0) return;
    this.#waiting = true;
    const left = this.#from + WINDOW_MS - performance.now();
    if (this.#spent >= TURNS_MS && left > 0) setTimeout(this.#run, left);
    else setImmediate(this.#run);
  }

  #run = (): void => {
    this.#waiting = false;
    const start = performance.now();
    if (start - this.#from >= WINDOW_MS) {
      this.#from = start;
      this.#spent = 0;
    }
    const before = this.#spent;
    while (this.#jobs.length > 0 && this.#spent < TURNS_MS) {
      try {
        this.#jobs.shift()!();
      } catch {
        // One failing job never stops the others.
      }
      this.#spent = before + performance.now() - start;
    }
    this.#next();
  };
}

export class EventBus {
  /** Shared by every server on this core, so the limit holds for all networks together. */
  readonly turns = new Turns();
  #ring: AnyEnvelope[] = [];
  #listeners = new Set<BusListener>();
  #renumbered = new Set<() => void>();
  #rewrites = 0;

  constructor(readonly size = RING_SIZE) {}

  publish(event: AnyEnvelope): void {
    let at = this.#ring.length;
    while (at > 0 && this.#ring[at - 1]!.stream === event.stream && this.#ring[at - 1]!.seq > event.seq) at -= 1;
    const late = at < this.#ring.length;
    if (late) this.#rewrites += 1;
    this.#ring.splice(at, 0, event);
    if (this.#ring.length > this.size) this.#ring.splice(0, this.#ring.length - this.size);
    for (const listener of this.#listeners) {
      try {
        listener(event, late);
      } catch {
        // A failing listener never stops the bus or other listeners.
      }
    }
  }

  subscribe(listener: BusListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** The disk refused events that had a seq, so what went out after them (`held`) has a new one. Whoever counts by seq starts again. */
  renumber(stream: string, savedSeq: number, held: readonly AnyEnvelope[]): void {
    this.#rewrites += 1;
    this.#ring = [...this.#ring.filter((e) => e.stream !== stream || e.seq <= savedSeq), ...held];
    for (const listener of this.#renumbered) listener();
  }

  /**
   * How often the log changed at or before a seq that was already out: an event that came late, or stops with a new
   * seq. A screen that was away meanwhile cannot tell from its last seq what it missed.
   */
  get rewrites(): number {
    return this.#rewrites;
  }

  onRenumber(listener: () => void): void {
    this.#renumbered.add(listener);
  }

  /** Events of `stream` after `afterSeq` (the first `limit` of them, with `more` when there are others), or why the ring cannot answer (the client then reloads state). */
  since(stream: string, afterSeq: number, limit = Infinity): SinceResult {
    const events: AnyEnvelope[] = [];
    let found = false;
    for (const e of this.#ring) {
      if (e.stream !== stream) continue;
      if (!found && afterSeq < e.seq - 1) return { ok: false, reason: 'gap' };
      found = true;
      if (e.seq <= afterSeq) continue;
      if (events.length >= limit) return { ok: true, events, more: true };
      events.push(e);
    }
    if (!found && afterSeq !== 0) return { ok: false, reason: 'otherStream' };
    return { ok: true, events };
  }

  get length(): number {
    return this.#ring.length;
  }
}
