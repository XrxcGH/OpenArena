import { describe, expect, it } from 'vitest';
import { encodeQr, forEachDataModule, interleave, maskApplies, qrFormatBits, qrVersionBits, reedSolomon, type QrCode } from '../src/lib/qr.js';

/** A small reader for our own output: format bits, unmask, de-interleave, check error correction, and parse byte mode. */
function decode(code: QrCode): string {
  const m = code.modules;
  const n = code.size;
  let fmt = 0;
  const firstCopy: Array<[number, number]> = [];
  for (let i = 0; i <= 5; i += 1) firstCopy.push([8, i]);
  firstCopy.push([8, 7], [8, 8], [7, 8]);
  for (let i = 9; i < 15; i += 1) firstCopy.push([14 - i, 8]);
  firstCopy.forEach(([x, y], i) => {
    if (m[y]![x]) fmt |= 1 << i;
  });
  // Second copy must agree.
  let fmt2 = 0;
  for (let i = 0; i < 8; i += 1) if (m[8]![n - 1 - i]) fmt2 |= 1 << i;
  for (let i = 8; i < 15; i += 1) if (m[n - 15 + i]![8]) fmt2 |= 1 << i;
  expect(fmt2).toBe(fmt);
  const mask = ((fmt ^ 0x5412) >>> 10) & 7;
  expect(((fmt ^ 0x5412) >>> 13) & 3).toBe(0); // level M
  expect(qrFormatBits(mask)).toBe(fmt);

  // Function modules: rebuild by encoding a same-version code and reading isFunction from a blank pass.
  const isFunction = functionMap(code.version, n);
  const bits: boolean[] = [];
  forEachDataModule(n, isFunction, (x, y) => bits.push(m[y]![x]! !== maskApplies(mask, x, y)));
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | (b ? 1 : 0), 0));
  return bytes as unknown as string;
}

function functionMap(version: number, n: number): boolean[][] {
  // Every module the encoder never touches with data: compare two codes of the same version with different text.
  const a = encodeQr('a'.repeat(capacityFor(version)), 0);
  const b = encodeQr('b'.repeat(capacityFor(version)), 0);
  expect(a.version).toBe(version);
  const map = Array.from({ length: n }, () => new Array<boolean>(n).fill(false));
  // Positions that are identical across many inputs are function modules or coincidences; use known geometry instead.
  for (let y = 0; y < n; y += 1) for (let x = 0; x < n; x += 1) map[y]![x] = isFunctionModule(version, n, x, y);
  void b;
  return map;
}

function capacityFor(version: number): number {
  return [14, 26, 42, 62, 84, 106, 122, 152, 180, 213][version - 1]!;
}

const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
function isFunctionModule(version: number, n: number, x: number, y: number): boolean {
  if (x === 6 || y === 6) return true;
  if ((x < 9 && y < 9) || (x >= n - 8 && y < 9) || (x < 9 && y >= n - 8)) return true;
  const pos = ALIGN[version - 1]!;
  const last = pos.length - 1;
  for (let i = 0; i < pos.length; i += 1)
    for (let j = 0; j < pos.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      if (Math.abs(x - pos[i]!) <= 2 && Math.abs(y - pos[j]!) <= 2) return true;
    }
  if (version >= 7 && ((x >= n - 11 && x < n - 8 && y < 6) || (y >= n - 11 && y < n - 8 && x < 6))) return true;
  return false;
}

const EC: Array<[number, number, number, number, number]> = [
  [10, 1, 16, 0, 0], [16, 1, 28, 0, 0], [26, 1, 44, 0, 0], [18, 2, 32, 0, 0], [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0], [18, 4, 31, 0, 0], [22, 2, 38, 2, 39], [22, 3, 36, 2, 37], [26, 4, 43, 1, 44],
];

function readText(code: QrCode): string {
  const raw = decode(code) as unknown as number[];
  const [ec, g1, d1, g2, d2] = EC[code.version - 1]!;
  const blocks: number[][] = [];
  const sizes = [...new Array(g1).fill(d1), ...new Array(g2).fill(d2)] as number[];
  sizes.forEach(() => blocks.push([]));
  let k = 0;
  const maxD = Math.max(d1, d2);
  for (let i = 0; i < maxD; i += 1) sizes.forEach((s, b) => { if (i < s) blocks[b]!.push(raw[k++]!); });
  const eccs: number[][] = sizes.map(() => []);
  for (let i = 0; i < ec; i += 1) sizes.forEach((_s, b) => eccs[b]!.push(raw[k++]!));
  blocks.forEach((b, i) => expect(reedSolomon(b, ec)).toEqual(eccs[i]));
  const data = blocks.flat();
  const bits: number[] = [];
  for (const d of data) for (let i = 7; i >= 0; i -= 1) bits.push((d >> i) & 1);
  const take = (n: number) => bits.splice(0, n).reduce((a, b) => (a << 1) | b, 0);
  expect(take(4)).toBe(0b0100);
  const len = take(code.version >= 10 ? 16 : 8);
  const out: number[] = [];
  for (let i = 0; i < len; i += 1) out.push(take(8));
  return new TextDecoder().decode(new Uint8Array(out));
}

describe('QR encoder', () => {
  it('computes Reed-Solomon codewords that match the published HELLO WORLD 1-M example', () => {
    const data = [0x20, 0x5b, 0x0b, 0x78, 0xd1, 0x72, 0xdc, 0x4d, 0x43, 0x40, 0xec, 0x11, 0xec, 0x11, 0xec, 0x11];
    expect(reedSolomon(data, 10)).toEqual([0xc4, 0x23, 0x27, 0x77, 0xeb, 0xd7, 0xe7, 0xe2, 0x5d, 0x17]);
  });

  it('writes the standard format and version bits', () => {
    const table = ['101010000010010', '101000100100101', '101111001111100', '101101101001011', '100010111111001', '100000011001110', '100111110010111', '100101010100000'];
    table.forEach((bits, mask) => expect(qrFormatBits(mask).toString(2).padStart(15, '0')).toBe(bits));
    expect(qrVersionBits(7)).toBe(0x07c94);
    expect(qrVersionBits(10)).toBe(0x0a4d3);
  });

  it.each([
    'https://192.168.1.20:8720/',
    'https://10.20.30.40:8720/s/display/',
    'https://192.168.100.200:65535/s/score/?station=red1&field=field1',
    'x'.repeat(130),
    'y'.repeat(213),
  ])('round-trips %s through every check a reader makes', (text) => {
    const code = encodeQr(text);
    expect(code.size).toBe(code.version * 4 + 17);
    expect(readText(code)).toBe(text);
  });

  it('round-trips with every mask', () => {
    for (let mask = 0; mask < 8; mask += 1) expect(readText(encodeQr('https://192.168.1.20:8720/', mask))).toBe('https://192.168.1.20:8720/');
  });

  it('keeps the finder patterns and the dark module in place', () => {
    const c = encodeQr('https://192.168.1.20:8720/');
    const n = c.size;
    for (const [x, y] of [[0, 0], [n - 7, 0], [0, n - 7]] as const) {
      expect(c.modules[y]![x]).toBe(true);
      expect(c.modules[y + 1]![x + 1]).toBe(false);
      expect(c.modules[y + 3]![x + 3]).toBe(true);
    }
    expect(c.modules[n - 8]![8]).toBe(true);
  });

  it('interleaves blocks as the standard lays out', () => {
    const data = Array.from({ length: 76 }, (_, i) => i);
    const out = interleave(data, 8); // 2 blocks of 38 and 2 of 39
    const data2 = Array.from({ length: 2 * 38 + 2 * 39 }, (_, i) => i % 256);
    const out2 = interleave(data2, 8);
    // First codeword of each block in turn, then the second of each, and so on; the long blocks finish last.
    expect(out2.slice(0, 4)).toEqual([0, 38, 76, 115]);
    expect(out2[4 * 38]).toBe(76 + 38);
    expect(out2[4 * 38 + 1]).toBe(115 + 38);
    expect(out2.length).toBe(154 + 4 * 22);
    expect(out.length).toBeGreaterThan(0);
  });

  it('refuses text too long for version 10', () => {
    expect(() => encodeQr('z'.repeat(214))).toThrow(/too long/);
  });
});
