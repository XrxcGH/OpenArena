/**
 * A deterministic in-memory datagram network for the simulators. Packets
 * are delivered on `tick` once their delivery time comes, in send order.
 * Every send is recorded, so tests can spy on the wire (who sent what to
 * whom, and when).
 */

import { endpointKey, type Clock, type Endpoint, type Transport } from '../io.js';
import { decode, type RobocolMsg } from '../wire.js';

export interface WireRecord {
  at: number;
  from: Endpoint;
  to: Endpoint;
  buf: Uint8Array;
  msg: RobocolMsg | null;
  /** What the network did with it. */
  fate: 'delivered' | 'dropped' | 'pending' | 'noListener';
}

interface InFlight {
  record: WireRecord;
  deliverAt: number;
  order: number;
}

/** A filter sees each packet once, at send time. Return `null` to leave it alone. */
export type NetFilter = (p: { from: Endpoint; to: Endpoint; buf: Uint8Array; msg: RobocolMsg | null; at: number }) =>
  | null
  | { drop: true }
  | { delayMs: number }
  | { duplicate: number }
  | { replace: Uint8Array };

/** A small seeded PRNG (mulberry32), so fault patterns repeat exactly. */
export function seededRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class SimNet {
  readonly wire: WireRecord[] = [];
  private readonly handlers = new Map<string, (buf: Uint8Array, from: Endpoint) => void>();
  private readonly queue: InFlight[] = [];
  private readonly filters: NetFilter[] = [];
  private readonly cut = new Set<string>();
  private readonly paused = new Set<string>();
  private order = 0;

  constructor(
    readonly clock: Clock,
    readonly name = 'net',
    /** Base one-way latency in ms. */
    public latencyMs = 1,
  ) {}

  endpoint(address: string, port: number): Transport {
    const local = { address, port };
    const key = endpointKey(local);
    if (this.handlers.has(key)) throw new Error(`${key} is already bound on ${this.name}.`);
    this.handlers.set(key, () => undefined);
    return {
      local,
      send: (buf, to) => this.send(local, to, buf),
      onMessage: (handler) => {
        this.handlers.set(key, handler);
      },
      close: () => {
        this.handlers.delete(key);
      },
    };
  }

  addFilter(filter: NetFilter): () => void {
    this.filters.push(filter);
    return () => {
      const i = this.filters.indexOf(filter);
      if (i >= 0) this.filters.splice(i, 1);
    };
  }

  /** Drops everything to and from this address until `restore`. */
  sever(address: string): void {
    this.cut.add(address);
  }

  restore(address: string): void {
    this.cut.delete(address);
  }

  /** Holds packets to this address in the queue (a stalled process reads nothing) until `resume`. */
  pause(address: string): void {
    this.paused.add(address);
  }

  resume(address: string): void {
    this.paused.delete(address);
  }

  private send(from: Endpoint, to: Endpoint, buf: Uint8Array): void {
    const at = this.clock.now();
    const copy = new Uint8Array(buf);
    const d = decode(copy);
    const record: WireRecord = { at, from, to, buf: copy, msg: d.ok ? d.msg : null, fate: 'pending' };
    this.wire.push(record);
    if (this.cut.has(from.address) || this.cut.has(to.address)) {
      record.fate = 'dropped';
      return;
    }
    let delay = this.latencyMs;
    let copies = 1;
    let payload: Uint8Array = copy;
    for (const f of this.filters) {
      const r = f({ from, to, buf: copy, msg: record.msg, at });
      if (!r) continue;
      if ('drop' in r) {
        record.fate = 'dropped';
        return;
      }
      if ('delayMs' in r) delay += r.delayMs;
      if ('duplicate' in r) copies += r.duplicate;
      if ('replace' in r) payload = r.replace;
    }
    for (let i = 0; i < copies; i += 1) {
      const rec = i === 0 && payload === copy ? record : { ...record, buf: payload };
      this.queue.push({ record: rec, deliverAt: at + delay, order: this.order++ });
    }
  }

  /** Delivers every packet whose time has come. Handlers may send more; those wait for a later tick. */
  tick(): void {
    const now = this.clock.now();
    const due = this.queue.filter((p) => p.deliverAt <= now && !this.paused.has(p.record.to.address)).sort((a, b) => a.deliverAt - b.deliverAt || a.order - b.order);
    if (due.length === 0) return;
    for (const p of due) this.queue.splice(this.queue.indexOf(p), 1);
    for (const p of due) {
      const { record } = p;
      if (this.cut.has(record.from.address) || this.cut.has(record.to.address)) {
        record.fate = 'dropped';
        continue;
      }
      const handler = this.handlers.get(endpointKey(record.to));
      if (!handler) {
        record.fate = 'noListener';
        continue;
      }
      record.fate = 'delivered';
      handler(record.buf, record.from);
    }
  }

  /** Records sent from `address` (and optionally matching a predicate). */
  sentBy(address: string, pred: (r: WireRecord) => boolean = () => true): WireRecord[] {
    return this.wire.filter((r) => r.from.address === address && pred(r));
  }
}

// ---------------------------------------------------------------------------
// Ready-made filters
// ---------------------------------------------------------------------------

/** Drops the first `n` copies of a command with this name (and extra, when given) sent from `fromAddress`. */
export function dropFirstCommands(fromAddress: string, name: string, n: number, extra?: string): NetFilter {
  let left = n;
  return ({ from, msg }) => {
    if (left <= 0 || from.address !== fromAddress || !msg || msg.kind !== 'command' || msg.ack || msg.name !== name) return null;
    if (extra !== undefined && msg.extra !== extra) return null;
    left -= 1;
    return { drop: true };
  };
}

/** Drops packets from `fromAddress` at the given rate, from a seeded PRNG. */
export function dropRate(fromAddress: string, rate: number, seed = 1): NetFilter {
  const rnd = seededRandom(seed);
  return ({ from }) => (from.address === fromAddress && rnd() < rate ? { drop: true } : null);
}

/** Adds latency plus seeded jitter to packets from `fromAddress`. */
export function jitter(fromAddress: string, baseMs: number, jitterMs: number, seed = 2): NetFilter {
  const rnd = seededRandom(seed);
  return ({ from }) => (from.address === fromAddress ? { delayMs: baseMs + Math.floor(rnd() * jitterMs) } : null);
}

/** Sends every packet from `fromAddress` twice. */
export function duplicateFrom(fromAddress: string): NetFilter {
  return ({ from }) => (from.address === fromAddress ? { duplicate: 1 } : null);
}
