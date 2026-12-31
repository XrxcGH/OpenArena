import { describe, expect, it } from 'vitest';
import {
  Cmd,
  FakeClock,
  FakeRc,
  ModeDWorld,
  PeerType,
  RcLink,
  RobotState,
  STOP_OPMODE,
  SimNet,
  dropFirstCommands,
  encodeCommand,
  encodeDiscovery,
  type WireRecord,
} from '../src/index.js';
import { NEVER_SEND_COMMANDS, encodeTelemetry, type LinkEvent } from '../src/index.js';

const isCmd = (r: WireRecord, name: string, extra?: string) => r.msg?.kind === 'command' && !r.msg.ack && r.msg.name === name && (extra === undefined || r.msg.extra === extra);

describe('pairing and session sequence (B2)', () => {
  it('sends only discovery until a PEER reply, then heartbeats and the list request', () => {
    const w = new ModeDWorld();
    w.rc.faults.neverAck = false;
    w.net.sever('192.168.43.1');
    w.ds.start();
    w.run(2500);
    const before = w.net.sentBy('192.168.43.5');
    expect(before.length).toBe(3);
    expect(before.every((r) => r.msg?.kind === 'discovery')).toBe(true);
    w.net.restore('192.168.43.1');
    const took = w.until(() => w.ds.link.ready);
    expect(took).toBeLessThan(2000);
    const after = w.net.sentBy('192.168.43.5');
    expect(after.some((r) => r.msg?.kind === 'heartbeat')).toBe(true);
    expect(after.some((r) => isCmd(r, Cmd.RequestOpModeList))).toBe(true);
    expect(w.ds.link.opModeList?.map((o) => o.name)).toContain('Drive Main');
    expect(w.ds.view().opModes).not.toContain(STOP_OPMODE);
    expect(w.ds.view().opModes).not.toContain('$Manual$Control$');
    expect(w.ds.link.rttMs).toBeLessThan(50);
  });

  it('sends discovery every second for the whole session', () => {
    const w = new ModeDWorld();
    w.ds.start();
    w.run(10_000);
    const discoveries = w.net.sentBy('192.168.43.5', (r) => r.msg?.kind === 'discovery');
    expect(discoveries.length).toBeGreaterThanOrEqual(10);
    expect(discoveries.length).toBeLessThanOrEqual(11);
  });

  it('sets the hub clock and zone from the first sane heartbeat', () => {
    const w = new ModeDWorld();
    w.ds.start();
    w.until(() => w.ds.link.ready);
    expect(w.rc.hubClock?.tz).toBe('UTC');
    expect(w.rc.hubClock!.wallMs).toBeGreaterThan(Date.UTC(2026, 0, 1));
  });

  it('refuses Robocol 123 with a says-why line and sends no command', () => {
    const w = new ModeDWorld({ rc: { robocolVersion: 123 } });
    w.ds.start();
    w.run(3000);
    expect(w.ds.link.state).toBe('versionMismatch');
    expect(w.ds.view().says[0]).toContain('Version refused: Robocol 123');
    expect(w.net.sentBy('192.168.43.5', (r) => r.msg?.kind === 'command').length).toBe(0);
  });

  it('shows NOT under OpenArena control when another Driver Station holds the robot', () => {
    const w = new ModeDWorld();
    const rival = w.net.endpoint('192.168.43.9', 20884);
    rival.onMessage(() => undefined);
    rival.send(encodeDiscovery({ seq: 1 }), { address: '192.168.43.1', port: 20884 });
    w.run(5);
    w.ds.start();
    // The rival keeps its seat with heartbeats.
    for (let i = 0; i < 20; i += 1) {
      rival.send(encodeDiscovery({ seq: i }), { address: '192.168.43.1', port: 20884 });
      w.run(100);
    }
    expect(w.ds.link.state).toBe('rejected');
    expect(w.ds.view().says[0]).toBe('NOT under OpenArena control: another Driver Station holds this robot.');
    expect(w.log.ofType('desk.robot.link').map((e) => e.data.state)).toContain('refused');
    expect(w.net.sentBy('192.168.43.5').every((r) => r.msg?.kind === 'discovery')).toBe(true);
  });

  it('refuses any Robot Controller address but 192.168.43.1:20884 (B11: phone RCs refused)', () => {
    const clock = new FakeClock();
    const net = new SimNet(clock);
    expect(() => new RcLink({ transport: net.endpoint('192.168.49.5', 20884), clock, rc: { address: '192.168.49.1', port: 20884 } })).toThrow(/Phone Robot Controllers are refused/);
  });

  it('sends only to 192.168.43.1:20884 (transport spy, B8b)', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.run(40_000);
    w.ds.stopAll('fieldLead');
    w.run(3000);
    const sent = w.net.sentBy('192.168.43.5');
    expect(sent.length).toBeGreaterThan(100);
    expect(sent.every((r) => r.to.address === '192.168.43.1' && r.to.port === 20884)).toBe(true);
  });
});

describe('commands, acks, and de-duplication', () => {
  it('acks every notify and ignores duplicate copies', () => {
    const w = new ModeDWorld();
    w.ds.start();
    w.until(() => w.ds.link.ready);
    // Drop the first two acks from OpenArena so the Robot Controller retransmits its notify.
    let dropped = 0;
    w.net.addFilter(({ from, msg }) => (from.address === '192.168.43.5' && msg?.kind === 'command' && msg.ack && dropped++ < 2 ? { drop: true } : null));
    w.ds.newMatch('Q1');
    w.ds.onFieldTap();
    w.ds.initAuto('Auto Near');
    w.run(1000);
    const notifies = w.log.ofType('desk.robot.ftc.state').filter((e) => e.data.opModeName === 'Auto Near');
    expect(notifies.length).toBe(1);
    expect(w.ds.link.counters.duplicatesIgnored).toBeGreaterThanOrEqual(1);
  });

  it('refuses INIT while the Robot Controller is not RUNNING (A6)', () => {
    const w = new ModeDWorld({ rc: { robotState: RobotState.NotStarted } });
    w.ds.start();
    w.until(() => w.ds.link.ready);
    w.ds.newMatch('Q1');
    w.ds.onFieldTap();
    w.ds.initAuto('Auto Near');
    w.run(500);
    expect(w.rc.active.name).toBe(STOP_OPMODE);
    expect(w.ds.view().says.join(' ')).toContain('Robot not ready: the Robot Controller reports NOT_STARTED');
    expect(w.net.sentBy('192.168.43.5', (r) => isCmd(r, Cmd.InitOpMode, 'Auto Near')).length).toBe(0);
  });

  it('times out an INIT of an unknown name with a says-why line', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.newMatch('Q2');
    w.ds.onFieldTap();
    w.ds.initAuto('No Such Auto');
    w.run(2000);
    const cmd = w.log.ofType('desk.robot.ftc.command').find((e) => e.data.opModeName === 'No Such Auto');
    expect(cmd?.data.acked).toBe(true);
    expect(cmd?.data.notifyMs).toBeNull();
    w.ds.go();
    expect(w.ds.view().says.join(' ')).toMatch(/Blocked from GO: no INIT seen from the robot this match/);
  });

  it('never INITs a system OpMode', () => {
    const w = new ModeDWorld();
    w.ds.start();
    w.until(() => w.ds.link.ready);
    expect(w.ds.link.sendCommand(Cmd.InitOpMode, '$Manual$Control$')).toEqual({ refused: 'OpenArena never INITs or RUNs a system OpMode.' });
  });

  it('runs 50 INIT, START, STOP cycles with acks and notifies (B3)', () => {
    const w = new ModeDWorld();
    w.ds.start();
    w.until(() => w.ds.link.ready);
    for (let i = 0; i < 50; i += 1) {
      w.ds.newMatch(`T${i}`);
      w.ds.onFieldTap();
      w.ds.initAuto('Auto Near');
      w.until(() => w.ds.runner.state.opMode?.name === 'Auto Near', 1000);
      w.ds.go();
      w.until(() => w.ds.runner.state.opMode?.state === 'running', 1000);
      expect(w.rc.actuatorsLive).toBe(true);
      w.ds.disable('fieldLead');
      w.until(() => w.ds.runner.state.opModeEnded, 1000);
      expect(w.rc.actuatorsLive).toBe(false);
    }
    expect(w.ds.runner.state.silent).toBe(false);
  });
});

describe('gap rule and silence (B6, B6b, B7)', () => {
  it('an OpenArena stall stops the robot at 2.0 s plus one check (B6)', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.run(5000);
    expect(w.rc.actuatorsLive).toBe(true);
    const stallAt = w.clock.now();
    w.openArenaStalled = true;
    w.until(() => !w.rc.actuatorsLive, 4000);
    const stoppedAfter = w.clock.now() - stallAt;
    expect(stoppedAfter).toBeGreaterThanOrEqual(2000);
    expect(stoppedAfter).toBeLessThanOrEqual(2100);
  });

  it('drops a START that was lost just before a long stall', () => {
    const w = new ModeDWorld();
    w.ready();
    w.net.sever('192.168.43.1');
    w.ds.go();
    w.openArenaStalled = true;
    w.run(60_000);
    w.net.restore('192.168.43.1');
    w.openArenaStalled = false;
    w.run(3000);
    expect(w.ds.link.ready).toBe(true);
    expect(w.rc.actuatorsLive).toBe(false);
  });

  it('after a gap the link sends only discovery until a PEER reply, so a second silence still stops the robot (B6b, 20 of 20)', () => {
    for (let trial = 0; trial < 20; trial += 1) {
      const w = new ModeDWorld();
      w.ready(`Q${trial}`);
      w.ds.go();
      w.run(3000);
      w.openArenaStalled = true;
      w.run(2500);
      expect(w.rc.counters.silenceStops).toBe(1);
      const resumedAt = w.clock.now();
      w.openArenaStalled = false;
      // Wake on the queued packets first (odd trials) or on the timer first (even trials).
      if (trial % 2 === 1) w.net.tick();
      w.ds.tick();
      // The first packet after the gap is discovery.
      const after = w.net.sentBy('192.168.43.5', (r) => r.at >= resumedAt);
      expect(after[0]?.msg?.kind).toBe('discovery');
      expect(w.ds.link.state).toBe('pairing');
      w.until(() => w.ds.link.ready, 2000);
      // The first match is still in play, so the field lead ends it with Stop All before the next.
      w.ds.stopAll('fieldLead');
      w.run(200);
      // Start again under a new match, then a second silence: the robot stops again.
      expect(w.ds.newMatch(`R${trial}`)).toBeNull();
      w.ds.onFieldTap();
      w.ds.initAuto('Auto Near');
      w.until(() => w.ds.runner.state.opMode?.name === 'Auto Near', 1000);
      w.ds.go();
      w.until(() => w.rc.actuatorsLive && w.rc.active.state === 'running', 1000);
      w.openArenaStalled = true;
      w.run(2200);
      expect(w.rc.counters.silenceStops).toBe(2);
      expect(w.rc.actuatorsLive).toBe(false);
    }
  });

  it('reproduces the B6b hazard when a sender resumes without discovery (the simulator can fail)', () => {
    const clock = new FakeClock();
    const net = new SimNet(clock);
    const rc = new FakeRc({ transport: net.endpoint('192.168.43.1', 20884), clock });
    const naive = net.endpoint('192.168.43.5', 20884);
    naive.onMessage(() => undefined);
    const step = (ms: number) => {
      for (let i = 0; i < ms; i += 1) {
        clock.advance(1);
        net.tick();
        rc.tick();
      }
    };
    naive.send(encodeDiscovery({ seq: 1, peerType: PeerType.Peer }), { address: '192.168.43.1', port: 20884 });
    step(10);
    expect(rc.connected).toBe(true);
    step(2100);
    expect(rc.counters.silenceStops).toBe(1);
    expect(rc.connected).toBe(false);
    // Resume with a command only (no discovery): the Robot Controller still runs it.
    naive.send(encodeCommand({ seq: 2, timestampNs: 77n, ack: false, name: Cmd.RunOpMode, extra: 'Auto Near' }), { address: '192.168.43.1', port: 20884 });
    step(10);
    expect(rc.actuatorsLive).toBe(true);
    // A second silence: no silence stop, because the peer was never re-armed by discovery.
    step(5000);
    expect(rc.counters.silenceStops).toBe(1);
    expect(rc.actuatorsLive).toBe(true);
  });

  it('a STOP whose first 3 copies are dropped is acked by the 4th 50 ms re-send (B5)', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.run(2000);
    w.net.addFilter(dropFirstCommands('192.168.43.5', Cmd.InitOpMode, 3, STOP_OPMODE));
    const pressed = w.clock.now();
    w.ds.stopAll('fieldLead');
    w.until(() => w.ds.runner.state.stopReceived, 1000);
    const stopCopies = w.net.sentBy('192.168.43.5', (r) => r.at >= pressed && isCmd(r, Cmd.InitOpMode, STOP_OPMODE));
    expect(stopCopies.length).toBe(4);
    expect(new Set(stopCopies.map((r) => (r.msg as { timestampNs: bigint }).timestampNs)).size).toBe(1);
    expect(stopCopies[3]!.at - stopCopies[0]!.at).toBeGreaterThanOrEqual(150);
    expect(stopCopies[3]!.at - stopCopies[0]!.at).toBeLessThan(160);
    expect(w.clock.now() - pressed).toBeLessThan(500);
    expect(w.ds.runner.state.silent).toBe(false);
  });
});

describe('hub status events and the never-send refusal', () => {
  it('refuses CMD_REQUEST_ABOUT_INFO (its reply carries the hub Wi-Fi password) and puts nothing on the wire', () => {
    const w = new ModeDWorld();
    w.ds.start();
    w.until(() => w.ds.link.ready);
    const r = w.ds.link.sendCommand(Cmd.RequestAboutInfo, '');
    expect(r).toEqual({ refused: 'OpenArena never asks the hub for its About info: the reply carries the hub Wi-Fi password.' });
    expect(NEVER_SEND_COMMANDS.get(Cmd.RequestAboutInfo)).toContain('password');
    w.run(1000);
    expect(w.net.sentBy('192.168.43.5', (r2) => r2.msg?.kind === 'command' && r2.msg.name === Cmd.RequestAboutInfo)).toEqual([]);
    expect(w.rc.executed.some((e) => e.name === Cmd.RequestAboutInfo)).toBe(false);
    // A STOP is never refused by the never-send list.
    expect(w.ds.link.sendCommand(Cmd.InitOpMode, STOP_OPMODE)).toHaveProperty('key');
  });

  it('a TELEMETRY packet emits one telemetry event with its payload and is still passed on unconsumed', () => {
    const w = new ModeDWorld();
    w.ds.start();
    w.until(() => w.ds.link.ready);
    const events: Array<Extract<LinkEvent, { t: 'telemetry' }>> = [];
    w.ds.link.on((e) => {
      if (e.t === 'telemetry') events.push(e);
    });
    const raw: Uint8Array[] = [];
    w.ds.link.onUnconsumed((buf, msg) => {
      if (msg?.kind === 'telemetry') raw.push(buf);
    });
    const pkt = encodeTelemetry({ seq: 3, timestampMs: 1, sorted: false, robotState: 2, tag: '', strings: [['k', 'v']], numbers: [] });
    // Sent from the fake Robot Controller's own socket.
    (w.rc as unknown as { transport: { send(b: Uint8Array, to: { address: string; port: number }): void } }).transport.send(pkt, w.rc.peer!);
    w.run(10);
    expect(events).toHaveLength(1);
    expect(Array.from(events[0]!.payload)).toEqual(Array.from(pkt.subarray(5)));
    expect(raw.map((b) => Array.from(b))).toEqual([Array.from(pkt)]);
  });

  it('emits an rtt event for each echo of its own heartbeats', () => {
    const w = new ModeDWorld();
    const rtts: number[] = [];
    w.ds.link.on((e) => {
      if (e.t === 'rtt') rtts.push(e.ms);
    });
    w.ds.start();
    w.until(() => w.ds.link.ready);
    w.run(1000);
    expect(rtts.length).toBeGreaterThanOrEqual(9);
    expect(rtts.length).toBeLessThanOrEqual(12);
    expect(rtts[rtts.length - 1]).toBe(w.ds.link.rttMs);
    expect(rtts.every((ms) => ms >= 0 && ms < 50)).toBe(true);
  });
});
