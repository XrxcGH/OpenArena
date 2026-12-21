/**
 * A fake FTC Robot Controller (Control Hub) for tests and the simulator.
 * It models the Robot Controller behavior OpenArena depends on, so the
 * client can be exercised without hardware. It proves only that OpenArena
 * does what the bench will check; it never stands in for bench B0 to B16.
 *
 * Modeled:
 * - One Driver Station seat: the first discovery sender wins; others get
 *   peer type 3 while it is connected; packets from non-peers are dropped.
 * - Robocol 124 only; a mismatch still gets a reply.
 * - The 2.0 s silence stop, checked every 40 ms, once per connected to
 *   disconnected change. The old peer address is kept and its commands still
 *   run; only a discovery re-arms the silence stop (the B6b hazard).
 * - Ack on receipt; an 8-entry name plus timestamp ring; duplicates are acked
 *   but not run again.
 * - INIT, RUN, and STOP: RUN of a name that is not active INITs it first; an
 *   unknown name gives no notify; INIT during a run stops the run first; INIT
 *   or RUN becomes STOP unless the robot state is RUNNING; a STOP gives INIT
 *   and RUN notifies of the stop OpMode.
 * - Notifies retransmitted every 200 ms, at most 11 sends, until acked; the
 *   INIT or RUN state is notified again on a new connection.
 * - Heartbeat echo with t1, t2, and the robot state; the clock and zone are
 *   taken from the first sane heartbeat per connection.
 * - Opt-in telemetry (off unless `telemetry` is given): a battery packet every
 *   3 s (tag = key), and while a non-stop OpMode is in INIT or running, user
 *   lines every 250 ms with NUL keys, as the SDK's TelemetryImpl sends them.
 *   A system warning fault is re-sent every 5 s while set.
 */

import { ROBOCOL_UDP_PORT, ROBOCOL_VERSION } from '@openarena/domain';
import { endpointKey, type Clock, type Endpoint, type Transport } from '../io.js';
import {
  Cmd,
  DEFAULT_SDK_VERSION,
  PeerType,
  RobotState,
  STOP_OPMODE,
  commandKey,
  decode,
  encodeAck,
  encodeCommand,
  encodeDiscovery,
  encodeHeartbeat,
  encodeTelemetry,
  isSystemOpMode,
  NO_VOLTAGE_SENSOR,
  SystemTelemetryKey,
  type SdkVersion,
} from '../wire.js';

export interface FakeOpMode {
  flavor: 'AUTONOMOUS' | 'TELEOP' | 'UTILITY' | 'SYSTEM';
  group: string;
  name: string;
  autoTransition?: string;
}

/** A fictional robot's OpModes. */
export const FIXTURE_OPMODES: readonly FakeOpMode[] = Object.freeze([
  { flavor: 'AUTONOMOUS', group: 'Match', name: 'Auto Near', autoTransition: 'Drive Main' },
  { flavor: 'AUTONOMOUS', group: 'Match', name: 'Auto Far', autoTransition: 'Drive Main' },
  { flavor: 'TELEOP', group: 'Match', name: 'Drive Main' },
  { flavor: 'TELEOP', group: 'Practice', name: 'Drive Slow' },
  { flavor: 'SYSTEM', group: '$$$$$$$', name: '$Stop$Robot$' },
  { flavor: 'SYSTEM', group: '$$$$$$$', name: '$Manual$Control$' },
]);

export interface FakeRcFaults {
  /** Never sends INIT or RUN notifies (acks still go). */
  ackButNeverNotify: boolean;
  /** Never acks commands (they still run). */
  neverAck: boolean;
  /** How long a running OpMode takes to stop; the SDK forces it at 900 ms. */
  stopLagMs: number;
  /** The OpMode never stops (stop is never confirmed). */
  hungStop: boolean;
  /** A hub system warning, re-sent every 5 s while set (telemetry key $System$Warning$). Clearing it sends $System$None$ once. */
  systemWarning: string | null;
}

export interface FakeRcTelemetry {
  /** The lowest REV hub voltage; null sends the no-voltage-sensor value; absent sends no battery. */
  batteryVolts?: number | null;
  /** Sends user telemetry lines while a non-stop OpMode is in INIT or running. */
  linesWhileActive?: boolean;
}

export interface FakeRcOptions {
  transport: Transport;
  clock: Clock;
  opModes?: readonly FakeOpMode[];
  robocolVersion?: number;
  sdk?: SdkVersion;
  robotState?: number;
  faults?: Partial<FakeRcFaults>;
  /** Opt-in telemetry; absent means none, as before. */
  telemetry?: FakeRcTelemetry;
}

export interface MotionSample {
  at: number;
  live: boolean;
  opMode: string;
  state: 'init' | 'running';
}

const SILENCE_STOP_MS = 2000;
const SILENCE_CHECK_MS = 40;
const FORCE_STOP_MS = 900;
const NOTIFY_RESEND_MS = 200;
const NOTIFY_MAX_SENDS = 11;
const EPOCH_1975 = Date.UTC(1975, 0, 1);
const BATTERY_EVERY_MS = 3000;
const LINES_EVERY_MS = 250;
const SYSTEM_EVERY_MS = 5000;

interface OutNotify {
  name: string;
  extra: string;
  timestampNs: bigint;
  lastSentAt: number;
  sends: number;
}

interface Deferred {
  at: number;
  run: () => void;
}

export class FakeRc {
  readonly faults: FakeRcFaults;
  private readonly transport: Transport;
  private readonly clock: Clock;
  private readonly opModes: readonly FakeOpMode[];
  private readonly version: number;
  private readonly sdk: SdkVersion;

  peer: Endpoint | null = null;
  connected = false;
  lastPeerRxAt = 0;
  private lastSilenceCheck = 0;
  robotState: number;
  active: { name: string; state: 'init' | 'running' } = { name: STOP_OPMODE, state: 'running' };
  /** A stop in progress (slow exit); further OpMode commands wait behind it. */
  private stopping: Deferred | null = null;
  private readonly waiting: Array<() => void> = [];
  private readonly ring: string[] = [];
  private readonly outbox = new Map<string, OutNotify>();
  private nsCounter = 1_000_000n;
  private seq = 0;
  clockSetThisConnection = false;
  hubClock: { wallMs: number; tz: string } | null = null;
  matchNumber: number | null = null;
  readonly timeline: MotionSample[] = [];
  readonly executed: Array<{ at: number; name: string; extra: string; from: string }> = [];
  readonly counters = { silenceStops: 0, duplicates: 0, droppedNonPeer: 0, rejectedDiscovery: 0, gamepads: 0, unreadable: 0, telemetrySent: 0 };
  private readonly telemetry: FakeRcTelemetry | null;
  private batteryVolts: number | null | undefined;
  private lastBatteryAt = Number.NEGATIVE_INFINITY;
  private lastLinesAt = Number.NEGATIVE_INFINITY;
  private lastSystemAt = Number.NEGATIVE_INFINITY;
  private sentWarning: string | null = null;

  constructor(opts: FakeRcOptions) {
    this.transport = opts.transport;
    this.clock = opts.clock;
    this.opModes = opts.opModes ?? FIXTURE_OPMODES;
    this.version = opts.robocolVersion ?? ROBOCOL_VERSION;
    this.sdk = opts.sdk ?? DEFAULT_SDK_VERSION;
    this.robotState = opts.robotState ?? RobotState.Running;
    this.faults = { ackButNeverNotify: false, neverAck: false, stopLagMs: 0, hungStop: false, systemWarning: null, ...opts.faults };
    this.telemetry = opts.telemetry ?? null;
    this.batteryVolts = opts.telemetry?.batteryVolts;
    this.transport.onMessage((buf, from) => this.receive(buf, from));
    this.record();
  }

  /** True while team code can move the robot: a non-stop OpMode in INIT or running. */
  get actuatorsLive(): boolean {
    return this.active.name !== STOP_OPMODE;
  }

  /** Whether actuators were live at time `t`, from the timeline. */
  liveAt(t: number): boolean {
    let live = false;
    for (const s of this.timeline) {
      if (s.at > t) break;
      live = s.live;
    }
    return live;
  }

  /** Times when a live interval began. */
  liveStarts(): number[] {
    const out: number[] = [];
    let live = false;
    for (const s of this.timeline) {
      if (s.live && !live) out.push(s.at);
      live = s.live;
    }
    return out;
  }

  private record(): void {
    const live = this.actuatorsLive;
    const last = this.timeline[this.timeline.length - 1];
    if (last && last.live === live && last.opMode === this.active.name && last.state === this.active.state) return;
    this.timeline.push({ at: this.clock.now(), live, opMode: this.active.name, state: this.active.state });
  }

  setRobotState(state: number): void {
    if (state === this.robotState) return;
    this.robotState = state;
    this.notify(Cmd.NotifyRobotState, String(state));
  }

  private nextSeq(): number {
    this.seq = (this.seq + 1) & 0xffff;
    return this.seq;
  }

  private replyTo(from: Endpoint): Endpoint {
    // The Robot Controller always replies to port 20884 of the sender's address.
    return { address: from.address, port: ROBOCOL_UDP_PORT };
  }

  tick(): void {
    const now = this.clock.now();
    if (this.stopping && now >= this.stopping.at) {
      const d = this.stopping;
      this.stopping = null;
      d.run();
      while (!this.stopping && this.waiting.length > 0) this.waiting.shift()!();
    }
    if (now - this.lastSilenceCheck >= SILENCE_CHECK_MS) {
      this.lastSilenceCheck = now;
      if (this.connected && now - this.lastPeerRxAt > SILENCE_STOP_MS) {
        this.connected = false;
        this.counters.silenceStops += 1;
        this.whenFree(() => this.runStop());
      }
    }
    for (const n of [...this.outbox.values()]) {
      if (now - n.lastSentAt < NOTIFY_RESEND_MS) continue;
      if (n.sends >= NOTIFY_MAX_SENDS) {
        this.outbox.delete(commandKey(n.name, n.timestampNs));
        continue;
      }
      this.sendNotify(n);
    }
    this.tickTelemetry(now);
  }

  /** Sets the battery reading the fake sends (null: no voltage sensor). Turns battery telemetry on. */
  setBattery(volts: number | null): void {
    this.batteryVolts = volts;
  }

  private sendTelemetry(tag: string, strings: Array<[string, string]>): void {
    if (!this.peer) return;
    this.counters.telemetrySent += 1;
    this.transport.send(
      encodeTelemetry({ seq: this.nextSeq(), timestampMs: this.clock.wallNow(), sorted: false, robotState: this.robotState, tag, strings, numbers: [] }),
      this.peer,
    );
  }

  private batteryEntry(): [string, string] {
    return [SystemTelemetryKey.RobotBattery, this.batteryVolts === null ? NO_VOLTAGE_SENSOR : this.batteryVolts!.toFixed(2)];
  }

  private tickTelemetry(now: number): void {
    if (!this.peer || !this.connected) return;
    const warning = this.faults.systemWarning;
    if (warning !== this.sentWarning || (warning !== null && now - this.lastSystemAt >= SYSTEM_EVERY_MS)) {
      if (warning !== null) this.sendTelemetry(SystemTelemetryKey.Warning, [[SystemTelemetryKey.Warning, warning]]);
      else this.sendTelemetry(SystemTelemetryKey.None, [[SystemTelemetryKey.None, '']]);
      this.sentWarning = warning;
      this.lastSystemAt = now;
    }
    if (!this.telemetry) return;
    const batteryOn = this.batteryVolts !== undefined;
    const batteryDue = batteryOn && now - this.lastBatteryAt >= BATTERY_EVERY_MS;
    if (this.telemetry.linesWhileActive && this.actuatorsLive && now - this.lastLinesAt >= LINES_EVERY_MS) {
      this.lastLinesAt = now;
      const since = this.timeline[this.timeline.length - 1]?.at ?? now;
      const lines = [
        `Status : ${this.active.state === 'init' ? 'INIT' : 'Running'}`,
        `Run time : ${((now - since) / 1000).toFixed(1)} s`,
        'Loop : 20 ms',
      ];
      const strings: Array<[string, string]> = lines.map((l, i) => [`\u0000${String.fromCharCode(0x180 + i)}`, l]);
      if (batteryDue) {
        // The SDK rides the battery key inside a user packet when one is going out.
        strings.push(this.batteryEntry());
        this.lastBatteryAt = now;
      }
      this.sendTelemetry('', strings);
      return;
    }
    if (batteryDue) {
      this.lastBatteryAt = now;
      this.sendTelemetry(SystemTelemetryKey.RobotBattery, [this.batteryEntry()]);
    }
  }

  private receive(buf: Uint8Array, from: Endpoint): void {
    const now = this.clock.now();
    const d = decode(buf);
    if (!d.ok) {
      this.counters.unreadable += 1;
      return;
    }
    const msg = d.msg;
    if (msg.kind === 'discovery') {
      const same = this.peer !== null && endpointKey(this.peer) === endpointKey(this.replyTo(from));
      const seatFree = this.peer === null || !this.connected || same;
      if (msg.version !== this.version) {
        // The Robot Controller still replies, so the sender can see the mismatch.
        this.transport.send(encodeDiscovery({ seq: msg.seq, peerType: PeerType.Peer, version: this.version, sdk: this.sdk }), this.replyTo(from));
        return;
      }
      if (!seatFree) {
        this.counters.rejectedDiscovery += 1;
        this.transport.send(encodeDiscovery({ seq: msg.seq, peerType: PeerType.RejectedOtherDs, sdk: this.sdk }), this.replyTo(from));
        return;
      }
      const newConnection = !same || !this.connected;
      this.peer = this.replyTo(from);
      this.connected = true;
      this.lastPeerRxAt = now;
      this.transport.send(encodeDiscovery({ seq: msg.seq, peerType: PeerType.Peer, sdk: this.sdk }), this.peer);
      if (newConnection) {
        this.clockSetThisConnection = false;
        this.renotify();
      }
      return;
    }
    if (!this.peer || this.peer.address !== from.address) {
      this.counters.droppedNonPeer += 1;
      return;
    }
    // Any packet from the peer address resets the silence timer, but only discovery re-arms it.
    this.lastPeerRxAt = now;
    switch (msg.kind) {
      case 'heartbeat': {
        if (!this.clockSetThisConnection && msg.t0 > EPOCH_1975) {
          this.clockSetThisConnection = true;
          this.hubClock = { wallMs: msg.t0, tz: msg.tz };
        }
        const wall = this.clock.wallNow();
        this.transport.send(
          encodeHeartbeat({ seq: msg.seq, timestampNs: msg.timestampNs, robotState: this.robotState, t0: msg.t0, t1: wall, t2: wall, tz: msg.tz }),
          this.peer,
        );
        return;
      }
      case 'command': {
        if (msg.ack) {
          this.outbox.delete(commandKey(msg.name, msg.timestampNs));
          return;
        }
        if (!this.faults.neverAck) this.transport.send(encodeAck({ seq: msg.seq, timestampNs: msg.timestampNs, name: msg.name }), this.peer);
        const key = commandKey(msg.name, msg.timestampNs);
        if (this.ring.includes(key)) {
          this.counters.duplicates += 1;
          return;
        }
        this.ring.push(key);
        if (this.ring.length > 8) this.ring.shift();
        this.executed.push({ at: now, name: msg.name, extra: msg.extra ?? '', from: from.address });
        this.execute(msg.name, msg.extra ?? '');
        return;
      }
      case 'gamepad':
        this.counters.gamepads += 1;
        return;
      default:
        return;
    }
  }

  private execute(name: string, extraIn: string): void {
    if (name === Cmd.InitOpMode || name === Cmd.RunOpMode) {
      // The robot-state gate: INIT or RUN becomes STOP unless the event loop is RUNNING.
      const extra = this.robotState === RobotState.Running ? extraIn : STOP_OPMODE;
      if (extra === STOP_OPMODE) return this.whenFree(() => this.runStop());
      if (name === Cmd.InitOpMode) return this.whenFree(() => this.doInit(extra));
      return this.whenFree(() => this.doRun(extra));
    }
    if (name === Cmd.RequestOpModeList) {
      this.notify(Cmd.NotifyOpModeList, JSON.stringify(this.opModes));
      return;
    }
    if (name === Cmd.SetMatchNumber) {
      const n = Number.parseInt(extraIn, 10);
      this.matchNumber = Number.isFinite(n) ? n : null;
    }
  }

  private whenFree(fn: () => void): void {
    if (this.stopping) this.waiting.push(fn);
    else fn();
  }

  private known(name: string): boolean {
    return this.opModes.some((o) => o.name === name);
  }

  /** Stops the active OpMode (with its exit lag), then runs `then`. */
  private stopActiveThen(then: () => void): void {
    if (this.active.name === STOP_OPMODE) return then();
    const lag = this.faults.hungStop ? Number.POSITIVE_INFINITY : Math.min(this.faults.stopLagMs, FORCE_STOP_MS);
    if (lag <= 0) return then();
    this.stopping = { at: this.clock.now() + lag, run: then };
  }

  /** STOP: the stop OpMode is a system OpMode, so it INITs and then starts on its own. */
  private runStop(): void {
    this.stopActiveThen(() => {
      this.active = { name: STOP_OPMODE, state: 'init' };
      this.record();
      this.notifyOpMode(Cmd.NotifyInitOpMode, STOP_OPMODE);
      this.active = { name: STOP_OPMODE, state: 'running' };
      this.record();
      this.notifyOpMode(Cmd.NotifyRunOpMode, STOP_OPMODE);
    });
  }

  private doInit(name: string): void {
    if (!this.known(name)) return;
    if (name === STOP_OPMODE) return this.runStop();
    this.stopActiveThen(() => {
      this.active = { name, state: 'init' };
      this.record();
      this.notifyOpMode(Cmd.NotifyInitOpMode, name);
      if (isSystemOpMode(name)) {
        // Other system OpModes start on INIT with no RUN notify.
        this.active = { name, state: 'running' };
        this.record();
      }
    });
  }

  private doRun(name: string): void {
    if (!this.known(name)) return;
    if (this.active.name === name) {
      if (this.active.state === 'init') {
        this.active = { name, state: 'running' };
        this.record();
        this.notifyOpMode(Cmd.NotifyRunOpMode, name);
      }
      return;
    }
    // Not the active OpMode: INIT it first, then start it at once (no INIT time).
    this.stopActiveThen(() => {
      this.active = { name, state: 'init' };
      this.record();
      this.notifyOpMode(Cmd.NotifyInitOpMode, name);
      this.active = { name, state: 'running' };
      this.record();
      this.notifyOpMode(Cmd.NotifyRunOpMode, name);
    });
  }

  private renotify(): void {
    if (this.active.state === 'init') this.notifyOpMode(Cmd.NotifyInitOpMode, this.active.name);
    else this.notifyOpMode(Cmd.NotifyRunOpMode, this.active.name);
  }

  private notifyOpMode(name: string, extra: string): void {
    if (this.faults.ackButNeverNotify) return;
    this.notify(name, extra);
  }

  private notify(name: string, extra: string): void {
    if (!this.peer) return;
    this.nsCounter += 1n;
    const n: OutNotify = { name, extra, timestampNs: this.nsCounter, lastSentAt: 0, sends: 0 };
    this.outbox.set(commandKey(name, n.timestampNs), n);
    this.sendNotify(n);
  }

  private sendNotify(n: OutNotify): void {
    if (!this.peer) return;
    n.sends += 1;
    n.lastSentAt = this.clock.now();
    this.transport.send(encodeCommand({ seq: this.nextSeq(), timestampNs: n.timestampNs, ack: false, name: n.name, extra: n.extra }), this.peer);
  }
}
