/**
 * OpenArena's side of Mode R: coordinates one relay per robot over the
 * control channel, as the field system would (EXPERIMENTAL and UNVERIFIED).
 *
 * - A heartbeat to every relay every 100 ms; a relay that misses it for
 *   300 ms stops its robot and latches it for the match.
 * - Stop All goes to every relay at once and is re-sent every 50 ms until
 *   each relay acks; other commands re-send every 200 ms.
 * - At most four robots under FTC robot control per field until bench B14.
 */

import type { Clock, Endpoint, Transport } from '../io.js';
import type { RobotLogSink } from '../log.js';
import type { StationView } from '../runner.js';
import { ControlCodec, type ControlCommand } from './control.js';

export const MAX_FTC_STATIONS_PER_FIELD = 4;

export interface RelayRef {
  station: string;
  team: string | null;
  endpoint: Endpoint;
}

export interface CoordinatorOptions {
  clock: Clock;
  transport: Transport;
  key: Uint8Array;
  relays: RelayRef[];
  log: RobotLogSink;
  onAlarm?: (station: string, says: string) => void;
  maxStations?: number;
  controlStartSeq?: number;
}

interface Outgoing {
  id: number;
  station: string;
  cmd: ControlCommand;
  lastSentAt: number;
  resendMs: number;
}

export class FieldCoordinator {
  readonly codec: ControlCodec;
  readonly views = new Map<string, StationView>();
  readonly lastHeardAt = new Map<string, number>();
  private readonly clock: Clock;
  private readonly transport: Transport;
  private readonly relays: RelayRef[];
  private readonly log: RobotLogSink;
  private readonly onAlarm: (station: string, says: string) => void;
  private readonly outgoing = new Map<number, Outgoing>();
  private nextId = 1;
  private lastHbAt = Number.NEGATIVE_INFINITY;
  matchKey: string | null = null;
  /** Set to stop sending heartbeats (tests: a hung or crashed OpenArena). */
  stalled = false;

  constructor(opts: CoordinatorOptions) {
    const max = opts.maxStations ?? MAX_FTC_STATIONS_PER_FIELD;
    if (opts.relays.length > max) {
      throw new Error(`At most ${max} robots may be under FTC robot control on one field until bench B14 passes.`);
    }
    if (new Set(opts.relays.map((r) => r.station)).size !== opts.relays.length) throw new Error('Each station may have only one relay.');
    this.clock = opts.clock;
    this.transport = opts.transport;
    this.relays = opts.relays;
    this.log = opts.log;
    this.onAlarm = opts.onAlarm ?? (() => undefined);
    this.codec = new ControlCodec(opts.key, 'openarena', opts.controlStartSeq ?? 0);
    this.transport.onMessage((buf, from) => this.onMessage(buf, from));
  }

  private relayFor(address: string): RelayRef | undefined {
    return this.relays.find((r) => r.endpoint.address === address);
  }

  private onMessage(buf: Uint8Array, from: Endpoint): void {
    const relay = this.relayFor(from.address);
    if (!relay) return;
    const got = this.codec.decode(buf);
    if (!got || got.from !== `relay:${relay.station}`) return;
    this.lastHeardAt.set(relay.station, this.clock.now());
    const body = got.body;
    switch (body.k) {
      case 'ack':
        this.outgoing.delete(body.id);
        return;
      case 'report':
        this.views.set(relay.station, body.view);
        return;
      case 'log':
        this.log(body.event);
        return;
      case 'alarm':
        this.onAlarm(relay.station, body.says);
    }
  }

  private send(station: string, cmd: ControlCommand, resendMs: number): void {
    const relay = this.relays.find((r) => r.station === station);
    if (!relay) return;
    const o: Outgoing = { id: this.nextId++, station, cmd, lastSentAt: this.clock.now(), resendMs };
    this.outgoing.set(o.id, o);
    this.transport.send(this.codec.encode({ k: 'cmd', id: o.id, cmd }), relay.endpoint);
  }

  private toAll(cmd: ControlCommand, resendMs = 200): void {
    for (const r of this.relays) this.send(r.station, cmd, resendMs);
  }

  newMatch(matchKey: string, opModes: Record<string, { autoOpMode?: string | null; teleopOpMode?: string | null }> = {}): void {
    this.matchKey = matchKey;
    for (const r of this.relays) this.send(r.station, { c: 'newMatch', matchKey, ...(opModes[r.station] ?? {}) }, 200);
  }

  setOpModes(station: string, opModes: { autoOpMode?: string | null; teleopOpMode?: string | null }): void {
    this.send(station, { c: 'setOpModes', ...opModes }, 200);
  }

  onFieldTap(station: string): void {
    this.send(station, { c: 'onField' }, 200);
  }

  go(): void {
    this.toAll({ c: 'go' });
  }

  /**
   * Drops every unacked command to these stations that could start or
   * re-arm a robot, so a late retransmit never lands after a stop.
   */
  private dropPendingStarts(stations: ReadonlySet<string>): void {
    for (const [id, o] of this.outgoing) {
      if (stations.has(o.station) && o.cmd.c !== 'stopAll' && o.cmd.c !== 'disable') this.outgoing.delete(id);
    }
  }

  /** Stop All: one press, no confirm; every relay at once, re-sent every 50 ms until acked. */
  stopAll(byRole: string): void {
    this.dropPendingStarts(new Set(this.relays.map((r) => r.station)));
    this.toAll({ c: 'stopAll', byRole }, 50);
    this.log({ type: 'desk.robot.stopAll', data: { matchKey: this.matchKey, byRole } });
  }

  disable(station: string, byRole: string): void {
    this.dropPendingStarts(new Set([station]));
    this.send(station, { c: 'disable', byRole }, 50);
  }

  tick(): void {
    if (this.stalled) return;
    const now = this.clock.now();
    if (now - this.lastHbAt >= 100) {
      this.lastHbAt = now;
      for (const r of this.relays) this.transport.send(this.codec.encode({ k: 'hb', matchKey: this.matchKey }), r.endpoint);
    }
    for (const o of this.outgoing.values()) {
      if (now - o.lastSentAt < o.resendMs) continue;
      const relay = this.relays.find((r) => r.station === o.station)!;
      o.lastSentAt = now;
      this.transport.send(this.codec.encode({ k: 'cmd', id: o.id, cmd: o.cmd }), relay.endpoint);
    }
  }

  pendingCommands(): number {
    return this.outgoing.size;
  }
}
