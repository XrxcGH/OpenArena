/**
 * The in-memory event bus. Every logged event passes through it, in order.
 * It keeps the last 5000 events so a surface that reconnects can resume with
 * `afterSeq` instead of reloading everything.
 */

import type { AnyEnvelope } from '@fieldside/event-log';

export const RING_SIZE = 5000;

export type BusListener = (event: AnyEnvelope) => void;

export type SinceResult = { ok: true; events: AnyEnvelope[] } | { ok: false; reason: 'gap' | 'otherStream' };

export class EventBus {
  #ring: AnyEnvelope[] = [];
  #listeners = new Set<BusListener>();

  constructor(readonly size = RING_SIZE) {}

  publish(event: AnyEnvelope): void {
    this.#ring.push(event);
    if (this.#ring.length > this.size) this.#ring.splice(0, this.#ring.length - this.size);
    for (const listener of this.#listeners) {
      try {
        listener(event);
      } catch {
        // A failing listener never stops the bus or other listeners.
      }
    }
  }

  subscribe(listener: BusListener): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  /** Events of `stream` after `afterSeq`, or why the ring cannot answer (the client then reloads state). */
  since(stream: string, afterSeq: number): SinceResult {
    const inStream = this.#ring.filter((e) => e.stream === stream);
    if (inStream.length === 0) return afterSeq === 0 ? { ok: true, events: [] } : { ok: false, reason: 'otherStream' };
    const first = inStream[0]!.seq;
    if (afterSeq < first - 1) return { ok: false, reason: 'gap' };
    return { ok: true, events: inStream.filter((e) => e.seq > afterSeq) };
  }

  get length(): number {
    return this.#ring.length;
  }
}
