/**
 * A deterministic Mode D world: a fake clock, an in-memory hub network, a
 * fake Robot Controller, and a Mode D controller. Tests and the in-app
 * simulator drive it with `run(ms)`.
 */

import { CONTROL_HUB_ADDRESS, ROBOCOL_UDP_PORT, type FtcDsTiming } from '@openarena/domain';
import { FakeClock } from '../io.js';
import { MemoryLog, type RobotLogSink } from '../log.js';
import { ModeDController } from '../modeD.js';
import type { MatchTiming, StationPolicy } from '../station.js';
import { SimNet } from './bus.js';
import { FakeRc, type FakeRcOptions } from './fakeRc.js';

export const OPENARENA_HUB_ADDRESS = '192.168.43.5';

export interface ModeDWorldOptions {
  station?: string;
  team?: string | null;
  rc?: Partial<Omit<FakeRcOptions, 'transport' | 'clock'>>;
  timing?: Partial<FtcDsTiming>;
  match?: Partial<MatchTiming>;
  policy?: Partial<StationPolicy>;
  stepMs?: number;
  latencyMs?: number;
  testOnlyNoFlush?: boolean;
  /** The IANA time zone the Driver Station heartbeat carries; absent: UTC. */
  timeZone?: string;
  /** Also sends every robot log event here (the in-app simulator logs to the event log). */
  onLog?: RobotLogSink;
  onAlarm?: (says: string) => void;
}

export class ModeDWorld {
  readonly clock = new FakeClock();
  readonly net: SimNet;
  readonly rc: FakeRc;
  readonly ds: ModeDController;
  readonly log = new MemoryLog();
  stepMs: number;
  private stalled = false;

  constructor(opts: ModeDWorldOptions = {}) {
    this.net = new SimNet(this.clock, 'hub', opts.latencyMs ?? 1);
    this.stepMs = opts.stepMs ?? 2;
    this.rc = new FakeRc({ transport: this.net.endpoint(CONTROL_HUB_ADDRESS, ROBOCOL_UDP_PORT), clock: this.clock, ...opts.rc });
    this.ds = new ModeDController({
      transport: this.net.endpoint(OPENARENA_HUB_ADDRESS, ROBOCOL_UDP_PORT),
      clock: this.clock,
      station: opts.station ?? 'S1',
      team: opts.team === undefined ? '1001' : opts.team,
      log: opts.onLog
        ? (e) => {
            this.log.sink(e);
            opts.onLog!(e);
          }
        : this.log.sink,
      ...(opts.onAlarm ? { onAlarm: opts.onAlarm } : {}),
      ...(opts.timing ? { timing: opts.timing } : {}),
      ...(opts.match ? { match: opts.match } : {}),
      ...(opts.policy ? { policy: opts.policy } : {}),
      ...(opts.testOnlyNoFlush ? { testOnlyNoFlush: true } : {}),
      ...(opts.timeZone ? { timeZone: opts.timeZone } : {}),
    });
  }

  /** A stalled or crashed OpenArena: its timers stop and it reads nothing until it resumes. */
  get openArenaStalled(): boolean {
    return this.stalled;
  }

  set openArenaStalled(on: boolean) {
    this.stalled = on;
    if (on) this.net.pause(OPENARENA_HUB_ADDRESS);
    else this.net.resume(OPENARENA_HUB_ADDRESS);
  }

  step(): void {
    this.clock.advance(this.stepMs);
    this.net.tick();
    this.rc.tick();
    if (!this.stalled) this.ds.tick();
    this.net.tick();
  }

  run(ms: number): void {
    const end = this.clock.now() + ms;
    while (this.clock.now() < end) this.step();
  }

  /** Runs until `pred` holds, or fails after `maxMs`. */
  until(pred: () => boolean, maxMs = 5000): number {
    const start = this.clock.now();
    while (!pred()) {
      if (this.clock.now() - start > maxMs) throw new Error(`Condition not met within ${maxMs} ms.`);
      this.step();
    }
    return this.clock.now() - start;
  }

  /** Pairs, loads a match, taps on field, and INITs the AUTO OpMode. */
  ready(matchKey = 'Q1', auto = 'Auto Near'): void {
    this.ds.start();
    this.until(() => this.ds.link.ready);
    this.ds.newMatch(matchKey);
    this.ds.onFieldTap();
    this.ds.initAuto(auto);
    this.until(() => this.rc.active.name === auto && this.ds.runner.state.opMode?.name === auto);
  }

  /** Milliseconds since this station's AUTO START. */
  matchTime(): number {
    const start = this.ds.runner.state.autoStartMs;
    return start === null ? Number.NaN : this.clock.now() - start;
  }

  /** Runs to `ms` after AUTO START. */
  runToMatchTime(ms: number): void {
    const start = this.ds.runner.state.autoStartMs;
    if (start === null) throw new Error('No AUTO START yet.');
    this.run(start + ms - this.clock.now());
  }
}
