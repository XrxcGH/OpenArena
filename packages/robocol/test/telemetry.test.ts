/**
 * TELEMETRY decoding (display only), against a golden vector built by hand
 * from the SDK 12.0 TelemetryMessage layout.
 */
import { describe, expect, it } from 'vitest';
import { HEADER_BYTES, decode, decodeTelemetry, encodeTelemetry, seededRandom, type TelemetryMsg } from '../src/index.js';

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

// header: type 5, payload length 75, seq 7
const GOLDEN = new Uint8Array([
  0x05, 0x00, 0x4b, 0x00, 0x07,
  // timestamp (wall ms, int64)
  0x00, 0x00, 0x01, 0x93, 0xc4, 0x5a, 0x2b, 0x10,
  // sorted, robot state, tag length
  0x00, 0x02, 0x00,
  // string count
  0x02,
  // NUL + U+0180 key (3 bytes of UTF-8), then the composed line
  0x00, 0x03, 0x00, 0xc6, 0x80, 0x00, 0x10, ...ascii('Status : Running'),
  0x00, 0x15, ...ascii('$Robot$Battery$Level$'), 0x00, 0x05, ...ascii('12.53'),
  // number count, then { key, float32 1.5 }
  0x01,
  0x00, 0x03, ...ascii('arm'), 0x3f, 0xc0, 0x00, 0x00,
]);

const GOLDEN_MSG: TelemetryMsg = {
  timestampMs: 0x0000_0193_c45a_2b10,
  sorted: false,
  robotState: 2,
  tag: '',
  strings: [
    ['\u0000\u0180', 'Status : Running'],
    ['$Robot$Battery$Level$', '12.53'],
  ],
  numbers: [['arm', 1.5]],
};

describe('decodeTelemetry', () => {
  it('reads the golden vector', () => {
    expect(GOLDEN.length).toBe(HEADER_BYTES + 75);
    const d = decode(GOLDEN);
    expect(d.ok && d.msg.kind).toBe('telemetry');
    if (!d.ok || d.msg.kind !== 'telemetry') throw new Error('not telemetry');
    expect(d.msg.seq).toBe(7);
    const t = decodeTelemetry(d.msg.payload);
    expect(t).toEqual({ ok: true, telemetry: GOLDEN_MSG });
  });

  it('encodes the golden vector byte for byte, and round-trips', () => {
    expect(Array.from(encodeTelemetry({ ...GOLDEN_MSG, seq: 7 }))).toEqual(Array.from(GOLDEN));
    const msg: TelemetryMsg = { timestampMs: 1_766_250_000_000, sorted: true, robotState: -1, tag: 'tag', strings: [['a', 'b'], ['', '']], numbers: [['x', -2.25]] };
    const buf = encodeTelemetry({ ...msg, seq: 1 });
    expect(buf[HEADER_BYTES + 9]).toBe(0xff);
    expect(decodeTelemetry(buf.subarray(HEADER_BYTES))).toEqual({ ok: true, telemetry: msg });
  });

  it('refuses entries past the SDK limits', () => {
    const many = Array.from({ length: 256 }, (_, i): [string, string] => [`k${i}`, 'v']);
    expect(() => encodeTelemetry({ ...GOLDEN_MSG, strings: many, seq: 1 })).toThrow(RangeError);
    expect(() => encodeTelemetry({ ...GOLDEN_MSG, strings: [['k'.repeat(65_536), 'v']], seq: 1 })).toThrow(RangeError);
  });

  it('fails, never throws, when cut short at any byte, and on a trailing byte', () => {
    const payload = GOLDEN.subarray(HEADER_BYTES);
    for (let n = 0; n < payload.length; n += 1) {
      const r = decodeTelemetry(payload.subarray(0, n));
      expect(r.ok, `cut at ${n}`).toBe(false);
    }
    const longer = new Uint8Array(payload.length + 1);
    longer.set(payload);
    expect(decodeTelemetry(longer)).toEqual({ ok: false, reason: 'telemetry has trailing bytes' });
  });

  it('never throws on 20,000 random payloads', () => {
    const rnd = seededRandom(5);
    for (let i = 0; i < 20_000; i += 1) {
      const len = Math.floor(rnd() * 96);
      const buf = new Uint8Array(len);
      for (let j = 0; j < len; j += 1) buf[j] = Math.floor(rnd() * 256);
      // Half of them start from the golden payload with one byte changed.
      const input = i % 2 === 0 ? buf : (() => {
        const g = GOLDEN.slice(HEADER_BYTES);
        g[Math.floor(rnd() * g.length)] = Math.floor(rnd() * 256);
        return g;
      })();
      expect(() => decodeTelemetry(input)).not.toThrow();
    }
  });

  it('decodes bad UTF-8 with a replacement character and stays readable (display only)', () => {
    const buf = encodeTelemetry({ ...GOLDEN_MSG, strings: [['k', 'ab']], numbers: [], seq: 1 });
    const payload = buf.slice(HEADER_BYTES);
    payload[payload.length - 3] = 0xff; // 'a' becomes an invalid byte (the last byte is the number count)
    const r = decodeTelemetry(payload);
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.telemetry.strings[0]![1]).toBe('\ufffdb');
  });
});
