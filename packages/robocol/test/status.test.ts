/**
 * Hub status tracker (display only): what the robot page's Hub status card
 * reads, on the simulated Mode D world.
 */
import { describe, expect, it } from 'vitest';
import {
  FakeClock,
  FakeRc,
  HubStatusTracker,
  ModeDWorld,
  NO_VOLTAGE_SENSOR,
  RcLink,
  STOP_OPMODE,
  SimNet,
  SystemTelemetryKey,
  encodeDiscovery,
  encodeTelemetry,
  sdkWords,
  trackLink,
  type LinkEvent,
  type Transport,
} from '../src/index.js';

const TELEMETRY = { telemetry: { batteryVolts: 12.6, linesWhileActive: true } };
const HIDDEN = 'Hidden: this hub message may hold the hub Wi-Fi password.';

/** Sends a raw packet from the fake Robot Controller to its peer. */
function rcSend(w: ModeDWorld, buf: Uint8Array): void {
  (w.rc as unknown as { transport: Transport }).transport.send(buf, w.rc.peer!);
}

function telemetryPacket(strings: Array<[string, string]>, tag = ''): Uint8Array {
  return encodeTelemetry({ seq: 1, timestampMs: 0, sorted: false, robotState: 2, tag, strings, numbers: [] });
}

const hubLogs = (w: ModeDWorld) => w.log.ofType('desk.robot.ftc.hub');

describe('hub status view', () => {
  it('before start reads not started, then shows the paired hub: ping, battery, SDK, and OpModes grouped', () => {
    const w = new ModeDWorld({ rc: TELEMETRY });
    expect(w.ds.hubView().link.state).toBe('notStarted');
    w.ds.start();
    w.run(3500);
    const v = w.ds.hubView();
    expect(v.link.state).toBe('paired');
    expect(v.link.says).toBeNull();
    expect(v.link.pairedForMs).toBeGreaterThan(3000);
    expect(v.link.lastPacketAgoMs).toBeLessThan(200);
    expect(v.ping.lastMs).not.toBeNull();
    expect(v.ping.samples).toBeGreaterThan(20);
    expect(v.ping.avgMs).toBeLessThan(50);
    expect(v.ping.maxMs).toBeGreaterThanOrEqual(v.ping.avgMs!);
    expect(v.battery).toMatchObject({ volts: 12.6, noSensor: false, low: false, warnBelowV: 12 });
    expect(v.battery.agoMs).toBeLessThan(3100);
    expect(v.rc.sdk).toBe('12.0, built September 2026');
    expect(v.rc.robocolVersion).toBe(124);
    expect(v.rc.robotState).toBe('RUNNING');
    expect(v.rc.isStopOpMode).toBe(true);
    expect(v.opModes.autonomous.map((o) => [o.name, o.next, o.group])).toEqual([
      ['Auto Near', 'Drive Main', 'Match'],
      ['Auto Far', 'Drive Main', 'Match'],
    ]);
    expect(v.opModes.teleop.map((o) => [o.name, o.group])).toEqual([
      ['Drive Main', 'Match'],
      ['Drive Slow', 'Practice'],
    ]);
    expect(v.opModes.other).toEqual([]);
    expect(v.opModes.hiddenSystem).toBe(2);
    expect([...v.opModes.autonomous, ...v.opModes.teleop].some((o) => o.active)).toBe(false);
    expect(v.telemetry.lines).toEqual([]);
    expect(v.packets.telemetry).toBeGreaterThan(0);
    expect(v.packets.telemetryUnreadable).toBe(0);
    expect(v.packets.trackerErrors).toBe(0);
    expect(hubLogs(w).map((e) => e.data)).toEqual([
      { station: 'S1', team: '1001', kind: 'paired', robocolVersion: 124, sdk: '12.0, built September 2026' },
    ]);
    expect(JSON.parse(JSON.stringify(v))).toEqual(v);
  });

  it('sdkWords names the month', () => {
    expect(sdkWords({ month: 9, year: 2026, major: 12, minor: 0 })).toBe('12.0, built September 2026');
    expect(sdkWords({ month: 0, year: 2026, major: 12, minor: 1 })).toBe('12.1, built 2026');
    expect(sdkWords(null)).toBeNull();
  });

  it('follows the match: INIT lines, running lines, a new OpMode clears them, a STOP keeps them marked stopped', () => {
    const w = new ModeDWorld({ rc: TELEMETRY });
    w.ready();
    w.run(400);
    let t = w.ds.hubView().telemetry;
    expect(t.opModeName).toBe('Auto Near');
    expect(t.lines).toContain('Status : INIT');
    expect(t.stopped).toBe(false);
    expect(w.ds.hubView().rc.activeOpMode).toEqual({ name: 'Auto Near', state: 'init' });
    expect(w.ds.hubView().opModes.autonomous.find((o) => o.name === 'Auto Near')!.active).toBe(true);
    w.ds.go();
    w.run(400);
    t = w.ds.hubView().telemetry;
    expect(t.lines).toContain('Status : Running');
    expect(t.lines.some((l) => l.startsWith('Run time : '))).toBe(true);
    expect(t.agoMs).toBeLessThan(300);
    w.runToMatchTime(30_500);
    t = w.ds.hubView().telemetry;
    expect(w.ds.hubView().rc.isStopOpMode).toBe(true);
    expect(t.opModeName).toBe('Auto Near');
    expect(t.stopped).toBe(true);
    expect(t.lines).toContain('Status : Running');
    w.runToMatchTime(31_500);
    t = w.ds.hubView().telemetry;
    expect(t.opModeName).toBe('Drive Main');
    expect(t.lines).toContain('Status : INIT');
    expect(t.lines).not.toContain('Status : Running');
    w.runToMatchTime(38_500);
    expect(w.ds.hubView().telemetry.lines).toContain('Status : Running');
    w.ds.teamStop();
    w.run(5000);
    t = w.ds.hubView().telemetry;
    expect(t.opModeName).toBe('Drive Main');
    expect(t.stopped).toBe(true);
    expect(t.lines).toContain('Status : Running');
    // No telemetry text ever reaches the log.
    expect(JSON.stringify(w.log.events)).not.toContain('Run time');
    expect(JSON.stringify(w.log.events)).not.toContain('Status : ');
  });

  it('a battery-only packet never clears the lines; numbers and plain keys read as key: value', () => {
    const w = new ModeDWorld({ rc: { telemetry: { linesWhileActive: false } } });
    w.ready();
    rcSend(w, encodeTelemetry({ seq: 1, timestampMs: 0, sorted: true, robotState: 2, tag: '', strings: [['\u0000\u0181', 'Arm : up'], ['b key', 'two']], numbers: [['a speed', 0.12345]] }));
    w.run(10);
    expect(w.ds.hubView().telemetry.lines).toEqual(['Arm : up', 'a speed: 0.123', 'b key: two']);
    rcSend(w, telemetryPacket([[SystemTelemetryKey.RobotBattery, '11.9']], SystemTelemetryKey.RobotBattery));
    w.run(10);
    const v = w.ds.hubView();
    expect(v.telemetry.lines).toEqual(['Arm : up', 'a speed: 0.123', 'b key: two']);
    expect(v.battery).toMatchObject({ volts: 11.9, low: true });
    rcSend(w, telemetryPacket([[SystemTelemetryKey.RobotBattery, NO_VOLTAGE_SENSOR]]));
    w.run(10);
    expect(w.ds.hubView().battery).toMatchObject({ volts: null, noSensor: true, low: false });
  });

  it('caps the lines at 64 and 200 characters and counts unreadable telemetry', () => {
    const w = new ModeDWorld();
    w.ready();
    const many = Array.from({ length: 80 }, (_, i): [string, string] => [`\u0000${String.fromCharCode(0x180 + i)}`, i === 0 ? 'x'.repeat(300) : `line ${i}`]);
    rcSend(w, telemetryPacket(many));
    w.run(10);
    let t = w.ds.hubView().telemetry;
    expect(t.lines).toHaveLength(64);
    expect(t.lines[0]).toHaveLength(200);
    expect(t.truncated).toBe(true);
    // A well-formed header around a 3-byte telemetry payload.
    rcSend(w, new Uint8Array([5, 0, 3, 0, 1, 1, 2, 3]));
    w.run(10);
    t = w.ds.hubView().telemetry;
    expect(t.lines).toHaveLength(64);
    expect(w.ds.hubView().packets.telemetryUnreadable).toBe(1);
  });

  it('logs exactly one paired entry per pairing; a low battery shows but is not logged', () => {
    const w = new ModeDWorld({ rc: TELEMETRY });
    w.ds.start();
    w.run(3500);
    w.rc.setBattery(11.8);
    w.run(3100);
    expect(w.ds.hubView().battery).toMatchObject({ volts: 11.8, low: true });
    w.rc.setBattery(12.4);
    w.run(3100);
    expect(w.ds.hubView().battery).toMatchObject({ volts: 12.4, low: false });
    expect(hubLogs(w).map((e) => e.data.kind)).toEqual(['paired']);
    w.openArenaStalled = true;
    w.run(2100);
    w.openArenaStalled = false;
    w.until(() => w.ds.hubView().link.state === 'paired' && w.ds.hubView().link.rePairs === 1);
    expect(hubLogs(w).map((e) => e.data.kind)).toEqual(['paired', 'paired']);
  });

  it('shows a hub warning while it is sent, clears it on None, and never logs it', () => {
    const w = new ModeDWorld({ rc: { ...TELEMETRY, faults: { systemWarning: 'Expansion Hub 2 not responding' } } });
    w.ds.start();
    w.run(12_000);
    expect(w.ds.hubView().systemMessage).toMatchObject({ kind: 'warning', text: 'Expansion Hub 2 not responding' });
    expect(w.ds.hubView().systemMessage!.agoMs).toBeLessThan(5100);
    w.rc.faults.systemWarning = null;
    w.run(100);
    expect(w.ds.hubView().systemMessage).toBeNull();
    expect(hubLogs(w).map((e) => e.data.kind)).toEqual(['paired']);
    expect(JSON.stringify(w.log.events)).not.toContain('Expansion Hub');
  });

  it('hides a hub message that may hold the password', () => {
    const w = new ModeDWorld({ rc: { faults: { systemWarning: 'Network Passphrase: hunter22' } } });
    w.ds.start();
    w.run(3000);
    rcSend(w, telemetryPacket([[SystemTelemetryKey.Error, 'password is hunter22']]));
    w.run(10);
    const v = w.ds.hubView();
    expect(v.systemMessage).toMatchObject({ kind: 'error', text: HIDDEN });
    expect(JSON.stringify(v)).not.toContain('hunter22');
    expect(JSON.stringify(w.log.events)).not.toContain('hunter22');
  });
});

describe('hub link states', () => {
  it('discovering, stale at 500 ms, lost at 2 s, re-pairing, then paired with one re-pair', () => {
    const w = new ModeDWorld();
    w.net.sever('192.168.43.1');
    w.ds.start();
    w.run(100);
    expect(w.ds.hubView().link.state).toBe('discovering');
    expect(w.ds.hubView().link.says).toContain('Looking for the Robot Controller');
    w.net.restore('192.168.43.1');
    w.until(() => w.ds.link.ready);
    w.run(500);
    expect(w.ds.hubView().link.state).toBe('paired');
    w.openArenaStalled = true;
    w.run(600);
    expect(w.ds.hubView().link.state).toBe('stale');
    w.run(1500);
    expect(w.ds.hubView().link.state).toBe('lost');
    expect(w.ds.hubView().link.pairedForMs).toBeGreaterThan(2000);
    w.openArenaStalled = false;
    w.until(() => w.ds.hubView().link.state === 'rePairing', 1000);
    expect(w.ds.hubView().link.pairedForMs).toBeNull();
    w.until(() => w.ds.hubView().link.state === 'paired', 3000);
    expect(w.ds.hubView().link.rePairs).toBe(1);
    expect(w.ds.hubView().link.pairedForMs).toBeLessThan(100);
  });

  it('refused by another Driver Station, and refused for the Robocol version', () => {
    const w = new ModeDWorld();
    const rival = w.net.endpoint('192.168.43.9', 20884);
    rival.onMessage(() => undefined);
    rival.send(encodeDiscovery({ seq: 1 }), { address: '192.168.43.1', port: 20884 });
    w.run(5);
    w.ds.start();
    for (let i = 0; i < 20; i += 1) {
      rival.send(encodeDiscovery({ seq: i }), { address: '192.168.43.1', port: 20884 });
      w.run(100);
    }
    expect(w.ds.hubView().link.state).toBe('refusedOtherDs');

    const v = new ModeDWorld({ rc: { robocolVersion: 123 } });
    v.ds.start();
    v.run(3000);
    expect(v.ds.hubView().link.state).toBe('refusedVersion');
    expect(v.ds.hubView().rc.robocolVersion).toBe(123);
    expect(v.ds.hubView().link.says).toContain('Robocol 123');
  });
});

class ThrowingTracker extends HubStatusTracker {
  calls = 0;
  protected override handle(_e: LinkEvent): void {
    this.calls += 1;
    throw new Error('tracker bug');
  }
}

describe('a broken tracker never blocks a STOP', () => {
  it('a tracker that throws on every event leaves STOP acked and notified (Mode D)', () => {
    const w = new ModeDWorld({ rc: TELEMETRY });
    const bad = new ThrowingTracker({ link: w.ds.link, clock: w.clock });
    w.ready();
    w.ds.go();
    w.run(1000);
    expect(w.rc.actuatorsLive).toBe(true);
    w.ds.teamStop();
    w.run(200);
    expect(w.rc.actuatorsLive).toBe(false);
    const s = w.ds.view();
    expect(s.stopReceived).toBe(true);
    expect(s.opModeEnded).toBe(true);
    expect(bad.calls).toBeGreaterThan(10);
    expect(bad.view().packets.trackerErrors).toBe(bad.calls);
    expect(w.ds.hubView().packets.trackerErrors).toBe(0);
  });

  it('a throwing tracker attached first still lets later listeners hear the STOP ack', () => {
    const clock = new FakeClock();
    const net = new SimNet(clock);
    const rc = new FakeRc({ transport: net.endpoint('192.168.43.1', 20884), clock, telemetry: { batteryVolts: 12.6, linesWhileActive: true } });
    const link = new RcLink({ transport: net.endpoint('192.168.43.5', 20884), clock });
    const bad = new ThrowingTracker({ link, clock });
    const good = trackLink(link, { clock });
    const acks: string[] = [];
    link.on((e) => {
      if (e.t === 'ack') acks.push(e.handle.extra);
    });
    const step = (ms: number) => {
      for (let i = 0; i < ms; i += 2) {
        clock.advance(2);
        net.tick();
        rc.tick();
        link.tick();
        good.tick();
        net.tick();
      }
    };
    link.start();
    step(1000);
    expect(link.ready).toBe(true);
    link.sendCommand('CMD_INIT_OP_MODE', 'Auto Near');
    step(500);
    expect(rc.actuatorsLive).toBe(true);
    link.stop();
    step(200);
    expect(rc.actuatorsLive).toBe(false);
    expect(acks).toContain(STOP_OPMODE);
    expect(bad.calls).toBeGreaterThan(0);
    expect(good.view().telemetry.lines).toContain('Status : INIT');
    expect(good.view().telemetry.stopped).toBe(true);
    expect(good.view().link.state).toBe('paired');
    good.dispose();
    const before = good.view().packets.telemetry;
    step(1000);
    expect(good.view().packets.telemetry).toBe(before);
  });
});

describe('telemetry is display only', () => {
  it('the station state is the same with and without telemetry for the same match', () => {
    const play = (withTelemetry: boolean) => {
      const w = new ModeDWorld(withTelemetry ? { rc: { ...TELEMETRY, faults: { systemWarning: 'Expansion Hub 2 not responding' } } } : {});
      w.ready();
      w.ds.go();
      w.runToMatchTime(10_000);
      w.ds.teamStop();
      w.runToMatchTime(40_000);
      return { state: w.ds.runner.state, commands: w.log.ofType('desk.robot.ftc.command'), telemetrySent: w.rc.counters.telemetrySent };
    };
    const a = play(false);
    const b = play(true);
    expect(a.telemetrySent).toBe(0);
    expect(b.telemetrySent).toBeGreaterThan(50);
    expect(b.state).toEqual(a.state);
    expect(b.commands).toEqual(a.commands);
  });
});
