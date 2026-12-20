/**
 * A deterministic Mode R world: OpenArena's coordinator on a wired control
 * network, and per station a relay with its own hub network (fake Robot
 * Controller) and access point network (fake team Driver Station).
 */

import { CONTROL_HUB_ADDRESS, ROBOCOL_UDP_PORT, type FtcDsTiming } from '@openarena/domain';
import { FakeClock } from '../io.js';
import { MemoryLog } from '../log.js';
import { FieldCoordinator } from '../relay/coordinator.js';
import { RelayNode } from '../relay/relayNode.js';
import type { MatchTiming, StationPolicy } from '../station.js';
import { SimNet } from './bus.js';
import { FakeDs, type TimerStopForm } from './fakeDs.js';
import { FakeRc, type FakeRcOptions } from './fakeRc.js';

export const RELAY_HUB_ADDRESS = '192.168.43.50';
export const TEAM_DS_ADDRESS = '192.168.43.20';
export const OPENARENA_CONTROL = { address: '10.20.0.1', port: 5810 };
export const CONTROL_PORT = 5811;

export interface RelayStation {
  station: string;
  team: string;
  hub: SimNet;
  ap: SimNet;
  rc: FakeRc;
  ds: FakeDs;
  relay: RelayNode;
}

export interface RelayWorldOptions {
  stations?: Array<{ station: string; team: string }>;
  rc?: Partial<Omit<FakeRcOptions, 'transport' | 'clock'>>;
  timing?: Partial<FtcDsTiming>;
  match?: Partial<MatchTiming>;
  policy?: Partial<StationPolicy>;
  timerStopForm?: TimerStopForm;
  stepMs?: number;
}

export const TEST_CONTROL_KEY = new TextEncoder().encode('openarena-sim-control-key-0001');

export class RelayWorld {
  readonly clock = new FakeClock();
  readonly wired: SimNet;
  readonly stations: RelayStation[] = [];
  readonly coordinator: FieldCoordinator;
  readonly log = new MemoryLog();
  readonly alarms: Array<{ station: string; says: string }> = [];
  stepMs: number;
  /** Stations whose relay loop is blocked (a hung relay sends and reads nothing). */
  readonly relayHung = new Set<string>();
  /** Stations whose team Driver Station is switched off. */
  readonly dsOff = new Set<string>();

  constructor(opts: RelayWorldOptions = {}) {
    this.stepMs = opts.stepMs ?? 2;
    this.wired = new SimNet(this.clock, 'wired', 1);
    const list = opts.stations ?? [{ station: 'R1', team: '2001' }];
    const relays = list.map((s, i) => ({ station: s.station, team: s.team, endpoint: { address: `10.20.0.${11 + i}`, port: CONTROL_PORT } }));
    this.coordinator = new FieldCoordinator({
      clock: this.clock,
      transport: this.wired.endpoint(OPENARENA_CONTROL.address, OPENARENA_CONTROL.port),
      key: TEST_CONTROL_KEY,
      relays,
      log: this.log.sink,
      onAlarm: (station, says) => this.alarms.push({ station, says }),
    });
    list.forEach((s, i) => {
      const hub = new SimNet(this.clock, `hub-${s.station}`, 1);
      const ap = new SimNet(this.clock, `ap-${s.station}`, 1);
      const rc = new FakeRc({ transport: hub.endpoint(CONTROL_HUB_ADDRESS, ROBOCOL_UDP_PORT), clock: this.clock, ...opts.rc });
      const ds = new FakeDs({ transport: ap.endpoint(TEAM_DS_ADDRESS, ROBOCOL_UDP_PORT), clock: this.clock, ...(opts.timerStopForm ? { timerStopForm: opts.timerStopForm } : {}) });
      const relay = new RelayNode({
        clock: this.clock,
        station: s.station,
        team: s.team,
        hubTransport: hub.endpoint(RELAY_HUB_ADDRESS, ROBOCOL_UDP_PORT),
        apTransport: ap.endpoint(CONTROL_HUB_ADDRESS, ROBOCOL_UDP_PORT),
        controlTransport: this.wired.endpoint(relays[i]!.endpoint.address, CONTROL_PORT),
        openarena: OPENARENA_CONTROL,
        key: TEST_CONTROL_KEY,
        dsAddress: TEAM_DS_ADDRESS,
        ...(opts.timing ? { timing: opts.timing } : {}),
        ...(opts.match ? { match: opts.match } : {}),
        ...(opts.policy ? { policy: opts.policy } : {}),
      });
      this.stations.push({ station: s.station, team: s.team, hub, ap, rc, ds, relay });
    });
  }

  at(station: string): RelayStation {
    const s = this.stations.find((x) => x.station === station);
    if (!s) throw new Error(`No station ${station}.`);
    return s;
  }

  hangRelay(station: string, on: boolean): void {
    const s = this.at(station);
    if (on) {
      this.relayHung.add(station);
      s.hub.pause(RELAY_HUB_ADDRESS);
      s.ap.pause(CONTROL_HUB_ADDRESS);
    } else {
      this.relayHung.delete(station);
      s.hub.resume(RELAY_HUB_ADDRESS);
      s.ap.resume(CONTROL_HUB_ADDRESS);
    }
  }

  step(): void {
    this.clock.advance(this.stepMs);
    const nets = [this.wired, ...this.stations.flatMap((s) => [s.hub, s.ap])];
    for (const n of nets) n.tick();
    for (const s of this.stations) {
      s.rc.tick();
      if (!this.dsOff.has(s.station)) s.ds.tick();
      if (!this.relayHung.has(s.station)) s.relay.tick();
    }
    this.coordinator.tick();
    for (const n of nets) n.tick();
  }

  run(ms: number): void {
    const end = this.clock.now() + ms;
    while (this.clock.now() < end) this.step();
  }

  until(pred: () => boolean, maxMs = 5000): number {
    const start = this.clock.now();
    while (!pred()) {
      if (this.clock.now() - start > maxMs) throw new Error(`Condition not met within ${maxMs} ms.`);
      this.step();
    }
    return this.clock.now() - start;
  }

  /** Starts every relay, pairs both sides, loads a match, taps on field, and has each team INIT its AUTO. */
  ready(matchKey = 'Q1', auto = 'Auto Near'): void {
    for (const s of this.stations) s.relay.start();
    this.until(() => this.stations.every((s) => s.relay.link.ready && s.ds.paired));
    this.coordinator.newMatch(matchKey);
    this.until(() => this.stations.every((s) => s.relay.runner.state.matchKey === matchKey));
    for (const s of this.stations) this.coordinator.onFieldTap(s.station);
    this.until(() => this.stations.every((s) => s.relay.runner.state.onField));
    for (const s of this.stations) s.ds.pressInit(auto);
    this.until(() => this.stations.every((s) => s.relay.runner.state.opMode?.name === auto && s.relay.runner.state.initNotify?.name === auto));
  }

  /** GO, and waits until every relay has its AUTO START. */
  go(): void {
    this.coordinator.go();
    this.until(() => this.stations.every((s) => s.relay.runner.state.autoStartMs !== null), 1000);
  }

  matchTime(station: string): number {
    const start = this.at(station).relay.runner.state.autoStartMs;
    return start === null ? Number.NaN : this.clock.now() - start;
  }

  runToMatchTime(station: string, ms: number): void {
    const start = this.at(station).relay.runner.state.autoStartMs;
    if (start === null) throw new Error('No AUTO START yet.');
    this.run(start + ms - this.clock.now());
  }
}
