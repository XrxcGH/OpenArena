/**
 * Mode R end to end: OpenArena's coordinator, a relay per robot, the fake
 * Robot Controller on the hub side, and the fake team Driver Station on the
 * access point side.
 */
import { describe, expect, it } from 'vitest';
import {
  Cmd,
  ControlCodec,
  OPENARENA_CONTROL,
  FakeClock,
  FieldCoordinator,
  PeerType,
  RELAY_HUB_ADDRESS,
  RelayWorld,
  STOP_OPMODE,
  SimNet,
  TEAM_DS_ADDRESS,
  TEST_CONTROL_KEY,
  decode,
  encodeDiscovery,
  encodeGamepad,
  seededRandom,
  toHex,
  type WireRecord,
} from '../src/index.js';

const isCmd = (r: WireRecord, name: string, extra?: string) => r.msg?.kind === 'command' && !r.msg.ack && r.msg.name === name && (extra === undefined || r.msg.extra === extra);
const fromRelay = (r: WireRecord) => r.from.address === RELAY_HUB_ADDRESS;

describe('Mode R: a full match through the relay', () => {
  for (const form of ['initStop', 'runStop'] as const) {
    it(`the team Driver Station's own 30 s timer STOP (${form}) is the normal AUTO end, by the timer (B15)`, () => {
      const w = new RelayWorld({ timerStopForm: form });
      w.ready();
      const s = w.at('R1');
      w.go();
      w.until(() => s.rc.active.state === 'running');
      // The team presses START with the AUTO timer at about the same moment.
      s.ds.autoTimerAt = s.relay.runner.state.autoStartMs! + 30_000 + 150;
      w.runToMatchTime('R1', 31_500);
      const stops = w.log.ofType('desk.robot.ftc.teamStop');
      expect(stops.map((e) => e.data)).toEqual([{ matchKey: 'Q1', station: 'R1', team: '2001', period: 'autoEndWindow', atMs: expect.any(Number), kind: 'autoEnd', basis: 'timer' }]);
      expect(s.relay.runner.state.latch).toBe('none');
      expect(s.rc.active).toEqual({ name: 'Drive Main', state: 'init' });
      w.runToMatchTime('R1', 38_100);
      expect(s.rc.active).toEqual({ name: 'Drive Main', state: 'running' });
      w.runToMatchTime('R1', 158_100);
      expect(s.rc.active.name).toBe(STOP_OPMODE);
    });
  }

  it('the team Driver Station sees the Robot Controller through the relay (notifies, acks, heartbeat echoes)', () => {
    const w = new RelayWorld();
    w.ready();
    w.run(50);
    const s = w.at('R1');
    expect(s.ds.paired).toBe(true);
    expect(s.ds.robotState).toBe(2);
    expect(s.ds.notifies.some((n) => n.name === Cmd.NotifyInitOpMode && n.extra === 'Auto Near')).toBe(true);
  });

  it('B16 in Mode R: team STOP in AUTO; INIT, START, and sticks before the transition are dropped; the team INITs TeleOp in the transition; RUN at the cue', () => {
    const w = new RelayWorld();
    w.ready();
    const s = w.at('R1');
    w.go();
    w.runToMatchTime('R1', 10_000);
    const stopAt = w.clock.now();
    s.ds.pressStop();
    w.run(100);
    expect(s.rc.actuatorsLive).toBe(false);
    s.ds.pressInit('Auto Near');
    s.ds.pressStart('Auto Near');
    s.ds.driving = true;
    w.runToMatchTime('R1', 31_500);
    s.ds.driving = false;
    expect(s.rc.liveStarts().filter((t) => t > stopAt)).toEqual([]);
    expect(s.hub.sentBy(RELAY_HUB_ADDRESS, (r) => r.at > stopAt + 50 && r.at < stopAt + 21_000 && r.msg?.kind === 'gamepad')).toEqual([]);
    expect(s.relay.drops.latch).toBeGreaterThan(0);
    // The latch lifted at the transition; no OpenArena TeleOp INIT for this station (PROPOSED).
    expect(s.relay.runner.state.latch).toBe('none');
    s.ds.pressInit('Drive Main');
    w.run(200);
    expect(s.rc.active).toEqual({ name: 'Drive Main', state: 'init' });
    w.runToMatchTime('R1', 38_100);
    expect(s.rc.active).toEqual({ name: 'Drive Main', state: 'running' });
  });

  it('R4 in Mode R: team STOP in TeleOp; INIT, START, and sticks dropped until a new match', () => {
    const w = new RelayWorld();
    w.ready();
    const s = w.at('R1');
    w.go();
    w.runToMatchTime('R1', 60_000);
    const stopAt = w.clock.now();
    s.ds.pressStop();
    w.run(100);
    s.ds.pressInit('Drive Main');
    s.ds.pressStart('Drive Main');
    s.ds.driving = true;
    w.runToMatchTime('R1', 170_000);
    expect(s.rc.liveStarts().filter((t) => t > stopAt)).toEqual([]);
    expect(s.hub.sentBy(RELAY_HUB_ADDRESS, (r) => r.at > stopAt + 50 && (r.msg?.kind === 'gamepad' || isCmd(r, Cmd.RunOpMode) || isCmd(r, Cmd.InitOpMode, 'Drive Main')))).toEqual([]);
  });

  it('R5 and R7 in Mode R: STOP in the transition, then the relay re-sends the TeleOp INIT once', () => {
    const w = new RelayWorld();
    w.ready();
    const s = w.at('R1');
    w.go();
    w.runToMatchTime('R1', 33_000);
    s.ds.pressStop();
    w.run(300);
    expect(s.relay.runner.state.latch).toBe('none');
    const inits = new Set(s.hub.sentBy(RELAY_HUB_ADDRESS, (r) => isCmd(r, Cmd.InitOpMode, 'Drive Main')).map((r) => (r.msg as { timestampNs: bigint }).timestampNs));
    expect(inits.size).toBe(2);
    expect(s.rc.active).toEqual({ name: 'Drive Main', state: 'init' });
    w.runToMatchTime('R1', 38_100);
    expect(s.rc.active).toEqual({ name: 'Drive Main', state: 'running' });
  });

  it('R7b in Mode R: the team INITs on its own Driver Station before the re-send moment, so the re-send is skipped', () => {
    const w = new RelayWorld({ policy: { transitionInitDelayMs: 3000 } });
    w.ready();
    const s = w.at('R1');
    w.go();
    w.runToMatchTime('R1', 32_000);
    s.ds.pressStop();
    w.run(300);
    s.ds.pressInit('Drive Main');
    w.runToMatchTime('R1', 37_500);
    const openArenaInits = s.hub.sentBy(RELAY_HUB_ADDRESS, (r) => isCmd(r, Cmd.InitOpMode, 'Drive Main') && (r.msg as { timestampNs: bigint }).timestampNs < 5_000_000_000n);
    expect(openArenaInits).toEqual([]);
    w.runToMatchTime('R1', 38_100);
    expect(s.rc.active).toEqual({ name: 'Drive Main', state: 'running' });
  });
});

describe('B8: no team STOP is ever dropped, delayed, or changed', () => {
  it('property test over 30 random packet streams across every period and latch', () => {
    for (let seed = 1; seed <= 30; seed += 1) {
      const rnd = seededRandom(seed);
      const w = new RelayWorld();
      w.ready();
      const s = w.at('R1');
      w.go();
      const end = 165_000;
      let pressedStops = 0;
      while (w.matchTime('R1') < end) {
        const r = rnd();
        if (r < 0.004) {
          s.ds.pressStop();
          pressedStops += 1;
        } else if (r < 0.006) s.ds.pressInit(rnd() < 0.5 ? 'Drive Main' : '$Manual$Control$');
        else if (r < 0.007) s.ds.pressStart('Drive Main');
        else if (r < 0.0075) w.coordinator.stopAll('fieldLead');
        else if (r < 0.01) s.ds.command(rnd() < 0.5 ? Cmd.RunOpMode : Cmd.InitOpMode, STOP_OPMODE);
        s.ds.driving = rnd() < 0.5;
        w.run(20);
      }
      expect(pressedStops).toBeGreaterThan(0);
      const dsStops = s.ap.wire.filter((r) => r.from.address === TEAM_DS_ADDRESS && r.msg?.kind === 'command' && !r.msg.ack && r.msg.extra === STOP_OPMODE && r.fate === 'delivered');
      expect(dsStops.length).toBeGreaterThan(0);
      for (const d of dsStops) {
        const fwd = s.hub.wire.find((h) => fromRelay(h) && h.at >= d.at && toHex(h.buf) === toHex(d.buf));
        expect(fwd, `seed ${seed}: a team STOP was not forwarded`).toBeDefined();
        // Forwarded on receipt: within the access point hop plus one loop step.
        expect(fwd!.at - d.at).toBeLessThanOrEqual(w.stepMs + 1);
      }
    }
    // 30 simulated matches take about 4 s alone, longer beside the other test files.
  }, 60_000);
});

describe('B8b and B8c: exposure and the RUN-with-name race', () => {
  it('a second Driver Station gets peer type 3 and an alarm', () => {
    const w = new RelayWorld();
    w.ready();
    const s = w.at('R1');
    const rogue = s.ap.endpoint('192.168.43.77', 20884);
    let reply: number | null = null;
    rogue.onMessage((buf) => {
      const d = decode(buf);
      if (d.ok && d.msg.kind === 'discovery') reply = d.msg.peerType;
    });
    rogue.send(encodeDiscovery({ seq: 1 }), { address: '192.168.43.1', port: 20884 });
    rogue.send(encodeGamepad(2), { address: '192.168.43.1', port: 20884 });
    w.run(50);
    expect(reply).toBe(PeerType.RejectedOtherDs);
    expect(s.relay.counters.rejectedDs).toBe(1);
    expect(w.alarms.some((a) => a.says.includes('second Driver Station'))).toBe(true);
    expect(s.hub.sentBy(RELAY_HUB_ADDRESS, (r) => r.msg?.kind === 'gamepad')).toEqual([]);
  });

  it('the relay sends only to 192.168.43.1:20884 on the hub side', () => {
    const w = new RelayWorld();
    w.ready();
    w.go();
    w.runToMatchTime('R1', 40_000);
    const sent = w.at('R1').hub.sentBy(RELAY_HUB_ADDRESS);
    expect(sent.length).toBeGreaterThan(100);
    expect(sent.every((r) => r.to.address === '192.168.43.1' && r.to.port === 20884)).toBe(true);
  });

  it('B8c: INIT of A recorded, the team INITs B, B still in flight at GO: no RUN, alarm, cue control', () => {
    const w = new RelayWorld();
    w.ready();
    const s = w.at('R1');
    // Hold the team's INIT of B on the hub link so it is still in flight at GO.
    s.hub.addFilter(({ from, msg }) => (from.address === RELAY_HUB_ADDRESS && msg?.kind === 'command' && !msg.ack && msg.extra === 'Auto Far' ? { delayMs: 400 } : null));
    s.ds.pressInit('Auto Far');
    w.run(50);
    w.go();
    w.run(1000);
    expect(s.hub.sentBy(RELAY_HUB_ADDRESS, (r) => isCmd(r, Cmd.RunOpMode))).toEqual([]);
    expect(s.relay.runner.state.cue).toMatch(/another INIT/);
    expect(s.rc.active.state).toBe('init');
  });
});

describe('B9 and B9b: watchdogs and the freed seat', () => {
  it('OpenArena heartbeat lost for 300 ms: the relay stops the robot and latches it for the match', () => {
    const w = new RelayWorld();
    w.ready();
    const s = w.at('R1');
    w.go();
    w.runToMatchTime('R1', 5000);
    const lostAt = w.clock.now();
    w.coordinator.stalled = true;
    w.until(() => s.relay.runner.state.latchCause === 'openArenaWatchdog', 1000);
    expect(w.clock.now() - lostAt).toBeLessThanOrEqual(420);
    w.until(() => !s.rc.actuatorsLive, 500);
    expect(w.clock.now() - lostAt).toBeLessThan(1000);
    // OpenArena returns: no restart from any path in this match.
    w.coordinator.stalled = false;
    w.coordinator.go();
    s.ds.pressInit('Drive Main');
    w.runToMatchTime('R1', 60_000);
    expect(s.rc.liveStarts().filter((t) => t > lostAt + 500)).toEqual([]);
  });

  it('a hung relay: nothing reaches the robot, which stops at 2.0 s (the SDK silence stop)', () => {
    const w = new RelayWorld();
    w.ready();
    const s = w.at('R1');
    w.go();
    w.runToMatchTime('R1', 5000);
    const hungAt = w.clock.now();
    w.hangRelay('R1', true);
    w.until(() => !s.rc.actuatorsLive, 3000);
    expect(w.clock.now() - hungAt).toBeGreaterThanOrEqual(2000);
    expect(w.clock.now() - hungAt).toBeLessThanOrEqual(2100);
    expect(s.hub.sentBy(RELAY_HUB_ADDRESS, (r) => r.at > hungAt)).toEqual([]);
  });

  it('the team Driver Station silent for 500 ms in a match: STOP and a match latch (R14, recommended scope)', () => {
    const w = new RelayWorld();
    w.ready();
    const s = w.at('R1');
    w.go();
    w.runToMatchTime('R1', 50_000);
    w.dsOff.add('R1');
    w.until(() => s.relay.runner.state.latchCause === 'dsSilence', 1000);
    const lastFromDs = s.ap.sentBy(TEAM_DS_ADDRESS).at(-1)!.at;
    expect(w.clock.now() - lastFromDs).toBeGreaterThan(500);
    expect(w.clock.now() - lastFromDs).toBeLessThan(510);
    w.until(() => !s.rc.actuatorsLive, 500);
    expect(s.relay.runner.state.latch).toBe('match');
  });

  it('B9b: after escalation to silence a rival Driver Station takes the freed seat; the relay shows NOT under OpenArena control', () => {
    const w = new RelayWorld();
    w.ready();
    const s = w.at('R1');
    w.go();
    w.runToMatchTime('R1', 5000);
    s.rc.faults.neverAck = true;
    w.coordinator.disable('R1', 'fieldLead');
    w.until(() => s.relay.link.state === 'silent', 1500);
    s.rc.faults.neverAck = false;
    // The rival grabs the seat the moment the Robot Controller frees it.
    const rival = s.hub.endpoint('192.168.43.66', 20884);
    rival.onMessage(() => undefined);
    for (let i = 0; i < 60; i += 1) {
      rival.send(encodeDiscovery({ seq: i }), { address: '192.168.43.1', port: 20884 });
      w.run(100);
    }
    expect(s.relay.link.state).toBe('rejected');
    expect(s.relay.view().says[0]).toBe('NOT under OpenArena control: another Driver Station holds this robot.');
    expect(w.alarms.some((a) => a.says.includes('NOT under OpenArena control'))).toBe(true);
  });
});

describe('B13 and Stop All in Mode R', () => {
  it('Stop All reaches every relay at once; afterward team INIT (normal and system), START, and gamepads are dropped until a new match', () => {
    const w = new RelayWorld({ stations: [{ station: 'R1', team: '2001' }, { station: 'R2', team: '2002' }, { station: 'B1', team: '2003' }] });
    w.ready();
    w.go();
    w.runToMatchTime('R1', 50_000);
    const pressed = w.clock.now();
    w.coordinator.stopAll('fieldLead');
    w.run(400);
    for (const s of w.stations) {
      const firstStop = s.hub.sentBy(RELAY_HUB_ADDRESS, (r) => r.at >= pressed && isCmd(r, Cmd.InitOpMode, STOP_OPMODE))[0]!;
      expect(firstStop.at - pressed).toBeLessThan(20);
      expect(s.rc.actuatorsLive).toBe(false);
      expect(s.relay.runner.state).toMatchObject({ latch: 'match', latchCause: 'stopAll', stopReceived: true, opModeEnded: true });
    }
    for (const s of w.stations) {
      s.ds.pressInit('Drive Main');
      s.ds.pressInit('$Manual$Control$');
      s.ds.pressStart('Drive Main');
      s.ds.driving = true;
    }
    w.run(5000);
    for (const s of w.stations) {
      const leaked = s.hub.sentBy(RELAY_HUB_ADDRESS, (r) => r.at > pressed + 50 && (r.msg?.kind === 'gamepad' || isCmd(r, Cmd.RunOpMode) || isCmd(r, Cmd.InitOpMode, 'Drive Main') || isCmd(r, Cmd.InitOpMode, '$Manual$Control$')));
      expect(leaked).toEqual([]);
    }
    expect(w.log.ofType('desk.robot.stopAll')).toHaveLength(1);
    w.coordinator.newMatch('Q2');
    w.run(300);
    const s = w.at('R1');
    s.ds.driving = false;
    s.ds.pressInit('Auto Far');
    w.until(() => s.rc.active.name === 'Auto Far', 2000);
  });

  it('at most four robots per field until bench B14', () => {
    const clock = new FakeClock();
    const net = new SimNet(clock);
    const relays = [1, 2, 3, 4, 5].map((n) => ({ station: `S${n}`, team: `${n}`, endpoint: { address: `10.20.0.${n + 10}`, port: 5811 } }));
    expect(() => new FieldCoordinator({ clock, transport: net.endpoint(OPENARENA_CONTROL.address, OPENARENA_CONTROL.port), key: TEST_CONTROL_KEY, relays, log: () => undefined })).toThrow(/At most 4 robots/);
  });
});

describe('Mode R: a late command never undoes a stop', () => {
  const isControlCmd = (buf: Uint8Array, c: string) => {
    try {
      const f = JSON.parse(new TextDecoder().decode(buf)) as { body?: { k?: string; cmd?: { c?: string } } };
      return f.body?.k === 'cmd' && f.body.cmd?.c === c;
    } catch {
      return false;
    }
  };

  it('Stop All drops an unacked new match, so its retransmit never lands after the stop', () => {
    const w = new RelayWorld();
    w.ready();
    w.go();
    w.runToMatchTime('R1', 20_000);
    const drop = w.wired.addFilter((p) => (isControlCmd(p.buf, 'newMatch') ? { drop: true } : null));
    w.coordinator.newMatch('Q2');
    w.run(20);
    drop();
    w.coordinator.stopAll('fieldLead');
    w.run(1000);
    expect(w.at('R1').relay.runner.state).toMatchObject({ matchKey: 'Q1', aborted: true, latch: 'match', latchCause: 'stopAll' });
    expect(w.coordinator.pendingCommands()).toBe(0);
  });

  it('a disable drops that station\'s unacked go and on-field commands', () => {
    const w = new RelayWorld({ stations: [{ station: 'R1', team: '2001' }, { station: 'R2', team: '2002' }] });
    w.ready();
    const drop = w.wired.addFilter((p) => (isControlCmd(p.buf, 'go') ? { drop: true } : null));
    w.coordinator.go();
    w.run(20);
    drop();
    w.coordinator.disable('R1', 'fieldLead');
    w.run(1000);
    expect(w.at('R1').relay.runner.state).toMatchObject({ autoStartMs: null, latchCause: 'operatorDisable' });
    // R2 was not disabled, so its GO still arrives on retransmit.
    expect(w.at('R2').relay.runner.state.autoStartMs).not.toBeNull();
  });

  it('the relay ignores a command older than the last Stop All it ran', () => {
    const w = new RelayWorld();
    w.ready();
    w.go();
    w.runToMatchTime('R1', 20_000);
    const drop = w.wired.addFilter((p) => (isControlCmd(p.buf, 'newMatch') ? { drop: true } : null));
    w.coordinator.newMatch('Q2');
    w.run(20);
    drop();
    w.coordinator.stopAll('fieldLead');
    w.run(300);
    // A copy of that new match (its id is below the Stop All's), as an older coordinator would have re-sent it.
    const late = new ControlCodec(TEST_CONTROL_KEY, 'openarena', 1_000_000);
    const ep = w.wired.endpoint(OPENARENA_CONTROL.address, 5899);
    const relayEp = { address: '10.20.0.11', port: 5811 };
    const stopAllId = 5;
    ep.send(late.encode({ k: 'cmd', id: stopAllId - 1, cmd: { c: 'newMatch', matchKey: 'Q2' } }), relayEp);
    w.run(20);
    expect(w.at('R1').relay.runner.state).toMatchObject({ matchKey: 'Q1', aborted: true, latch: 'match' });
  });
});

describe('control channel', () => {
  it('refuses a forged MAC and a replayed frame', () => {
    const a = new ControlCodec(TEST_CONTROL_KEY, 'openarena');
    const b = new ControlCodec(TEST_CONTROL_KEY, 'relay:R1');
    const frame = a.encode({ k: 'cmd', id: 1, cmd: { c: 'go' } });
    expect(b.decode(frame)).toEqual({ from: 'openarena', body: { k: 'cmd', id: 1, cmd: { c: 'go' } } });
    expect(b.decode(frame)).toBeNull();
    expect(b.counters.refusedReplay).toBe(1);
    const forged = new ControlCodec(new TextEncoder().encode('not-the-event-key-at-all'), 'openarena', 100);
    expect(b.decode(forged.encode({ k: 'cmd', id: 2, cmd: { c: 'stopAll', byRole: 'x' } }))).toBeNull();
    expect(b.counters.refusedMac).toBe(1);
    expect(b.decode(new TextEncoder().encode('{not json'))).toBeNull();
  });

  it('carries no Kinetic or team-link traffic: the relay answers only the OpenArena address', () => {
    const w = new RelayWorld();
    w.ready();
    const s = w.at('R1');
    const stranger = w.wired.endpoint('10.20.0.99', 5810);
    stranger.onMessage(() => undefined);
    const forged = new ControlCodec(TEST_CONTROL_KEY, 'openarena', 1e12);
    stranger.send(forged.encode({ k: 'cmd', id: 999, cmd: { c: 'disable', byRole: 'x' } }), { address: '10.20.0.11', port: 5811 });
    w.run(100);
    expect(s.relay.runner.state.disabledThisMatch).toBe(false);
  });
});
