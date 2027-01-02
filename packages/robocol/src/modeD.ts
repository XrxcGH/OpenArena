/**
 * Mode D: the OpenArena laptop is one team's Driver Station, and its STOP
 * control is that team's STOP. EXPERIMENTAL and UNVERIFIED.
 *
 * A single team only, never multi-team. The
 * team's own Driver Station is off and has forgotten the hub network.
 * OpenArena never originates an INIT without this match's on-field tap.
 */

import type { StopVia } from '@openarena/event-log';
import type { FtcDsTiming } from '@openarena/domain';
import type { Clock, Transport } from './io.js';
import { RcLink } from './link.js';
import type { RobotLogSink } from './log.js';
import { StationRunner, type StationView } from './runner.js';
import { HubStatusTracker, type HubStatusView } from './status.js';
import { newMatchRefusal, type MatchTiming, type StationPolicy } from './station.js';

export const MODE_D_TEST2_NOTE =
  'Mode D has no relay: if OpenArena crashes or loses power, only the FTC software\'s 2 s silence stop applies, which is slower than the 1 s safety test 2 limit. Use Mode D on the bench and in robot control test only.';

export interface ModeDOptions {
  transport: Transport;
  clock: Clock;
  station: string;
  team: string | null;
  log: RobotLogSink;
  timing?: Partial<FtcDsTiming>;
  match?: Partial<MatchTiming>;
  policy?: Partial<StationPolicy>;
  timeZone?: string;
  onAlarm?: (says: string) => void;
  /** TEST ONLY: see `LinkOptions.testOnlyNoFlush`. */
  testOnlyNoFlush?: boolean;
}

export class ModeDController {
  readonly runner: StationRunner;
  readonly link: RcLink;
  /** Display only: the hub status panel's read-out of this link. Built after the runner, so the runner hears every link event first. */
  readonly status: HubStatusTracker;
  private readonly clock: Clock;
  private readonly log: RobotLogSink;

  constructor(opts: ModeDOptions) {
    this.clock = opts.clock;
    this.log = opts.log;
    this.link = new RcLink({
      transport: opts.transport,
      clock: opts.clock,
      ...(opts.timing ? { timing: opts.timing } : {}),
      ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
      ...(opts.testOnlyNoFlush ? { testOnlyNoFlush: true } : {}),
    });
    this.runner = new StationRunner({
      link: this.link,
      clock: opts.clock,
      station: { station: opts.station, team: opts.team, mode: 'D', ...(opts.timing ? { timing: opts.timing } : {}), ...(opts.match ? { match: opts.match } : {}), ...(opts.policy ? { policy: opts.policy } : {}) },
      log: opts.log,
      ...(opts.onAlarm ? { onAlarm: opts.onAlarm } : {}),
    });
    this.status = new HubStatusTracker({ link: this.link, clock: opts.clock, station: opts.station, team: opts.team, log: opts.log });
  }

  /** Mode D runs exactly one team. */
  addStation(): never {
    throw new Error('Mode D runs one team only. Use Mode R, with a relay per robot, for more than one team.');
  }

  start(): void {
    this.link.start();
  }

  private now(): number {
    return this.clock.now();
  }

  /**
   * Loads a new match. Refused (with the reason, also raised as an alarm)
   * while the current match is still in play, so the old match's 0:00 STOP
   * is never dropped. Returns the refusal, or null when the match loaded.
   */
  newMatch(matchKey: string, opModes: { autoOpMode?: string | null; teleopOpMode?: string | null } = {}): string | null {
    const refusal = newMatchRefusal(this.runner.state);
    if (refusal) {
      this.runner.dispatch({ t: 'newMatch', now: this.now(), matchKey, ...opModes });
      return refusal;
    }
    this.link.newMatch();
    this.runner.dispatch({ t: 'newMatch', now: this.now(), matchKey, ...opModes });
    return null;
  }

  onFieldTap(): void {
    this.runner.dispatch({ t: 'onFieldTap', now: this.now() });
  }

  /** The operator INITs the AUTO OpMode before GO (needs this match's on-field tap). */
  initAuto(name: string): void {
    this.runner.noteAutoOpMode(name);
    this.runner.dispatch({ t: 'openArenaInit', now: this.now(), name });
  }

  /** The team's INIT: the laptop's INIT control, under the same gates as a Driver Station INIT in Mode R. */
  teamInit(name: string): void {
    this.runner.dispatch({ t: 'teamInit', now: this.now(), name });
  }

  setTeleop(name: string): void {
    this.runner.dispatch({ t: 'setOpModes', teleopOpMode: name });
  }

  go(): void {
    this.runner.dispatch({ t: 'go', now: this.now() });
  }

  /** The emergency banner is up: the robot stops. Called again while it is up, for an OpMode that the robot reports late. */
  emergency(): void {
    this.runner.dispatch({ t: 'emergency', now: this.now() });
  }

  /** The team's STOP: the laptop's STOP control. Sent at once, never gated. */
  teamStop(): void {
    this.runner.dispatch({ t: 'teamStop', now: this.now() });
  }

  stopAll(byRole: string, matchKey: string | null = this.runner.state.matchKey, via?: StopVia): void {
    this.runner.dispatch({ t: 'stopAll', now: this.now(), byRole });
    this.log({ type: 'desk.robot.stopAll', data: { matchKey, byRole, ...(via ? { via } : {}) } });
  }

  /** The robot's match was stopped or ended early: as Stop All for this robot, without its log line. */
  stopMatch(byRole: string): void {
    this.runner.dispatch({ t: 'matchStopped', now: this.now(), byRole });
  }

  disable(byRole: string): void {
    this.runner.dispatch({ t: 'disable', now: this.now(), byRole });
  }

  tick(): void {
    this.runner.tick();
    this.status.tick();
  }

  /** The hub status panel's view. Display only. */
  hubView(): HubStatusView {
    return this.status.view();
  }

  view(): StationView {
    return this.runner.view();
  }
}
