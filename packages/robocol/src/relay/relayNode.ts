/**
 * Mode R relay core: one relay per robot (PROPOSED design;
 * EXPERIMENTAL and UNVERIFIED). The relay is the Robot Controller's only
 * Driver Station peer and is the team Driver Station's Robot Controller.
 *
 * - Every team STOP (any command whose extra is the stop OpMode) is
 *   forwarded at once, unchanged, never gated or delayed.
 * - Gated (dropped, not acked to the Driver Station): a team START outside
 *   GO and the TELEOP cue or under a latch; a team INIT of a system OpMode
 *   (always); a team INIT or gamepad packet under a latch; a team INIT during
 *   true AUTO or TELEOP (PROPOSED).
 * - Everything else is forwarded unchanged, parsed or not.
 * - Watchdogs: OpenArena's heartbeat missing for 300 ms, or (in a match)
 *   the team's Driver Station silent for 500 ms, sends STOP and latches the
 *   station for the match.
 *
 * The Windows beta ships this core and its simulator tests only. The
 * network plumbing for a real relay board (two network namespaces in one
 * process) is an open problem; no relay image ships.
 */

import { CONTROL_HUB_ADDRESS, ROBOCOL_UDP_PORT, type FtcDsTiming } from '@openarena/domain';
import type { Clock, Endpoint, Transport } from '../io.js';
import { RcLink } from '../link.js';
import type { RobotLogEvent } from '../log.js';
import { StationRunner, type StationView } from '../runner.js';
import { gateDsCommand, gateDsGamepad, newMatchRefusal, periodAt, type GateRule, type MatchTiming, type StationPolicy } from '../station.js';
import { PeerType, commandKey, decode, encodeDiscovery, isStopCommand, isSystemOpMode } from '../wire.js';
import { ControlCodec, type ControlBody, type ControlCommand } from './control.js';

export interface RelayOptions {
  clock: Clock;
  station: string;
  team: string | null;
  /** Client side: this relay's socket on the hub's network. */
  hubTransport: Transport;
  /** Access point side: owns 192.168.43.1:20884 for the team's Driver Station. */
  apTransport: Transport;
  /** The wired robot-control switch. */
  controlTransport: Transport;
  openarena: Endpoint;
  key: Uint8Array;
  /** The team Driver Station's pinned address on the relay's access point. */
  dsAddress: string;
  timing?: Partial<FtcDsTiming>;
  match?: Partial<MatchTiming>;
  policy?: Partial<StationPolicy>;
  controlStartSeq?: number;
}

const DS_HEARTBEAT_FRESH_MS = 250;
const REPORT_EVERY_MS = 100;

export class RelayNode {
  readonly runner: StationRunner;
  readonly link: RcLink;
  readonly codec: ControlCodec;
  private readonly clock: Clock;
  private readonly ap: Transport;
  private readonly control: Transport;
  private readonly openarena: Endpoint;
  private readonly dsAddress: string;
  private readonly timing: { openArenaWatchdogMs: number; driverStationSilenceMs: number };
  private dsEndpoint: Endpoint | null = null;
  private lastDsRxAt: number | null = null;
  private lastDsHeartbeatAt = Number.NEGATIVE_INFINITY;
  private dsSeenThisMatch = false;
  private lastOpenArenaHbAt: number | null = null;
  private openArenaWatchdogFired = false;
  private dsWatchdogFired = false;
  private lastReportAt = Number.NEGATIVE_INFINITY;
  private readonly seenDsStops = new Set<string>();
  private readonly seenDsInits = new Set<string>();
  private readonly doneCommands = new Set<number>();
  /** The id of the latest Stop All or disable this relay ran. */
  private lastStopCommandId = 0;
  readonly drops: Record<GateRule, number> = {
    stopNeverGated: 0,
    A3systemInit: 0,
    latch: 0,
    initDuringPlay: 0,
    runOutsideWindow: 0,
    silent: 0,
    forward: 0,
  };
  readonly counters = { forwardedToRc: 0, forwardedToDs: 0, teamStops: 0, rejectedDs: 0, gamepadsDropped: 0 };

  constructor(opts: RelayOptions) {
    this.clock = opts.clock;
    this.ap = opts.apTransport;
    this.control = opts.controlTransport;
    this.openarena = opts.openarena;
    this.dsAddress = opts.dsAddress;
    this.codec = new ControlCodec(opts.key, `relay:${opts.station}`, opts.controlStartSeq ?? 0);
    const base = { openArenaWatchdogMs: 300, driverStationSilenceMs: 500, ...opts.timing };
    this.timing = { openArenaWatchdogMs: base.openArenaWatchdogMs, driverStationSilenceMs: base.driverStationSilenceMs };
    if (this.ap.local.address !== CONTROL_HUB_ADDRESS || this.ap.local.port !== ROBOCOL_UDP_PORT) {
      throw new Error(`The relay's access point side must own ${CONTROL_HUB_ADDRESS}:${ROBOCOL_UDP_PORT}.`);
    }
    this.link = new RcLink({
      transport: opts.hubTransport,
      clock: opts.clock,
      ...(opts.timing ? { timing: opts.timing } : {}),
      dsHeartbeatRecent: () => this.clock.now() - this.lastDsHeartbeatAt < DS_HEARTBEAT_FRESH_MS,
    });
    this.runner = new StationRunner({
      link: this.link,
      clock: opts.clock,
      station: {
        station: opts.station,
        team: opts.team,
        mode: 'R',
        ...(opts.timing ? { timing: opts.timing } : {}),
        ...(opts.match ? { match: opts.match } : {}),
        ...(opts.policy ? { policy: opts.policy } : {}),
      },
      log: (event) => this.sendLog(event),
      onAlarm: (says) => this.sendControl({ k: 'alarm', says }),
    });
    // Robot Controller to team Driver Station: everything the link did not consume.
    this.link.onUnconsumed((buf) => {
      if (!this.dsEndpoint) return;
      this.ap.send(buf, this.dsEndpoint);
      this.counters.forwardedToDs += 1;
    });
    this.ap.onMessage((buf, from) => this.onDs(buf, from));
    this.control.onMessage((buf, from) => this.onControl(buf, from));
  }

  start(): void {
    this.link.start();
  }

  private sendControl(body: ControlBody): void {
    this.control.send(this.codec.encode(body), this.openarena);
  }

  private sendLog(event: RobotLogEvent): void {
    this.sendControl({ k: 'log', event });
  }

  // -------------------------------------------------------------------------
  // Team Driver Station side
  // -------------------------------------------------------------------------

  private onDs(buf: Uint8Array, from: Endpoint): void {
    const now = this.clock.now();
    const d = decode(buf);
    if (from.address !== this.dsAddress) {
      // Only the pinned Driver Station may use this relay.
      if (d.ok && d.msg.kind === 'discovery') {
        this.counters.rejectedDs += 1;
        this.ap.send(encodeDiscovery({ seq: d.msg.seq, peerType: PeerType.RejectedOtherDs }), { address: from.address, port: ROBOCOL_UDP_PORT });
        this.sendControl({ k: 'alarm', says: `A second Driver Station tried to join station ${this.runner.state.station}. It was refused.` });
      }
      return;
    }
    this.dsEndpoint = { address: from.address, port: ROBOCOL_UDP_PORT };
    this.lastDsRxAt = now;
    if (this.runner.state.loaded) this.dsSeenThisMatch = true;
    if (!d.ok) {
      // A packet the relay cannot read is forwarded unchanged.
      this.toRc(buf);
      return;
    }
    const msg = d.msg;
    switch (msg.kind) {
      case 'discovery':
        // The relay is the team Driver Station's Robot Controller.
        this.ap.send(encodeDiscovery({ seq: msg.seq, peerType: PeerType.Peer, ...(this.link.peerSdk ? { sdk: this.link.peerSdk } : {}) }), this.dsEndpoint);
        return;
      case 'heartbeat':
        this.lastDsHeartbeatAt = now;
        this.toRc(buf);
        return;
      case 'command': {
        if (msg.ack) return this.toRc(buf);
        if (isStopCommand(msg)) {
          // R1: forwarded first, at once, unchanged; then classified (first copy only).
          this.link.forwardStop(buf);
          this.counters.forwardedToRc += 1;
          const key = commandKey(msg.name, msg.timestampNs);
          if (!this.seenDsStops.has(key)) {
            this.seenDsStops.add(key);
            this.counters.teamStops += 1;
            this.runner.dispatch({ t: 'teamStop', now });
          }
          return;
        }
        const g = gateDsCommand(this.runner.state, { name: msg.name, extra: msg.extra }, now);
        if (!g.forward) {
          this.drops[g.rule] += 1;
          return;
        }
        this.toRc(buf);
        const key = commandKey(msg.name, msg.timestampNs);
        if (msg.name === 'CMD_INIT_OP_MODE' && msg.extra !== null && !isSystemOpMode(msg.extra) && !this.seenDsInits.has(key)) {
          this.seenDsInits.add(key);
          this.runner.dispatch({ t: 'dsInitForwarded', now, name: msg.extra });
          if (periodAt(this.runner.state, now) === 'beforeGo') this.runner.noteAutoOpMode(msg.extra);
        }
        return;
      }
      case 'gamepad': {
        const g = gateDsGamepad(this.runner.state);
        if (!g.forward) {
          this.counters.gamepadsDropped += 1;
          this.drops[g.rule] += 1;
          return;
        }
        this.toRc(buf);
        return;
      }
      default:
        this.toRc(buf);
    }
  }

  private toRc(buf: Uint8Array): void {
    this.link.forward(buf);
    this.counters.forwardedToRc += 1;
  }

  // -------------------------------------------------------------------------
  // OpenArena control channel
  // -------------------------------------------------------------------------

  private onControl(buf: Uint8Array, from: Endpoint): void {
    if (from.address !== this.openarena.address) return;
    const got = this.codec.decode(buf);
    if (!got || got.from !== 'openarena') return;
    const now = this.clock.now();
    const body = got.body;
    if (body.k === 'hb') {
      this.lastOpenArenaHbAt = now;
      this.openArenaWatchdogFired = false;
      return;
    }
    if (body.k !== 'cmd') return;
    this.sendControl({ k: 'ack', id: body.id });
    if (this.doneCommands.has(body.id)) return;
    this.doneCommands.add(body.id);
    // A late copy of a command OpenArena sent before the last Stop All or
    // disable never runs after it, so it cannot undo that stop.
    if (body.cmd.c !== 'stopAll' && body.cmd.c !== 'disable' && body.id < this.lastStopCommandId) return;
    if (body.cmd.c === 'stopAll' || body.cmd.c === 'disable') this.lastStopCommandId = Math.max(this.lastStopCommandId, body.id);
    this.runCommand(body.cmd, now);
  }

  private runCommand(cmd: ControlCommand, now: number): void {
    switch (cmd.c) {
      case 'stopAll':
        this.runner.dispatch({ t: 'stopAll', now, byRole: cmd.byRole });
        return;
      case 'disable':
        this.runner.dispatch({ t: 'disable', now, byRole: cmd.byRole });
        return;
      case 'newMatch':
        // Refused while the current match is in play; the runner raises the alarm with the reason.
        if (newMatchRefusal(this.runner.state)) {
          this.runner.dispatch({ t: 'newMatch', now, matchKey: cmd.matchKey });
          return;
        }
        this.link.newMatch();
        this.dsSeenThisMatch = false;
        this.dsWatchdogFired = false;
        this.openArenaWatchdogFired = false;
        this.seenDsInits.clear();
        this.runner.dispatch({
          t: 'newMatch',
          now,
          matchKey: cmd.matchKey,
          ...(cmd.autoOpMode !== undefined ? { autoOpMode: cmd.autoOpMode } : {}),
          ...(cmd.teleopOpMode !== undefined ? { teleopOpMode: cmd.teleopOpMode } : {}),
        });
        return;
      case 'setOpModes':
        this.runner.dispatch({
          t: 'setOpModes',
          ...(cmd.autoOpMode !== undefined ? { autoOpMode: cmd.autoOpMode } : {}),
          ...(cmd.teleopOpMode !== undefined ? { teleopOpMode: cmd.teleopOpMode } : {}),
        });
        return;
      case 'onField':
        this.runner.dispatch({ t: 'onFieldTap', now });
        return;
      case 'go':
        this.runner.dispatch({ t: 'go', now });
    }
  }

  /** One loop for forwarding, gates, heartbeats, discovery, and watchdogs. Call every 10 ms. */
  tick(): void {
    const now = this.clock.now();
    this.runner.tick();
    const s = this.runner.state;

    // R13 (PROPOSED): OpenArena's heartbeat missing for 300 ms.
    if (this.lastOpenArenaHbAt !== null && !this.openArenaWatchdogFired && now - this.lastOpenArenaHbAt > this.timing.openArenaWatchdogMs) {
      this.openArenaWatchdogFired = true;
      this.runner.dispatch({ t: 'watchdog', now, kind: 'openarena' });
    }

    // R14 (PROPOSED; latch scope not decided, match latch recommended): the team's Driver Station silent in a match.
    const p = periodAt(s, now);
    const inPlay = p === 'auto' || p === 'autoEndWindow' || p === 'transition' || p === 'teleop';
    if (inPlay && this.dsSeenThisMatch && !this.dsWatchdogFired && this.lastDsRxAt !== null && now - this.lastDsRxAt > this.timing.driverStationSilenceMs) {
      this.dsWatchdogFired = true;
      this.runner.dispatch({ t: 'watchdog', now, kind: 'ds' });
    }

    if (now - this.lastReportAt >= REPORT_EVERY_MS) {
      this.lastReportAt = now;
      this.sendControl({ k: 'report', view: this.view() });
    }
  }

  view(): StationView {
    return this.runner.view();
  }
}
