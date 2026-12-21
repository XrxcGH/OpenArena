/**
 * The bench wrapper around a transport. EXPERIMENTAL and UNVERIFIED.
 *
 * - Records every datagram OpenArena sends: time, kind, command name, and
 *   whether it went, was held back, or was not sent on purpose. This is a
 *   record of OpenArena's own sends, not a capture of the air.
 * - Counts the hub's discovery answers by peer type (bench B1 and B7).
 * - `dropNext` leaves out the next n matching sends (bench B5 b and c). This
 *   is OpenArena not sending its own packets, never a network action.
 * - `hold` holds every send and every received packet back until a time
 *   (bench B6b: a stalled OpenArena). `release` ends it at once; every stop
 *   path calls it first, so a STOP is never held.
 * - Sends only to the Control Hub address; anything else is refused and recorded.
 */

import { CONTROL_HUB_ADDRESS, ROBOCOL_UDP_PORT } from '@openarena/domain';
import type { Clock, Endpoint, Transport } from '../io.js';
import { PeerType, decode, type RobocolMsg } from '../wire.js';

export interface SendRecord {
  at: number;
  kind: string;
  name: string | null;
  extra: string | null;
  fate: 'sent' | 'dropped' | 'held' | 'refused';
}

export interface InboundCounts {
  discoveryReplies: number;
  answeredOtherDs: number;
  answeredFreeSeat: number;
}

const MAX_RECORDS = 100_000;

export class BenchTransport implements Transport {
  readonly local: Endpoint;
  readonly records: SendRecord[] = [];
  readonly inbound: InboundCounts = { discoveryReplies: 0, answeredOtherDs: 0, answeredFreeSeat: 0 };
  private handler: (buf: Uint8Array, from: Endpoint) => void = () => undefined;
  private readonly observers: Array<(msg: RobocolMsg, at: number) => void> = [];
  private readonly drops: Array<{ pred: (msg: RobocolMsg | null) => boolean; left: number }> = [];
  private holdUntil = Number.NEGATIVE_INFINITY;
  private closed = false;

  constructor(
    private readonly inner: Transport,
    private readonly clock: Clock,
  ) {
    this.local = inner.local;
    inner.onMessage((buf, from) => this.receive(buf, from));
  }

  /** True while sends and received packets are held back. */
  get held(): boolean {
    return this.clock.now() < this.holdUntil;
  }

  hold(untilMs: number): void {
    this.holdUntil = untilMs;
  }

  release(): void {
    this.holdUntil = Number.NEGATIVE_INFINITY;
  }

  /** Leaves out the next `n` sends that match. */
  dropNext(pred: (msg: RobocolMsg | null) => boolean, n: number): void {
    if (n > 0) this.drops.push({ pred, left: n });
  }

  /** Clears every pending dropNext (a stop path calls this, so a STOP after an abort is never left out). */
  clearDrops(): void {
    this.drops.length = 0;
  }

  /** Sees every packet the hub sends, even while held. */
  observe(fn: (msg: RobocolMsg, at: number) => void): void {
    this.observers.push(fn);
  }

  send(buf: Uint8Array, to: Endpoint): void {
    const d = decode(buf);
    const msg = d.ok ? d.msg : null;
    const record: SendRecord = {
      at: this.clock.now(),
      kind: msg?.kind ?? 'unreadable',
      name: msg && msg.kind === 'command' ? msg.name : null,
      extra: msg && msg.kind === 'command' ? (msg.extra ?? null) : null,
      fate: 'sent',
    };
    if (to.address !== CONTROL_HUB_ADDRESS || to.port !== ROBOCOL_UDP_PORT) record.fate = 'refused';
    else if (this.closed) record.fate = 'refused';
    else if (this.held) record.fate = 'held';
    else {
      const rule = this.drops.find((r) => r.left > 0 && r.pred(msg));
      if (rule) {
        rule.left -= 1;
        record.fate = 'dropped';
      }
    }
    if (this.records.length < MAX_RECORDS) this.records.push(record);
    if (record.fate === 'sent') this.inner.send(buf, to);
  }

  onMessage(handler: (buf: Uint8Array, from: Endpoint) => void): void {
    this.handler = handler;
  }

  private receive(buf: Uint8Array, from: Endpoint): void {
    if (this.closed) return;
    const at = this.clock.now();
    const d = decode(buf);
    if (d.ok && from.address === CONTROL_HUB_ADDRESS) {
      const msg = d.msg;
      if (msg.kind === 'discovery') {
        this.inbound.discoveryReplies += 1;
        if (msg.peerType === PeerType.RejectedOtherDs) this.inbound.answeredOtherDs += 1;
        else if (msg.peerType === PeerType.Peer) this.inbound.answeredFreeSeat += 1;
      }
      for (const o of this.observers) {
        try {
          o(msg, at);
        } catch {
          // An observer never blocks the link.
        }
      }
    }
    // A stalled OpenArena reads nothing either.
    if (this.held) return;
    this.handler(buf, from);
  }

  /** Commands only (no discovery, heartbeats, or acks), for the run file. */
  commandRecords(): SendRecord[] {
    return this.records.filter((r) => r.kind === 'command' && r.name !== null && !r.name.startsWith('CMD_NOTIFY'));
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.inner.close();
  }
}
