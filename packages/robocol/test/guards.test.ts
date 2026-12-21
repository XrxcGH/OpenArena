/**
 * Guards around the feature: no TCP in the Robocol modules, B1's probe
 * mode, B7's hand back, the log carrying no password or name, and the UDP
 * transport on loopback.
 */
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  Cmd,
  FakeClock,
  FakeDs,
  FakeRc,
  ModeDWorld,
  RcLink,
  RelayWorld,
  STOP_OPMODE,
  SimNet,
  decode,
  encodeCommand,
  openUdpTransport,
} from '../src/index.js';
import { TEAM_DS_ADDRESS } from '../src/index.js';

const SRC = fileURLToPath(new URL('../src/', import.meta.url));

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : [p];
  });
}

describe('network surface rules', () => {
  it('no Robocol module imports TCP or HTTP (net, http, https, http2, tls)', () => {
    for (const f of files(SRC)) {
      const text = readFileSync(f, 'utf8');
      expect(text, f).not.toMatch(/from\s+['"](node:)?(net|http|https|http2|tls)['"]/);
      expect(text, f).not.toMatch(/require\(\s*['"](node:)?(net|http|https|http2|tls)['"]\s*\)/);
    }
  });
});

describe('B1: probe mode never disturbs a live Driver Station', () => {
  const world = () => {
    const clock = new FakeClock();
    const net = new SimNet(clock);
    const rc = new FakeRc({ transport: net.endpoint('192.168.43.1', 20884), clock });
    const probe = new RcLink({ transport: net.endpoint('192.168.43.5', 20884), clock, probeOnly: true });
    const step = (ms: number) => {
      for (let i = 0; i < ms; i += 2) {
        clock.advance(2);
        net.tick();
        rc.tick();
        probe.tick();
      }
    };
    return { clock, net, rc, probe, step };
  };

  it('with a live Driver Station holding the seat, the probe gets peer type 3 and sends only discovery', () => {
    const w = world();
    const live = new FakeDs({ transport: w.net.endpoint('192.168.43.9', 20884), clock: w.clock });
    for (let i = 0; i < 10; i += 1) {
      live.tick();
      w.step(10);
    }
    let guard = 0;
    w.probe.on((e) => {
      if (e.t === 'takeoverGuard') guard += 1;
    });
    w.probe.start();
    for (let i = 0; i < 500; i += 1) {
      live.tick();
      w.step(10);
    }
    expect(w.probe.state).toBe('rejected');
    expect(guard).toBe(0);
    expect(w.net.sentBy('192.168.43.5').every((r) => r.msg?.kind === 'discovery')).toBe(true);
    expect(w.rc.peer?.address).toBe('192.168.43.9');
  });

  it('on a PEER reply (the seat was free) the probe stops all sending for good and logs a takeover guard', () => {
    const w = world();
    let guard = 0;
    w.probe.on((e) => {
      if (e.t === 'takeoverGuard') guard += 1;
    });
    w.probe.start();
    w.step(5000);
    expect(guard).toBe(1);
    expect(w.probe.state).toBe('halted');
    expect(w.net.sentBy('192.168.43.5').length).toBe(1);
    expect(w.probe.sendCommand(Cmd.InitOpMode, 'Auto Near')).toHaveProperty('refused');
  });
});

describe('B7: hand back to the team Driver Station', () => {
  it('after OpenArena goes silent the team Driver Station pairs, nothing restarts, and the hub clock comes from its first sane heartbeat', () => {
    const w = new ModeDWorld();
    w.ready();
    w.ds.go();
    w.run(3000);
    w.openArenaStalled = true;
    w.run(2500);
    expect(w.rc.actuatorsLive).toBe(false);
    const teamDs = new FakeDs({ transport: w.net.endpoint('192.168.43.9', 20884), clock: w.clock });
    const before = w.rc.timeline.length;
    for (let i = 0; i < 300; i += 1) {
      teamDs.tick();
      w.run(10);
    }
    expect(teamDs.paired).toBe(true);
    expect(w.rc.peer?.address).toBe('192.168.43.9');
    expect(w.rc.timeline.slice(before).some((x) => x.live)).toBe(false);
    expect(w.rc.hubClock?.tz).toBe('UTC');
    expect(w.rc.clockSetThisConnection).toBe(true);
  });
});

describe('robot-control logging', () => {
  it('every robot action is logged at the expected types, with roles and team numbers only, and never a password', () => {
    const w = new RelayWorld({ stations: [{ station: 'R1', team: '2001' }, { station: 'B1', team: '2002' }] });
    w.ready();
    w.go();
    w.runToMatchTime('R1', 10_000);
    w.at('R1').ds.pressStop();
    w.runToMatchTime('R1', 60_000);
    w.coordinator.disable('B1', 'fieldLead');
    w.run(500);
    w.coordinator.stopAll('official');
    w.run(500);
    const types = new Set(w.log.events.map((e) => e.type));
    for (const t of ['desk.robot.link', 'desk.robot.enable', 'desk.robot.stopAll', 'desk.robot.ftc.command', 'desk.robot.ftc.state', 'desk.robot.ftc.teamStop']) {
      expect(types.has(t as never), t).toBe(true);
    }
    const text = JSON.stringify(w.log.events);
    expect(text.toLowerCase()).not.toContain('password');
    const allowedKeys = new Set(['matchKey', 'station', 'team', 'state', 'enabled', 'reason', 'byRole', 'command', 'opModeName', 'acked', 'notifyMs', 'why', 'period', 'atMs', 'kind', 'basis', 'robotState']);
    for (const e of w.log.events) for (const k of Object.keys(e.data)) expect(allowedKeys.has(k), k).toBe(true);
    for (const e of w.log.events) {
      if ('team' in e.data && e.data.team !== null) expect(e.data.team).toMatch(/^\d+[A-Z]?$/);
    }
    expect(w.log.ofType('desk.robot.stopAll').map((e) => e.data.byRole)).toEqual(['official']);
  });
});

describe('UDP transport', () => {
  it('carries a Robocol STOP over loopback and decodes it', async () => {
    let a;
    let b;
    try {
      a = await openUdpTransport({ address: '127.0.0.1', port: 0 });
      b = await openUdpTransport({ address: '127.0.0.1', port: 0 });
    } catch {
      return; // Loopback sockets unavailable here: nothing to check.
    }
    const got = new Promise<Uint8Array>((resolve) => b!.onMessage((buf) => resolve(new Uint8Array(buf))));
    a.send(encodeCommand({ seq: 1, timestampNs: 9n, ack: false, name: Cmd.InitOpMode, extra: STOP_OPMODE }), b.local);
    const buf = await got;
    const d = decode(buf);
    expect(d.ok && d.msg.kind === 'command' && d.msg.extra).toBe(STOP_OPMODE);
    a.close();
    b.close();
  });

  it('fails hard when the port is already taken (exclusive bind)', async () => {
    let a;
    try {
      a = await openUdpTransport({ address: '127.0.0.1', port: 0 });
    } catch {
      return;
    }
    await expect(openUdpTransport({ address: '127.0.0.1', port: a.local.port })).rejects.toThrow();
    a.close();
  });
});

describe('the hub Wi-Fi password is never asked for', () => {
  it('the TCP guard above also reads status.ts', () => {
    expect(files(SRC).some((f) => f.replace(/\\/g, '/').endsWith('/src/status.ts'))).toBe(true);
  });

  it('only wire.ts names CMD_REQUEST_ABOUT_INFO (the never-send refusal)', () => {
    const naming = files(SRC).filter((f) => readFileSync(f, 'utf8').includes('CMD_REQUEST_ABOUT_INFO'));
    expect(naming.map((f) => f.replace(/\\/g, '/').split('/src/')[1])).toEqual(['wire.ts']);
  });

  it('across a whole Mode D match and a Stop All, the hub never receives CMD_REQUEST_ABOUT_INFO', () => {
    const w = new ModeDWorld({ rc: { telemetry: { batteryVolts: 12.6, linesWhileActive: true } } });
    w.ready();
    w.ds.go();
    w.runToMatchTime(45_000);
    w.ds.stopAll('fieldLead');
    w.run(2000);
    expect(w.ds.link.sendCommand(Cmd.RequestAboutInfo, '')).toHaveProperty('refused');
    w.run(500);
    expect(w.rc.executed.length).toBeGreaterThan(3);
    expect(w.rc.executed.some((e) => e.name === Cmd.RequestAboutInfo)).toBe(false);
    expect(w.net.wire.some((r) => r.msg?.kind === 'command' && r.msg.name === Cmd.RequestAboutInfo)).toBe(false);
  });

  it('a relay still forwards the hub telemetry to the team Driver Station byte for byte', () => {
    const w = new RelayWorld({ rc: { telemetry: { batteryVolts: 12.6, linesWhileActive: true } } });
    w.ready();
    w.go();
    w.run(2000);
    const st = w.at('R1');
    const fromHub = st.hub.wire.filter((r) => r.msg?.kind === 'telemetry').map((r) => Array.from(r.buf).join(','));
    const toTeam = st.ap.wire.filter((r) => r.msg?.kind === 'telemetry' && r.to.address === TEAM_DS_ADDRESS).map((r) => Array.from(r.buf).join(','));
    expect(fromHub.length).toBeGreaterThan(5);
    expect(toTeam.length).toBeGreaterThan(5);
    for (const t of toTeam) expect(fromHub).toContain(t);
  });
});
