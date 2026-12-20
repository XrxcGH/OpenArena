/**
 * A fake team Driver Station for Mode R tests. It follows the SDK's own
 * sender rules (discovery every 1 s, heartbeats every 100 ms, commands
 * retransmitted every 200 ms up to 11 sends until acked) and has INIT,
 * START, and STOP buttons, a gamepad, and the 30 s AUTO timer that sends STOP.
 *
 * The wire form of the Driver Station's timer STOP is not confirmed
 * (bench B15), so both forms are modeled: the same as a pressed STOP
 * (`CMD_INIT_OP_MODE $Stop$Robot$`), or `CMD_RUN_OP_MODE $Stop$Robot$`.
 */

import { CONTROL_HUB_ADDRESS, ROBOCOL_UDP_PORT } from '@fieldside/domain';
import type { Clock, Endpoint, Transport } from '../io.js';
import {
  Cmd,
  PeerType,
  RobotState,
  STOP_OPMODE,
  commandKey,
  decode,
  encodeAck,
  encodeCommand,
  encodeDiscovery,
  encodeGamepad,
  encodeHeartbeat,
} from '../wire.js';

export type TimerStopForm = 'initStop' | 'runStop';

interface Pending {
  name: string;
  extra: string;
  timestampNs: bigint;
  lastSentAt: number;
  sends: number;
}

export interface FakeDsOptions {
  transport: Transport;
  clock: Clock;
  /** The address the Driver Station believes is its Robot Controller (the relay's access point side). */
  rc?: Endpoint;
  timerStopForm?: TimerStopForm;
}

export class FakeDs {
  private readonly transport: Transport;
  private readonly clock: Clock;
  readonly rc: Endpoint;
  timerStopForm: TimerStopForm;
  paired = false;
  rejected = false;
  silent = false;
  private seq = 0;
  private ns = 5_000_000_000n;
  private lastDiscoveryAt = Number.NEGATIVE_INFINITY;
  private lastHeartbeatAt = Number.NEGATIVE_INFINITY;
  private lastGamepadAt = Number.NEGATIVE_INFINITY;
  private readonly pending = new Map<string, Pending>();
  private readonly seen = new Set<string>();
  driving = false;
  autoTimerAt: number | null = null;
  readonly notifies: Array<{ at: number; name: string; extra: string }> = [];
  robotState: number | null = null;

  constructor(opts: FakeDsOptions) {
    this.transport = opts.transport;
    this.clock = opts.clock;
    this.rc = opts.rc ?? { address: CONTROL_HUB_ADDRESS, port: ROBOCOL_UDP_PORT };
    this.timerStopForm = opts.timerStopForm ?? 'initStop';
    this.transport.onMessage((buf) => this.receive(buf));
  }

  private nextSeq(): number {
    this.seq = (this.seq + 1) & 0xffff;
    return this.seq;
  }

  private send(buf: Uint8Array): void {
    if (!this.silent) this.transport.send(buf, this.rc);
  }

  tick(): void {
    const now = this.clock.now();
    if (now - this.lastDiscoveryAt >= 1000) {
      this.lastDiscoveryAt = now;
      this.send(encodeDiscovery({ seq: this.nextSeq() }));
    }
    if (!this.paired) return;
    if (now - this.lastHeartbeatAt >= 100) {
      this.lastHeartbeatAt = now;
      this.ns += 1n;
      this.send(encodeHeartbeat({ seq: this.nextSeq(), timestampNs: this.ns, robotState: RobotState.NotStarted, t0: this.clock.wallNow(), t1: 0, t2: 0, tz: 'UTC' }));
    }
    if (this.driving && now - this.lastGamepadAt >= 50) {
      this.lastGamepadAt = now;
      this.send(encodeGamepad(this.nextSeq()));
    }
    if (this.autoTimerAt !== null && now >= this.autoTimerAt) {
      this.autoTimerAt = null;
      this.command(this.timerStopForm === 'initStop' ? Cmd.InitOpMode : Cmd.RunOpMode, STOP_OPMODE);
    }
    for (const p of this.pending.values()) {
      if (now - p.lastSentAt < 200) continue;
      if (p.sends >= 11) {
        this.pending.delete(commandKey(p.name, p.timestampNs));
        continue;
      }
      this.transmit(p);
    }
  }

  private transmit(p: Pending): void {
    p.sends += 1;
    p.lastSentAt = this.clock.now();
    this.send(encodeCommand({ seq: this.nextSeq(), timestampNs: p.timestampNs, ack: false, name: p.name, extra: p.extra }));
  }

  command(name: string, extra: string): bigint {
    this.ns += 1n;
    const p: Pending = { name, extra, timestampNs: this.ns, lastSentAt: 0, sends: 0 };
    this.pending.set(commandKey(name, p.timestampNs), p);
    this.transmit(p);
    return p.timestampNs;
  }

  pressInit(opMode: string): bigint {
    return this.command(Cmd.InitOpMode, opMode);
  }

  /** START, with the 30 s AUTO timer armed when asked. */
  pressStart(opMode: string, autoTimer = false): bigint {
    if (autoTimer) this.autoTimerAt = this.clock.now() + 30_000;
    return this.command(Cmd.RunOpMode, opMode);
  }

  pressStop(): bigint {
    this.autoTimerAt = null;
    return this.command(Cmd.InitOpMode, STOP_OPMODE);
  }

  isAcked(timestampNs: bigint, name: string = Cmd.InitOpMode): boolean {
    return !this.pending.has(commandKey(name, timestampNs));
  }

  private receive(buf: Uint8Array): void {
    const d = decode(buf);
    if (!d.ok) return;
    const msg = d.msg;
    if (msg.kind === 'discovery') {
      this.paired = msg.peerType === PeerType.Peer;
      this.rejected = msg.peerType === PeerType.RejectedOtherDs;
      return;
    }
    if (msg.kind === 'heartbeat') {
      this.robotState = msg.robotState;
      return;
    }
    if (msg.kind !== 'command') return;
    if (msg.ack) {
      this.pending.delete(commandKey(msg.name, msg.timestampNs));
      return;
    }
    this.send(encodeAck({ seq: msg.seq, timestampNs: msg.timestampNs, name: msg.name }));
    const key = commandKey(msg.name, msg.timestampNs);
    if (this.seen.has(key)) return;
    this.seen.add(key);
    this.notifies.push({ at: this.clock.now(), name: msg.name, extra: msg.extra ?? '' });
  }
}
