import { describe, expect, it } from 'vitest';
import {
  Cmd,
  MsgType,
  PeerType,
  STOP_OPMODE,
  decode,
  encodeAck,
  encodeCommand,
  encodeDiscovery,
  encodeHeartbeat,
  isStopCommand,
  isSystemOpMode,
  seededRandom,
  toHex,
} from '../src/index.js';

const hex = (s: string) => Uint8Array.from(s.split(/\s+/).filter(Boolean).map((b) => Number.parseInt(b, 16)));
const ascii = (s: string) => Array.from(new TextEncoder().encode(s), (b) => b.toString(16).padStart(2, '0')).join(' ');

describe('Robocol wire golden vectors (B0)', () => {
  it('encodes the STOP command byte for byte', () => {
    const buf = encodeCommand({ seq: 5, timestampNs: 0x0102030405060708n, ack: false, name: Cmd.InitOpMode, extra: STOP_OPMODE });
    expect(buf.length).toBe(46);
    expect(toHex(buf)).toBe(`04 00 29 00 05 01 02 03 04 05 06 07 08 00 00 10 ${ascii('CMD_INIT_OP_MODE')} 00 0c ${ascii('$Stop$Robot$')}`);
  });

  it('encodes the STOP ack byte for byte', () => {
    const buf = encodeAck({ seq: 5, timestampNs: 0x0102030405060708n, name: Cmd.InitOpMode });
    expect(buf.length).toBe(32);
    expect(toHex(buf)).toBe(`04 00 1b 00 05 01 02 03 04 05 06 07 08 01 00 10 ${ascii('CMD_INIT_OP_MODE')}`);
  });

  it('encodes discovery byte for byte', () => {
    expect(toHex(encodeDiscovery({ seq: 0 }))).toBe('03 00 0a 7c 01 00 00 09 07 ea 0c 00 00');
  });

  it('encodes a heartbeat with a 19-byte zone as 58 bytes', () => {
    const buf = encodeHeartbeat({ seq: 7, timestampNs: 1n, robotState: 0, t0: 1_790_000_000_000, t1: 0, t2: 0, tz: 'America/Los_Angeles' });
    expect(buf.length).toBe(58);
    expect(toHex(buf.subarray(0, 3))).toBe('01 00 35');
  });

  it('round-trips every message kind', () => {
    const stop = decode(encodeCommand({ seq: 9, timestampNs: 42n, ack: false, name: Cmd.InitOpMode, extra: STOP_OPMODE }));
    expect(stop).toMatchObject({ ok: true, msg: { kind: 'command', seq: 9, timestampNs: 42n, ack: false, name: Cmd.InitOpMode, extra: STOP_OPMODE } });
    expect(stop.ok && isStopCommand(stop.msg)).toBe(true);
    const runStop = decode(encodeCommand({ seq: 1, timestampNs: 3n, ack: false, name: Cmd.RunOpMode, extra: STOP_OPMODE }));
    expect(runStop.ok && isStopCommand(runStop.msg)).toBe(true);
    const ack = decode(encodeAck({ seq: 9, timestampNs: 42n, name: Cmd.InitOpMode }));
    expect(ack).toMatchObject({ ok: true, msg: { kind: 'command', ack: true, extra: null } });
    expect(ack.ok && isStopCommand(ack.msg)).toBe(false);
    const disc = decode(encodeDiscovery({ seq: 3, peerType: PeerType.RejectedOtherDs }));
    expect(disc).toMatchObject({ ok: true, msg: { kind: 'discovery', version: 124, peerType: 3, sdk: { month: 9, year: 2026, major: 12, minor: 0 } } });
    const hb = decode(encodeHeartbeat({ seq: 2, timestampNs: -5n, robotState: -1, t0: 10, t1: 20, t2: 30, tz: 'UTC' }));
    expect(hb).toMatchObject({ ok: true, msg: { kind: 'heartbeat', timestampNs: -5n, robotState: -1, t0: 10, t1: 20, t2: 30, tz: 'UTC' } });
    expect(decode(hex('02 00 00 00 01'))).toMatchObject({ ok: true, msg: { kind: 'gamepad' } });
    expect(decode(hex('06 00 01 00 01 00'))).toMatchObject({ ok: true, msg: { kind: 'keepalive' } });
    expect(decode(hex('09 00 00 00 01'))).toMatchObject({ ok: true, msg: { kind: 'empty', typeByte: 9 } });
  });

  it('names message types and peer types distinctly', () => {
    expect(MsgType.PeerDiscovery).toBe(3);
    expect(MsgType.Heartbeat).toBe(1);
    expect(PeerType.Peer).toBe(1);
    expect(PeerType.RejectedOtherDs).toBe(3);
  });

  it('knows system OpModes', () => {
    expect(isSystemOpMode(STOP_OPMODE)).toBe(true);
    expect(isSystemOpMode('$Manual$Control$')).toBe(true);
    expect(isSystemOpMode('Drive Main')).toBe(false);
    expect(isSystemOpMode('$')).toBe(false);
  });
});

describe('Robocol decoder refusals', () => {
  it('refuses truncated, oversized, and inconsistent datagrams without throwing', () => {
    expect(decode(new Uint8Array())).toMatchObject({ ok: false });
    expect(decode(hex('03 00 0a 7c'))).toMatchObject({ ok: false });
    expect(decode(hex('04 00 29 00'))).toMatchObject({ ok: false });
    expect(decode(new Uint8Array(70000))).toMatchObject({ ok: false, reason: 'oversized datagram' });
    const stop = encodeCommand({ seq: 5, timestampNs: 1n, ack: false, name: Cmd.InitOpMode, extra: STOP_OPMODE });
    expect(decode(stop.subarray(0, stop.length - 1))).toMatchObject({ ok: false });
    const bad = new Uint8Array(stop);
    bad[13] = 7;
    expect(decode(bad)).toMatchObject({ ok: false, reason: 'command ack flag is not 0 or 1' });
    const badUtf = new Uint8Array(stop);
    badUtf[16] = 0xff;
    expect(decode(badUtf)).toMatchObject({ ok: false, reason: 'command name is not UTF-8' });
  });

  it('never throws on 100,000 fuzzed inputs', () => {
    const rnd = seededRandom(20261220);
    const seeds = [
      encodeCommand({ seq: 5, timestampNs: 1n, ack: false, name: Cmd.InitOpMode, extra: STOP_OPMODE }),
      encodeAck({ seq: 5, timestampNs: 1n, name: Cmd.InitOpMode }),
      encodeDiscovery({ seq: 1 }),
      encodeHeartbeat({ seq: 2, timestampNs: 1n, robotState: 2, t0: 1, t1: 2, t2: 3, tz: 'UTC' }),
    ];
    let okCount = 0;
    for (let i = 0; i < 100_000; i += 1) {
      let buf: Uint8Array;
      if (i % 2 === 0) {
        buf = new Uint8Array(Math.floor(rnd() * 80));
        for (let j = 0; j < buf.length; j += 1) buf[j] = Math.floor(rnd() * 256);
      } else {
        const base = seeds[i % seeds.length]!;
        buf = new Uint8Array(base.subarray(0, Math.max(0, base.length - Math.floor(rnd() * 4))));
        const flips = 1 + Math.floor(rnd() * 3);
        for (let f = 0; f < flips && buf.length > 0; f += 1) buf[Math.floor(rnd() * buf.length)] = Math.floor(rnd() * 256);
      }
      const r = decode(buf);
      expect(typeof r.ok).toBe('boolean');
      if (r.ok) okCount += 1;
    }
    expect(okCount).toBeGreaterThan(0);
  });
});
