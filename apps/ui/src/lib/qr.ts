/**
 * A small QR code encoder for the "open on tablets" screen: byte mode,
 * error correction level M, versions 1 to 10 (up to 213 bytes, plenty for
 * an address). Written for OpenArena from the QR code standard (ISO/IEC
 * 18004); no third-party code, nothing loads from the internet.
 */

/** Error correction per version at level M: [ec codewords per block, blocks in group 1, data codewords each, blocks in group 2, data codewords each]. */
const EC_M: ReadonlyArray<readonly [number, number, number, number, number]> = [
  [10, 1, 16, 0, 0],
  [16, 1, 28, 0, 0],
  [26, 1, 44, 0, 0],
  [18, 2, 32, 0, 0],
  [24, 2, 43, 0, 0],
  [16, 4, 27, 0, 0],
  [18, 4, 31, 0, 0],
  [22, 2, 38, 2, 39],
  [22, 3, 36, 2, 37],
  [26, 4, 43, 1, 44],
];

const ALIGN: ReadonlyArray<readonly number[]> = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
const REMAINDER_BITS = [0, 7, 7, 7, 7, 7, 0, 0, 0, 0];
/** Format bits for level M. */
const ECL_M_BITS = 0;

// ---------------------------------------------------------------------------
// GF(256) and Reed-Solomon
// ---------------------------------------------------------------------------

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
{
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    EXP[i] = x;
    LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) EXP[i] = EXP[i - 255]!;
}

function gfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : EXP[LOG[a]! + LOG[b]!]!;
}

/** The generator polynomial of the given degree, highest power first, leading 1 omitted. */
function generator(degree: number): number[] {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] = next[j]! ^ poly[j]!;
      next[j + 1] = next[j + 1]! ^ gfMul(poly[j]!, EXP[i]!);
    }
    poly = next;
  }
  return poly.slice(1);
}

/** Reed-Solomon error correction codewords for `data`. */
export function reedSolomon(data: readonly number[], degree: number): number[] {
  const gen = generator(degree);
  const rem = new Array<number>(degree).fill(0);
  for (const b of data) {
    const factor = b ^ rem.shift()!;
    rem.push(0);
    for (let i = 0; i < degree; i += 1) rem[i] = rem[i]! ^ gfMul(gen[i]!, factor);
  }
  return rem;
}

// ---------------------------------------------------------------------------
// Encoding
// ---------------------------------------------------------------------------

export interface QrCode {
  version: number;
  size: number;
  mask: number;
  /** modules[y][x], true for dark. */
  modules: boolean[][];
}

function capacityBytes(version: number): number {
  const [, g1, d1, g2, d2] = EC_M[version - 1]!;
  const dataBits = (g1 * d1 + g2 * d2) * 8;
  return Math.floor((dataBits - 4 - (version >= 10 ? 16 : 8)) / 8);
}

function dataCodewords(bytes: Uint8Array, version: number): number[] {
  const [, g1, d1, g2, d2] = EC_M[version - 1]!;
  const total = g1 * d1 + g2 * d2;
  const bits: number[] = [];
  const push = (v: number, n: number) => {
    for (let i = n - 1; i >= 0; i -= 1) bits.push((v >>> i) & 1);
  };
  push(0b0100, 4);
  push(bytes.length, version >= 10 ? 16 : 8);
  for (const b of bytes) push(b, 8);
  push(0, Math.min(4, total * 8 - bits.length));
  while (bits.length % 8 !== 0) bits.push(0);
  const out: number[] = [];
  for (let i = 0; i < bits.length; i += 8) out.push(bits.slice(i, i + 8).reduce((a, b) => (a << 1) | b, 0));
  for (let pad = 0xec; out.length < total; pad ^= 0xec ^ 0x11) out.push(pad);
  return out;
}

/** Splits into blocks, adds error correction, and interleaves, as the standard lays out. */
export function interleave(data: readonly number[], version: number): number[] {
  const [ec, g1, d1, g2, d2] = EC_M[version - 1]!;
  const blocks: number[][] = [];
  let k = 0;
  for (let i = 0; i < g1; i += 1, k += d1) blocks.push(data.slice(k, k + d1));
  for (let i = 0; i < g2; i += 1, k += d2) blocks.push(data.slice(k, k + d2));
  const ecc = blocks.map((b) => reedSolomon(b, ec));
  const out: number[] = [];
  const maxData = Math.max(d1, d2);
  for (let i = 0; i < maxData; i += 1) for (const b of blocks) if (i < b.length) out.push(b[i]!);
  for (let i = 0; i < ec; i += 1) for (const e of ecc) out.push(e[i]!);
  return out;
}

class Grid {
  modules: boolean[][];
  isFunction: boolean[][];
  constructor(readonly size: number) {
    this.modules = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
    this.isFunction = Array.from({ length: size }, () => new Array<boolean>(size).fill(false));
  }
  setFunction(x: number, y: number, dark: boolean): void {
    this.modules[y]![x] = dark;
    this.isFunction[y]![x] = true;
  }
}

function formatBits(mask: number): number {
  const data = (ECL_M_BITS << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function versionBits(version: number): number {
  let rem = version;
  for (let i = 0; i < 12; i += 1) rem = (rem << 1) ^ ((rem >>> 11) * 0x1f25);
  return (version << 12) | rem;
}

const bit = (v: number, i: number) => ((v >>> i) & 1) !== 0;

function drawFormat(g: Grid, mask: number): void {
  const bits = formatBits(mask);
  for (let i = 0; i <= 5; i += 1) g.setFunction(8, i, bit(bits, i));
  g.setFunction(8, 7, bit(bits, 6));
  g.setFunction(8, 8, bit(bits, 7));
  g.setFunction(7, 8, bit(bits, 8));
  for (let i = 9; i < 15; i += 1) g.setFunction(14 - i, 8, bit(bits, i));
  for (let i = 0; i < 8; i += 1) g.setFunction(g.size - 1 - i, 8, bit(bits, i));
  for (let i = 8; i < 15; i += 1) g.setFunction(8, g.size - 15 + i, bit(bits, i));
  g.setFunction(8, g.size - 8, true);
}

function drawFunctionPatterns(g: Grid, version: number): void {
  const n = g.size;
  for (let i = 0; i < n; i += 1) {
    g.setFunction(6, i, i % 2 === 0);
    g.setFunction(i, 6, i % 2 === 0);
  }
  for (const [cx, cy] of [
    [3, 3],
    [n - 4, 3],
    [3, n - 4],
  ] as const) {
    for (let dy = -4; dy <= 4; dy += 1) {
      for (let dx = -4; dx <= 4; dx += 1) {
        const d = Math.max(Math.abs(dx), Math.abs(dy));
        const x = cx + dx;
        const y = cy + dy;
        if (x >= 0 && x < n && y >= 0 && y < n) g.setFunction(x, y, d !== 2 && d !== 4);
      }
    }
  }
  const pos = ALIGN[version - 1]!;
  const last = pos.length - 1;
  for (let i = 0; i < pos.length; i += 1) {
    for (let j = 0; j < pos.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === last) || (i === last && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy += 1) for (let dx = -2; dx <= 2; dx += 1) g.setFunction(pos[i]! + dx, pos[j]! + dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
  }
  drawFormat(g, 0);
  if (version >= 7) {
    const bits = versionBits(version);
    for (let i = 0; i < 18; i += 1) {
      const a = n - 11 + (i % 3);
      const b = Math.floor(i / 3);
      g.setFunction(a, b, bit(bits, i));
      g.setFunction(b, a, bit(bits, i));
    }
  }
}

/** Visits the data modules in placement order (two-column zigzag from the bottom right, skipping the timing column). */
export function forEachDataModule(size: number, isFunction: boolean[][], visit: (x: number, y: number) => void): void {
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      for (let j = 0; j < 2; j += 1) {
        const x = right - j;
        const upward = ((right + 1) & 2) === 0;
        const y = upward ? size - 1 - vert : vert;
        if (!isFunction[y]![x]) visit(x, y);
      }
    }
  }
}

export function maskApplies(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(x / 3) + Math.floor(y / 2)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function penalty(m: boolean[][]): number {
  const n = m.length;
  let score = 0;
  // Runs of five or more in a row or column.
  for (let pass = 0; pass < 2; pass += 1) {
    for (let a = 0; a < n; a += 1) {
      let run = 1;
      for (let b = 1; b < n; b += 1) {
        const cur = pass === 0 ? m[a]![b] : m[b]![a];
        const prev = pass === 0 ? m[a]![b - 1] : m[b - 1]![a];
        if (cur === prev) run += 1;
        else {
          if (run >= 5) score += run - 2;
          run = 1;
        }
      }
      if (run >= 5) score += run - 2;
    }
  }
  // 2 by 2 blocks of one color.
  for (let y = 0; y < n - 1; y += 1) for (let x = 0; x < n - 1; x += 1) if (m[y]![x] === m[y]![x + 1] && m[y]![x] === m[y + 1]![x] && m[y]![x] === m[y + 1]![x + 1]) score += 3;
  // Finder-like patterns.
  const pat = [true, false, true, true, true, false, true];
  for (let y = 0; y < n; y += 1) {
    for (let x = 0; x + 7 <= n; x += 1) {
      const row = pat.every((p, i) => m[y]![x + i] === p);
      const col = pat.every((p, i) => m[x + i]![y] === p);
      const lightAround = (get: (k: number) => boolean | undefined, start: number) => [1, 2, 3, 4].every((k) => !get(start - k)) || [1, 2, 3, 4].every((k) => !get(start + 6 + k));
      if (row && lightAround((k) => m[y]![k], x)) score += 40;
      if (col && lightAround((k) => m[k]?.[y], x)) score += 40;
    }
  }
  // Balance of dark and light.
  const dark = m.reduce((a, r) => a + r.filter(Boolean).length, 0);
  score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return score;
}

/** Encodes text (UTF-8) as a QR code at level M. Throws when it does not fit in version 10. */
export function encodeQr(text: string, forceMask?: number): QrCode {
  const bytes = new TextEncoder().encode(text);
  let version = 1;
  while (version <= 10 && capacityBytes(version) < bytes.length) version += 1;
  if (version > 10) throw new Error('That address is too long for the code.');
  const size = version * 4 + 17;
  const codewords = interleave(dataCodewords(bytes, version), version);
  const bits: boolean[] = [];
  for (const c of codewords) for (let i = 7; i >= 0; i -= 1) bits.push(bit(c, i));
  for (let i = 0; i < REMAINDER_BITS[version - 1]!; i += 1) bits.push(false);

  const base = new Grid(size);
  drawFunctionPatterns(base, version);
  let k = 0;
  forEachDataModule(size, base.isFunction, (x, y) => {
    base.modules[y]![x] = bits[k++] ?? false;
  });

  let best: QrCode | null = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask += 1) {
    if (forceMask !== undefined && mask !== forceMask) continue;
    const g = new Grid(size);
    g.modules = base.modules.map((r) => [...r]);
    g.isFunction = base.isFunction.map((r) => [...r]);
    forEachDataModule(size, g.isFunction, (x, y) => {
      if (maskApplies(mask, x, y)) g.modules[y]![x] = !g.modules[y]![x];
    });
    drawFormat(g, mask);
    const s = penalty(g.modules);
    if (s < bestScore) {
      bestScore = s;
      best = { version, size, mask, modules: g.modules };
    }
  }
  return best!;
}

/** The format bits for a mask at level M, for tests. */
export const qrFormatBits = formatBits;
/** The version bits, for tests. */
export const qrVersionBits = versionBits;

/** An SVG path that draws the dark modules, one unit per module, with a 4-module quiet zone. */
export function qrSvgPath(code: QrCode): string {
  const parts: string[] = [];
  code.modules.forEach((row, y) => {
    row.forEach((dark, x) => {
      if (dark) parts.push(`M${x + 4} ${y + 4}h1v1h-1z`);
    });
  });
  return parts.join('');
}
