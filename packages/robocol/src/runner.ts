/**
 * Binds one station's stop state machine to its Robocol link: runs the
 * reducer's actions on the link, feeds link events back in, and logs every
 * robot action. Used by Mode D directly and by each Mode R relay.
 */

import type { DeskRobotLink } from '@openarena/event-log';
import type { Clock } from './io.js';
import { autoTransitionFor, selectableOpModes, type CommandHandle, type LinkEvent, type LinkState, type RcLink } from './link.js';
import type { RobotLogEvent, RobotLogSink } from './log.js';
import {
  createStation,
  periodAt,
  reduceStation,
  stationSays,
  type StationAction,
  type StationConfig,
  type StationEvent,
  type StationState,
} from './station.js';
import { Cmd, ROBOT_STATE_NAMES, STOP_OPMODE } from './wire.js';

/** Everything a field lead tile shows for one station. Plain JSON. */
export interface StationView {
  station: string;
  team: string | null;
  mode: 'R' | 'D';
  link: LinkState;
  linkFreshness: 'fresh' | 'stale' | 'lost' | 'never';
  rttMs: number | null;
  robotState: string | null;
  opMode: { name: string; state: 'init' | 'running' | 'stopped' } | null;
  period: string;
  matchKey: string | null;
  onField: boolean;
  autoOpMode: string | null;
  teleopOpMode: string | null;
  latch: 'none' | 'untilTeleop' | 'match';
  latchCause: string | null;
  enabled: boolean;
  stopReceived: boolean;
  opModeEnded: boolean;
  silent: boolean;
  cue: string | null;
  /** The "says why" lines, most important first. Never empty. */
  says: string[];
  opModes: string[];
  lastAlarm: string | null;
}

interface Tracked {
  handle: CommandHandle;
  command: 'init' | 'run' | 'stop';
  opModeName: string;
  why: string;
  acked: boolean;
}

export function linkLogState(state: LinkState): DeskRobotLink['state'] {
  switch (state) {
    case 'paired':
      return 'linked';
    case 'silent':
    case 'halted':
      return 'lost';
    case 'rejected':
    case 'versionMismatch':
      return 'refused';
    default:
      return 'notLinked';
  }
}

export function linkSays(link: RcLink): string | null {
  switch (link.state) {
    case 'idle':
      return 'Robot control has not started for this robot.';
    case 'pairing':
      return 'Looking for the Robot Controller. Check that this computer is on the robot\'s network.';
    case 'rejected':
      return 'NOT under OpenArena control: another Driver Station holds this robot.';
    case 'versionMismatch':
      return `Version refused: Robocol ${link.peerVersion ?? 'unknown'}. OpenArena supports Robocol 124 (SDK 12.0) only.`;
    case 'silent':
      return 'OpenArena is silent toward this robot. The FTC software stops it within about 2 s.';
    case 'halted':
      return 'This link stopped sending for good (bench B1 probe).';
    default: {
      const f = link.freshness();
      if (f === 'lost') return 'Link lost: nothing from the Robot Controller for 2 s.';
      if (f === 'stale') return 'Link stale: nothing from the Robot Controller for half a second.';
      return null;
    }
  }
}

export interface RunnerOptions {
  link: RcLink;
  clock: Clock;
  station: StationConfig;
  log: RobotLogSink;
  onAlarm?: (says: string) => void;
}

export class StationRunner {
  state: StationState;
  readonly link: RcLink;
  readonly alarms: Array<{ at: number; says: string }> = [];
  private readonly clock: Clock;
  private readonly log: RobotLogSink;
  private readonly onAlarm: (says: string) => void;
  private tracked: Array<Tracked & { sentAt: number }> = [];
  private readonly stopKeys = new Set<string>();
  private lastLoggedLink: DeskRobotLink['state'] | null = null;

  constructor(opts: RunnerOptions) {
    this.link = opts.link;
    this.clock = opts.clock;
    this.log = opts.log;
    this.onAlarm = opts.onAlarm ?? (() => undefined);
    this.state = createStation(opts.station);
    this.link.on((e) => this.onLink(e));
  }

  private emitLog(event: RobotLogEvent): void {
    this.log(event);
  }

  dispatch(ev: StationEvent): void {
    const r = reduceStation(this.state, ev);
    this.state = r.state;
    for (const a of r.actions) this.exec(a);
  }

  private alarm(says: string): void {
    this.alarms.push({ at: this.clock.now(), says });
    if (this.alarms.length > 50) this.alarms.shift();
    this.onAlarm(says);
  }

  private exec(a: StationAction): void {
    switch (a.a) {
      case 'flushQueue':
        this.link.flushQueue();
        return;
      case 'sendStop': {
        const h = this.link.stop();
        if ('refused' in h) {
          this.alarm(`STOP could not be sent: ${h.refused}`);
          return;
        }
        this.stopKeys.add(h.key);
        this.track(h, 'stop', STOP_OPMODE, a.origin);
        return;
      }
      case 'sendInit':
      case 'sendRun': {
        const h = this.link.sendCommand(a.a === 'sendInit' ? Cmd.InitOpMode : Cmd.RunOpMode, a.name);
        if ('refused' in h) {
          this.alarm(`${a.a === 'sendInit' ? 'INIT' : 'START'} of ${a.name} was not sent: ${h.refused}`);
          return;
        }
        this.track(h, a.a === 'sendInit' ? 'init' : 'run', a.name, a.why);
        return;
      }
      case 'goSilent':
        this.link.goSilent(`Escalation: ${a.why}.`);
        return;
      case 'alarm':
        this.alarm(a.says);
        return;
      case 'log':
        this.emitLog(a.event);
    }
  }

  private track(handle: CommandHandle, command: Tracked['command'], opModeName: string, why: string): void {
    this.tracked.push({ handle, command, opModeName, why, acked: false, sentAt: this.clock.now() });
  }

  private resolve(t: Tracked & { sentAt: number }, notifyAt: number | null): void {
    this.tracked = this.tracked.filter((x) => x !== t);
    this.emitLog({
      type: 'desk.robot.ftc.command',
      data: {
        matchKey: this.state.matchKey,
        station: this.state.station,
        team: this.state.team,
        command: t.command,
        opModeName: t.opModeName,
        acked: t.acked,
        notifyMs: notifyAt === null ? null : Math.round(notifyAt - t.sentAt),
        why: t.why,
      },
    });
  }

  private onLink(e: LinkEvent): void {
    const now = this.clock.now();
    switch (e.t) {
      case 'state': {
        const mapped = linkLogState(e.state);
        if (mapped !== this.lastLoggedLink) {
          this.lastLoggedLink = mapped;
          this.emitLog({ type: 'desk.robot.link', data: { station: this.state.station, team: this.state.team, state: mapped } });
        }
        if (e.state === 'rejected') this.alarm(e.why);
        this.dispatch({ t: 'link', now, ready: this.link.ready });
        return;
      }
      case 'ready':
        this.dispatch({ t: 'link', now, ready: e.ready });
        return;
      case 'notify': {
        this.dispatch({ t: 'rcNotify', now, kind: e.kind, name: e.name });
        const state = e.name === STOP_OPMODE ? 'stopped' : e.kind === 'init' ? 'init' : 'running';
        this.emitLog({ type: 'desk.robot.ftc.state', data: { station: this.state.station, team: this.state.team, opModeName: e.name, state } });
        if (e.name === STOP_OPMODE) {
          // Every STOP in flight resolves on the first notify that names the stop OpMode.
          if (e.kind === 'init') for (const x of this.tracked.filter((y) => y.command === 'stop')) this.resolve(x, now);
        } else {
          const t = this.tracked.find((x) => x.command === e.kind && x.opModeName === e.name);
          if (t) this.resolve(t, now);
        }
        return;
      }
      case 'robotState': {
        this.dispatch({ t: 'robotState', now, state: e.state });
        const op = this.state.opMode;
        this.emitLog({
          type: 'desk.robot.ftc.state',
          data: {
            station: this.state.station,
            team: this.state.team,
            opModeName: op?.name ?? '',
            state: op ? op.state : 'unknown',
            robotState: ROBOT_STATE_NAMES[e.state] ?? String(e.state),
          },
        });
        return;
      }
      case 'opModeList': {
        const auto = this.state.autoOpMode;
        const next = autoTransitionFor(e.list, auto);
        if (next && !this.state.teleopOpMode) this.dispatch({ t: 'setOpModes', teleopOpMode: next });
        return;
      }
      case 'ack': {
        const t = this.tracked.find((x) => x.handle.key === e.handle.key);
        if (t) t.acked = true;
        if (this.stopKeys.has(e.handle.key)) {
          this.stopKeys.delete(e.handle.key);
          this.dispatch({ t: 'stopAcked', now });
        }
        return;
      }
      case 'held':
        this.dispatch({ t: 'linkHeld', now, why: e.why });
        return;
      case 'gaveUp': {
        const t = this.tracked.find((x) => x.handle.key === e.handle.key);
        if (t) this.resolve(t, null);
        this.alarm(`The robot did not acknowledge ${e.handle.extra || e.handle.name}.`);
        return;
      }
      case 'versionRefused':
        this.alarm(linkSays(this.link) ?? 'Version refused.');
        return;
      case 'takeoverGuard':
        this.alarm('Bench B1 probe: the robot answered as a free seat, so the probe stopped sending.');
    }
  }

  /** Runs the link and the station's timers. Call every 10 ms. */
  tick(): void {
    this.link.tick();
    const now = this.clock.now();
    this.dispatch({ t: 'tick', now });
    for (const t of [...this.tracked]) {
      if (now - t.sentAt >= this.state.timing.stopNotifyEscalateMs) this.resolve(t, null);
    }
  }

  /** When the robot's AUTO OpMode is known, its TeleOp comes from the list's autoTransition. */
  noteAutoOpMode(name: string): void {
    const list = this.link.opModeList ?? [];
    const next = autoTransitionFor(list, name);
    this.dispatch({ t: 'setOpModes', autoOpMode: name, ...(next && !this.state.teleopOpMode ? { teleopOpMode: next } : {}) });
  }

  view(): StationView {
    const s = this.state;
    const now = this.clock.now();
    const says: string[] = [];
    const l = linkSays(this.link);
    if (l) says.push(l);
    says.push(stationSays(s, now));
    const enabled = s.opMode !== null && s.opMode.name !== STOP_OPMODE && s.opMode.state === 'running' && s.latch === 'none' && !s.silent;
    return {
      station: s.station,
      team: s.team,
      mode: s.mode,
      link: this.link.state,
      linkFreshness: this.link.freshness(),
      rttMs: this.link.rttMs === null ? null : Math.round(this.link.rttMs),
      robotState: this.link.robotState === null ? null : (ROBOT_STATE_NAMES[this.link.robotState] ?? String(this.link.robotState)),
      opMode: s.opMode,
      period: periodAt(s, now),
      matchKey: s.matchKey,
      onField: s.onField,
      autoOpMode: s.autoOpMode,
      teleopOpMode: s.teleopOpMode,
      latch: s.latch,
      latchCause: s.latchCause,
      enabled,
      stopReceived: s.stopReceived,
      opModeEnded: s.opModeEnded,
      silent: s.silent,
      cue: s.cue,
      says,
      opModes: selectableOpModes(this.link.opModeList ?? []).map((o) => o.name),
      lastAlarm: s.lastAlarm ?? this.alarms[this.alarms.length - 1]?.says ?? null,
    };
  }
}
