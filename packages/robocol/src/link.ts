/**
 * One Robocol link to one Robot Controller, with OpenArena acting as its
 * Driver Station: EXPERIMENTAL and UNVERIFIED on hardware.
 *
 * - Discovery every 1 s for the whole session; nothing else until a PEER reply.
 * - Heartbeats every 100 ms once paired; the echo carries the robot state.
 * - Commands retransmit until acked (200 ms, at most 11 sends); a STOP
 *   re-sends the same command (same timestamp) every 50 ms until acked.
 * - Inbound commands (notifies) are acked at once and de-duplicated.
 * - Gap rule: after more than 1.5 s of its own silence the link sends only
 *   discovery until a PEER reply, then re-reads state before any command.
 * - Going silent (escalation) sends nothing at all; INIT and RUN stay refused
 *   until a new match.
 * - Nothing from the Robot Controller for 2 s: the queue is dropped, and INIT and
 *   RUN stay refused until a new match. It may be another robot that answers next.
 *
 * The link sends only to 192.168.43.1:20884 and opens no TCP connection.
 */

import { CONTROL_HUB_ADDRESS, DEFAULT_FTC_DS_TIMING, ROBOCOL_UDP_PORT, ROBOCOL_VERSION, type FtcDsTiming } from '@openarena/domain';
import type { Clock, Endpoint, Transport } from './io.js';
import {
  Cmd,
  DEFAULT_SDK_VERSION,
  NEVER_SEND_COMMANDS,
  PeerType,
  RobotState,
  STOP_OPMODE,
  commandKey,
  decode,
  encodeAck,
  encodeCommand,
  encodeDiscovery,
  encodeHeartbeat,
  isSystemOpMode,
  type RobocolMsg,
  type SdkVersion,
} from './wire.js';

export type LinkState = 'idle' | 'pairing' | 'paired' | 'rejected' | 'versionMismatch' | 'silent' | 'halted';

export interface OpModeInfo {
  flavor: string;
  group: string;
  name: string;
  autoTransition?: string;
  [key: string]: unknown;
}

export interface CommandHandle {
  key: string;
  name: string;
  extra: string;
  timestampNs: bigint;
  firstSentAt: number;
}

/** Why nothing may start until a new match: the Robot Controller was silent, or this computer is on another hub. */
export type LinkHold = 'silent' | 'otherHub';

export type LinkEvent =
  | { t: 'state'; state: LinkState; why: string }
  | { t: 'ready'; ready: boolean }
  | { t: 'notify'; kind: 'init' | 'run'; name: string; at: number }
  | { t: 'robotState'; state: number; at: number }
  | { t: 'opModeList'; list: OpModeInfo[] }
  | { t: 'ack'; handle: CommandHandle; at: number }
  | { t: 'gaveUp'; handle: CommandHandle }
  /** INIT and RUN are refused from now on until a new match, and what was queued is gone. */
  | { t: 'held'; why: LinkHold }
  | { t: 'versionRefused'; version: number }
  | { t: 'takeoverGuard' }
  /** A TELEMETRY packet's payload, header stripped. Display only: the link does not parse it. */
  | { t: 'telemetry'; payload: Uint8Array; at: number }
  /** The round trip of one of OpenArena's own heartbeats, per echo. */
  | { t: 'rtt'; ms: number; at: number };

export interface LinkOptions {
  transport: Transport;
  clock: Clock;
  /** The Robot Controller. Only 192.168.43.1:20884 is allowed. */
  rc?: Endpoint;
  timing?: Partial<FtcDsTiming>;
  heartbeatIntervalMs?: number;
  commandResendMs?: number;
  maxCommandSends?: number;
  /** IANA zone sent in heartbeats; it sets the hub's zone. */
  timeZone?: string;
  sdk?: SdkVersion;
  /**
   * PROPOSED (open question): after going silent, wait this long (past the
   * SDK's 2.0 s silence stop) before sending discovery again.
   */
  silentResumeMs?: number;
  /** Bench B1 probe: send only discovery; on any PEER reply, stop all sending for good. */
  probeOnly?: boolean;
  /** Relay mode: skip OpenArena's own heartbeat while the team's Driver Station heartbeats are flowing. */
  dsHeartbeatRecent?: () => boolean;
  /** TEST ONLY: turns off the retransmit-queue flush, to prove the stale-START test can fail. */
  testOnlyNoFlush?: boolean;
}

export const LINK_STALE_MS = 500;
export const LINK_LOST_MS = 2000;
const INBOUND_DEDUPE = 64;
/** A RUN is sent for 1 s at most: after that the robot would start when nobody expects it. */
const RUN_MAX_SENDS = 5;

interface Pending {
  handle: CommandHandle;
  lastSentAt: number;
  sends: number;
  resendMs: number;
  maxSends: number;
  isStop: boolean;
}

export class RcLink {
  readonly rc: Endpoint;
  private readonly transport: Transport;
  private readonly clock: Clock;
  private readonly timing: FtcDsTiming;
  private readonly hbMs: number;
  private readonly cmdResendMs: number;
  private readonly maxSends: number;
  private readonly tz: string;
  private readonly silentResumeMs: number;
  private readonly probeOnly: boolean;
  private readonly dsHeartbeatRecent: () => boolean;
  private readonly noFlush: boolean;
  private sdk: SdkVersion;

  private _state: LinkState = 'idle';
  private seq = 0;
  private lastNs = 0n;
  private lastTxAt = Number.NEGATIVE_INFINITY;
  private lastDiscoveryAt = Number.NEGATIVE_INFINITY;
  private lastHeartbeatAt = Number.NEGATIVE_INFINITY;
  private resumeAt = 0;
  private readonly pending = new Map<string, Pending>();
  private readonly seenInbound = new Map<string, true>();
  private readonly myHeartbeats = new Map<string, number>();
  private readonly listeners: Array<(e: LinkEvent) => void> = [];
  private readonly rawListeners: Array<(buf: Uint8Array, msg: RobocolMsg | null) => void> = [];

  lastRxAt: number | null = null;
  rttMs: number | null = null;
  robotState: number | null = null;
  opModeList: OpModeInfo[] | null = null;
  opMode: { name: string; state: 'init' | 'running' } | null = null;
  peerVersion: number | null = null;
  /** The Robot Controller's SDK version fields from its latest discovery reply. */
  peerSdk: SdkVersion | null = null;
  /** INIT and RUN are refused until the next match after the link went silent, in either direction. */
  commandsBlocked = false;
  readonly counters = { sent: 0, received: 0, unreadable: 0, gapRediscoveries: 0, gaveUp: 0, duplicatesIgnored: 0 };

  constructor(opts: LinkOptions) {
    this.rc = opts.rc ?? { address: CONTROL_HUB_ADDRESS, port: ROBOCOL_UDP_PORT };
    if (this.rc.address !== CONTROL_HUB_ADDRESS || this.rc.port !== ROBOCOL_UDP_PORT) {
      throw new Error(`OpenArena talks to a Control Hub only at ${CONTROL_HUB_ADDRESS}:${ROBOCOL_UDP_PORT}. Phone Robot Controllers are refused until bench B11.`);
    }
    this.transport = opts.transport;
    this.clock = opts.clock;
    this.timing = { ...DEFAULT_FTC_DS_TIMING, ...opts.timing };
    this.hbMs = opts.heartbeatIntervalMs ?? 100;
    this.cmdResendMs = opts.commandResendMs ?? 200;
    this.maxSends = opts.maxCommandSends ?? 11;
    this.tz = opts.timeZone ?? 'UTC';
    this.sdk = { ...(opts.sdk ?? DEFAULT_SDK_VERSION) };
    this.silentResumeMs = opts.silentResumeMs ?? 2500;
    this.probeOnly = opts.probeOnly ?? false;
    this.dsHeartbeatRecent = opts.dsHeartbeatRecent ?? (() => false);
    this.noFlush = opts.testOnlyNoFlush ?? false;
    this.transport.onMessage((buf, from) => this.receive(buf, from));
  }

  get state(): LinkState {
    return this._state;
  }

  /** Paired, with the OpMode list and a robot state in hand. */
  get ready(): boolean {
    return this._state === 'paired' && this.opModeList !== null && this.robotState !== null;
  }

  /** What the tile shows for link age. */
  freshness(): 'fresh' | 'stale' | 'lost' | 'never' {
    if (this.lastRxAt === null) return 'never';
    const age = this.clock.now() - this.lastRxAt;
    if (age >= LINK_LOST_MS) return 'lost';
    if (age >= LINK_STALE_MS) return 'stale';
    return 'fresh';
  }

  on(listener: (e: LinkEvent) => void): void {
    this.listeners.push(listener);
  }

  /** Packets from the Robot Controller that the link did not consume (the relay forwards them to the team's Driver Station). */
  onUnconsumed(listener: (buf: Uint8Array, msg: RobocolMsg | null) => void): void {
    this.rawListeners.push(listener);
  }

  private emit(e: LinkEvent): void {
    for (const l of this.listeners) l(e);
  }

  private setState(state: LinkState, why: string): void {
    if (state === this._state) return;
    const wasReady = this.ready;
    this._state = state;
    this.emit({ t: 'state', state, why });
    if (wasReady !== this.ready) this.emit({ t: 'ready', ready: this.ready });
  }

  start(): void {
    if (this._state !== 'idle') return;
    this.setState('pairing', 'Looking for the Robot Controller.');
    this.sendDiscovery();
  }

  private nextSeq(): number {
    this.seq = (this.seq + 1) & 0xffff;
    return this.seq;
  }

  /** Strictly increasing per link, from the monotonic clock. */
  private nextNs(): bigint {
    let ns = BigInt(Math.floor(this.clock.now() * 1_000_000));
    if (ns <= this.lastNs) ns = this.lastNs + 1n;
    this.lastNs = ns;
    return ns;
  }

  private sendRaw(buf: Uint8Array): void {
    if (this._state === 'silent' || this._state === 'halted') return;
    this.transport.send(buf, this.rc);
    this.lastTxAt = this.clock.now();
    this.counters.sent += 1;
  }

  private sendDiscovery(): void {
    this.lastDiscoveryAt = this.clock.now();
    this.sendRaw(encodeDiscovery({ seq: this.nextSeq(), peerType: PeerType.Peer, sdk: this.sdk }));
  }

  private sendHeartbeat(): void {
    const ns = this.nextNs();
    const key = ns.toString();
    this.myHeartbeats.set(key, this.clock.now());
    if (this.myHeartbeats.size > 64) this.myHeartbeats.delete(this.myHeartbeats.keys().next().value!);
    this.lastHeartbeatAt = this.clock.now();
    this.sendRaw(encodeHeartbeat({ seq: this.nextSeq(), timestampNs: ns, robotState: RobotState.NotStarted, t0: this.clock.wallNow(), t1: 0, t2: 0, tz: this.tz }));
  }

  /** Called on the link's timer loop (10 ms in production). */
  tick(): void {
    const now = this.clock.now();
    if (this._state === 'idle' || this._state === 'halted') return;
    this.checkLost();
    if (this._state === 'silent') {
      if (now < this.resumeAt) return;
      // PROPOSED: discovery only after silence; INIT and RUN stay refused until a new match.
      this.setState('pairing', 'OpenArena was silent; looking for the Robot Controller again.');
      this.sendDiscovery();
      return;
    }
    if (this.checkGap(now)) {
      this.sendDiscovery();
      return;
    }
    if (now - this.lastDiscoveryAt >= this.timing.discoveryIntervalMs) this.sendDiscovery();
    if (this._state !== 'paired') return;
    if (now - this.lastHeartbeatAt >= this.hbMs && !this.dsHeartbeatRecent()) this.sendHeartbeat();
    for (const p of [...this.pending.values()]) {
      if (now - p.lastSentAt < p.resendMs) continue;
      if (p.sends >= p.maxSends) {
        this.pending.delete(p.handle.key);
        this.counters.gaveUp += 1;
        this.emit({ t: 'gaveUp', handle: p.handle });
        continue;
      }
      this.transmit(p);
    }
  }

  /**
   * Gap rule: more than 1.5 s of its own silence means discovery
   * only until a PEER reply. Checked before anything is sent, on a timer or on
   * a received packet, so a stalled process that wakes on a packet still pairs again first.
   */
  private checkGap(now: number): boolean {
    if (this._state !== 'paired' || now - this.lastTxAt <= this.timing.rediscoveryGapMs) return false;
    this.counters.gapRediscoveries += 1;
    // An INIT or START still waiting for its ack is old by now.
    this.flushQueue();
    this.opModeList = null;
    this.robotState = null;
    this.setState('pairing', 'OpenArena was silent for more than 1.5 s, so it pairs again before any command.');
    return true;
  }

  /** Checked before a packet is taken and before anything is sent, so the first packet after a silence starts nothing. */
  private checkLost(): void {
    if (!this.commandsBlocked && this.freshness() === 'lost') this.hold('silent');
  }

  /** Drops every INIT and RUN on its way, and refuses them until a new match. STOP always goes. */
  hold(why: LinkHold): void {
    if (this.commandsBlocked) return;
    this.flushQueue();
    this.commandsBlocked = true;
    this.emit({ t: 'held', why });
  }

  private transmit(p: Pending): void {
    p.sends += 1;
    p.lastSentAt = this.clock.now();
    this.sendRaw(encodeCommand({ seq: this.nextSeq(), timestampNs: p.handle.timestampNs, ack: false, name: p.handle.name, extra: p.handle.extra }));
  }

  /**
   * Sends a command, retransmitted until acked. INIT and RUN of a normal
   * OpMode are refused (with the reason) unless the link is ready and the
   * Robot Controller reports RUNNING.
   */
  sendCommand(name: string, extra: string): CommandHandle | { refused: string } {
    const stop = extra === STOP_OPMODE;
    if (stop) return this.stop();
    const never = NEVER_SEND_COMMANDS.get(name);
    if (never) return { refused: never };
    if (this.probeOnly) return { refused: 'This link is a bench B1 probe and sends only discovery.' };
    if (this._state !== 'paired') return { refused: 'The link is not paired with the Robot Controller.' };
    const isOpModeCmd = name === Cmd.InitOpMode || name === Cmd.RunOpMode;
    if (isOpModeCmd) {
      if (isSystemOpMode(extra)) return { refused: 'OpenArena never INITs or RUNs a system OpMode.' };
      if (this.commandsBlocked) return { refused: 'This link went silent this match; INIT and RUN wait for a new match.' };
      if (!this.ready) return { refused: 'The link has not read the OpMode list and robot state yet.' };
      if (this.robotState !== RobotState.Running) return { refused: 'The Robot Controller does not report RUNNING.' };
    }
    return this.queue(name, extra, this.cmdResendMs, name === Cmd.RunOpMode ? Math.min(RUN_MAX_SENDS, this.maxSends) : this.maxSends, false);
  }

  private queue(name: string, extra: string, resendMs: number, maxSends: number, isStop: boolean): CommandHandle {
    const timestampNs = this.nextNs();
    const handle: CommandHandle = { key: commandKey(name, timestampNs), name, extra, timestampNs, firstSentAt: this.clock.now() };
    const p: Pending = { handle, lastSentAt: 0, sends: 0, resendMs, maxSends, isStop };
    this.pending.set(handle.key, p);
    this.transmit(p);
    return handle;
  }

  /** Drops every queued command that is not a STOP. */
  flushQueue(): number {
    if (this.noFlush) return 0;
    let n = 0;
    for (const [key, p] of this.pending) {
      if (p.isStop) continue;
      this.pending.delete(key);
      n += 1;
    }
    return n;
  }

  /**
   * STOP: flush the queue, then send `CMD_INIT_OP_MODE $Stop$Robot$` at once
   * and re-send the same command every 50 ms until acked. Never refused for
   * readiness, robot state, or a latch; refused only when the link is silent,
   * halted, rejected, or refused for its version (nothing it sends would be heard).
   */
  stop(): CommandHandle | { refused: string } {
    this.flushQueue();
    if (this._state === 'silent' || this._state === 'halted') return { refused: 'The link is silent; the SDK silence stop applies.' };
    if (this._state === 'rejected') return { refused: 'Another Driver Station holds this robot; OpenArena cannot stop it.' };
    if (this._state === 'versionMismatch') return { refused: 'This robot speaks another Robocol version.' };
    if (this._state === 'idle') return { refused: 'The link has not started.' };
    return this.queue(Cmd.InitOpMode, STOP_OPMODE, this.timing.stopResendMs, Number.POSITIVE_INFINITY, true);
  }

  hasPendingStop(): boolean {
    for (const p of this.pending.values()) if (p.isStop) return true;
    return false;
  }

  pendingCount(): number {
    return this.pending.size;
  }

  /** Escalation (R10): send nothing at all to this Robot Controller. */
  goSilent(why: string): void {
    this.pending.clear();
    this.commandsBlocked = true;
    this.resumeAt = this.clock.now() + this.silentResumeMs;
    this.opModeList = null;
    this.robotState = null;
    this.setState('silent', why);
  }

  /** A new match lets INIT and RUN through again (the link still pairs first). */
  newMatch(): void {
    this.commandsBlocked = false;
  }

  /** Relay mode: forwards a team Driver Station packet unchanged (nothing goes while silent). */
  forward(buf: Uint8Array): void {
    this.sendRaw(buf);
  }

  /**
   * Relay mode: forwards a team STOP unchanged, at once. A Driver Station's
   * own STOP is never blocked or delayed, so it goes even while the
   * relay is silent after an escalation. Only a halted bench probe sends nothing.
   */
  forwardStop(buf: Uint8Array): void {
    if (this._state === 'halted') return;
    this.transport.send(buf, this.rc);
    this.counters.sent += 1;
    if (this._state !== 'silent') this.lastTxAt = this.clock.now();
  }

  private receive(buf: Uint8Array, from: Endpoint): void {
    if (from.address !== this.rc.address) return;
    const now = this.clock.now();
    this.counters.received += 1;
    this.checkLost();
    const wasLost = this.freshness() === 'lost';
    this.lastRxAt = now;
    if (this.checkGap(now)) this.sendDiscovery();
    // Another robot may answer now, so its OpMode list is read again. The pairing stays, for a STOP that still waits for its ack.
    else if (wasLost && this._state === 'paired') {
      const wasReady = this.ready;
      this.opModeList = null;
      if (wasReady) this.emit({ t: 'ready', ready: false });
      this.sendCommandUnchecked(Cmd.RequestOpModeList, '');
    }
    const d = decode(buf);
    if (!d.ok) {
      this.counters.unreadable += 1;
      this.unconsumed(buf, null);
      return;
    }
    const msg = d.msg;
    switch (msg.kind) {
      case 'discovery':
        this.onDiscoveryReply(msg.version, msg.peerType, msg.sdk);
        return;
      case 'heartbeat': {
        const sentAt = this.myHeartbeats.get(msg.timestampNs.toString());
        if (sentAt === undefined) {
          // Relay mode: the echo of the team's heartbeat still carries the Robot Controller's state.
          this.setRobotState(msg.robotState);
          return this.unconsumed(buf, msg);
        }
        this.myHeartbeats.delete(msg.timestampNs.toString());
        this.rttMs = now - sentAt;
        this.setRobotState(msg.robotState);
        this.emit({ t: 'rtt', ms: this.rttMs, at: now });
        return;
      }
      case 'command': {
        if (msg.ack) {
          const key = commandKey(msg.name, msg.timestampNs);
          const p = this.pending.get(key);
          if (!p) return this.unconsumed(buf, msg);
          this.pending.delete(key);
          this.emit({ t: 'ack', handle: p.handle, at: now });
          return;
        }
        // Ack at once, before processing; a duplicate is acked again but not processed again.
        // Outside a pairing only discovery goes out, so no ack then (the Robot Controller re-notifies on the new connection).
        if (this._state === 'paired') this.sendRaw(encodeAck({ seq: msg.seq, timestampNs: msg.timestampNs, name: msg.name }));
        const key = commandKey(msg.name, msg.timestampNs);
        if (this.seenInbound.has(key)) {
          this.counters.duplicatesIgnored += 1;
          return;
        }
        this.seenInbound.set(key, true);
        if (this.seenInbound.size > INBOUND_DEDUPE) this.seenInbound.delete(this.seenInbound.keys().next().value!);
        this.onRcCommand(msg.name, msg.extra ?? '', now);
        this.unconsumed(buf, msg);
        return;
      }
      case 'telemetry':
        // Still passed on unchanged, so a relay forwards it to the team's Driver Station.
        this.emit({ t: 'telemetry', payload: msg.payload, at: now });
        return this.unconsumed(buf, msg);
      default:
        this.unconsumed(buf, msg);
    }
  }

  private unconsumed(buf: Uint8Array, msg: RobocolMsg | null): void {
    for (const l of this.rawListeners) l(buf, msg);
  }

  private onDiscoveryReply(version: number, peerType: number, sdk: SdkVersion): void {
    this.peerVersion = version;
    this.peerSdk = { ...sdk };
    if (this._state === 'silent' || this._state === 'halted') return;
    if (version !== ROBOCOL_VERSION) {
      this.setState('versionMismatch', `This robot's FTC software speaks Robocol ${version}; OpenArena supports ${ROBOCOL_VERSION} (SDK 12.0) only.`);
      this.emit({ t: 'versionRefused', version });
      return;
    }
    if (peerType === PeerType.RejectedOtherDs) {
      this.setState('rejected', 'NOT under OpenArena control: another Driver Station holds this robot.');
      return;
    }
    if (peerType !== PeerType.Peer) return;
    if (this.probeOnly) {
      // B1: a live Driver Station must never be disturbed; a PEER reply means the seat was free.
      this.pending.clear();
      this.setState('halted', 'Bench B1 probe got a PEER reply and stopped sending.');
      this.emit({ t: 'takeoverGuard' });
      return;
    }
    // Mirror the Robot Controller's version fields so it shows no version warning (PROPOSED).
    this.sdk = { ...sdk };
    if (this._state !== 'paired') {
      this.opModeList = null;
      this.robotState = null;
      this.setState('paired', 'Paired with the Robot Controller.');
      this.sendHeartbeat();
      this.sendCommandUnchecked(Cmd.RequestOpModeList, '');
    }
  }

  private sendCommandUnchecked(name: string, extra: string): void {
    this.queue(name, extra, this.cmdResendMs, this.maxSends, false);
  }

  private setRobotState(state: number): void {
    const wasReady = this.ready;
    const changed = state !== this.robotState;
    this.robotState = state;
    if (changed) this.emit({ t: 'robotState', state, at: this.clock.now() });
    if (wasReady !== this.ready) this.emit({ t: 'ready', ready: this.ready });
  }

  private onRcCommand(name: string, extra: string, now: number): void {
    if (name === Cmd.NotifyInitOpMode || name === Cmd.NotifyRunOpMode) {
      const kind = name === Cmd.NotifyInitOpMode ? 'init' : 'run';
      this.opMode = { name: extra, state: kind === 'init' ? 'init' : 'running' };
      this.emit({ t: 'notify', kind, name: extra, at: now });
      return;
    }
    if (name === Cmd.NotifyRobotState) {
      const n = Number.parseInt(extra, 10);
      if (Number.isFinite(n)) this.setRobotState(n);
      return;
    }
    if (name === Cmd.NotifyOpModeList) {
      const list = parseOpModeList(extra);
      const wasReady = this.ready;
      this.opModeList = list;
      this.emit({ t: 'opModeList', list });
      if (wasReady !== this.ready) this.emit({ t: 'ready', ready: this.ready });
    }
  }
}

/** Lenient parse of the OpMode list JSON; unknown fields kept, bad entries dropped. */
export function parseOpModeList(json: string): OpModeInfo[] {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return [];
  }
  if (!Array.isArray(raw)) return [];
  const out: OpModeInfo[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const o = item as Record<string, unknown>;
    if (typeof o.name !== 'string') continue;
    out.push({ ...o, name: o.name, flavor: typeof o.flavor === 'string' ? o.flavor : 'Other', group: typeof o.group === 'string' ? o.group : '' } as OpModeInfo);
  }
  return out;
}

/** OpModes a person may pick: never a system OpMode. */
export function selectableOpModes(list: readonly OpModeInfo[]): OpModeInfo[] {
  return list.filter((o) => !isSystemOpMode(o.name));
}

/** The TeleOp to INIT after this AUTO, from its `autoTransition`. */
export function autoTransitionFor(list: readonly OpModeInfo[], auto: string | null): string | null {
  if (!auto) return null;
  const meta = list.find((o) => o.name === auto);
  const next = meta?.autoTransition;
  return typeof next === 'string' && next && !isSystemOpMode(next) ? next : null;
}
