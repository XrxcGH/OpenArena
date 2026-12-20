/**
 * The Fieldside control channel to each Mode R relay (PROPOSED design,
 * UNCONFIRMED). JSON datagrams on the wired robot-control switch, each
 * signed with HMAC-SHA256 under a per-event key, with a per-sender sequence
 * number so a replayed frame is refused.
 *
 * Fieldside sends a heartbeat every 100 ms and commands; a relay answers
 * with acks, station reports, log events, and alarms.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';
import type { RobotLogEvent } from '../log.js';
import type { StationView } from '../runner.js';

export type ControlCommand =
  | { c: 'newMatch'; matchKey: string; autoOpMode?: string | null; teleopOpMode?: string | null }
  | { c: 'setOpModes'; autoOpMode?: string | null; teleopOpMode?: string | null }
  | { c: 'onField' }
  | { c: 'go' }
  | { c: 'stopAll'; byRole: string }
  | { c: 'disable'; byRole: string };

export type ControlBody =
  | { k: 'hb'; matchKey: string | null }
  | { k: 'cmd'; id: number; cmd: ControlCommand }
  | { k: 'ack'; id: number }
  | { k: 'report'; view: StationView }
  | { k: 'log'; event: RobotLogEvent }
  | { k: 'alarm'; says: string };

export interface ControlFrame {
  v: 1;
  from: string;
  seq: number;
  body: ControlBody;
  mac: string;
}

const enc = new TextEncoder();
const dec = new TextDecoder('utf-8', { fatal: true });

function macOf(key: Uint8Array, from: string, seq: number, body: ControlBody): string {
  return createHmac('sha256', key).update(JSON.stringify([1, from, seq, body])).digest('hex');
}

/** Signs and encodes frames from one sender, and verifies frames from others. */
export class ControlCodec {
  private seq = 0;
  private readonly lastSeen = new Map<string, number>();
  readonly counters = { refusedMac: 0, refusedReplay: 0, unreadable: 0 };

  constructor(
    private readonly key: Uint8Array,
    readonly self: string,
    /** Start above any sequence number used before a restart (production passes the wall clock in microseconds). */
    startSeq = 0,
  ) {
    if (key.length < 16) throw new Error('The control channel key must be at least 16 bytes.');
    this.seq = startSeq;
  }

  encode(body: ControlBody): Uint8Array {
    this.seq += 1;
    const frame: ControlFrame = { v: 1, from: this.self, seq: this.seq, body, mac: macOf(this.key, this.self, this.seq, body) };
    return enc.encode(JSON.stringify(frame));
  }

  /** Returns the body when the frame is authentic and new, else null. Never throws. */
  decode(buf: Uint8Array): { from: string; body: ControlBody } | null {
    let frame: ControlFrame;
    try {
      frame = JSON.parse(dec.decode(buf)) as ControlFrame;
    } catch {
      this.counters.unreadable += 1;
      return null;
    }
    if (!frame || frame.v !== 1 || typeof frame.from !== 'string' || typeof frame.seq !== 'number' || typeof frame.mac !== 'string' || !frame.body) {
      this.counters.unreadable += 1;
      return null;
    }
    const want = Buffer.from(macOf(this.key, frame.from, frame.seq, frame.body), 'hex');
    const got = Buffer.from(frame.mac, 'hex');
    if (want.length !== got.length || !timingSafeEqual(want, got)) {
      this.counters.refusedMac += 1;
      return null;
    }
    const last = this.lastSeen.get(frame.from) ?? 0;
    if (frame.seq <= last) {
      this.counters.refusedReplay += 1;
      return null;
    }
    this.lastSeen.set(frame.from, frame.seq);
    return { from: frame.from, body: frame.body };
  }
}
