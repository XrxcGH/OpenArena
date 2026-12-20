/**
 * Sortable unique ids (ULID): 48-bit millisecond time plus 80 random bits,
 * Crockford base 32. Ids made in the same millisecond by one generator stay
 * sortable because the random part increments.
 */

const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

export type RandomBytes = (length: number) => Uint8Array;

const defaultRandom: RandomBytes = (length) => {
  const bytes = new Uint8Array(length);
  globalThis.crypto.getRandomValues(bytes);
  return bytes;
};

export interface UlidFactory {
  (now?: number): string;
}

/** Makes a monotonic ULID generator. Pass `random` to make ids reproducible in tests. */
export function createUlidFactory(random: RandomBytes = defaultRandom): UlidFactory {
  let lastTime = -1;
  let lastRandom: number[] = [];
  return (now: number = Date.now()) => {
    if (now === lastTime) {
      lastRandom = increment(lastRandom);
    } else {
      lastTime = now;
      lastRandom = Array.from(random(10));
    }
    return encodeTime(now) + encodeRandom(lastRandom);
  };
}

/** A process-wide generator. */
export const ulid: UlidFactory = createUlidFactory();

/** The millisecond time a ULID carries. */
export function ulidTime(id: string): number {
  let time = 0;
  for (const char of id.slice(0, 10)) {
    const index = ALPHABET.indexOf(char);
    if (index < 0) throw new Error(`Not a ULID: ${id}`);
    time = time * 32 + index;
  }
  return time;
}

export const ULID_PATTERN = /^[0-9A-HJKMNP-TV-Z]{26}$/;

function encodeTime(time: number): string {
  if (time < 0 || time > 2 ** 48 - 1) throw new RangeError('ULID time out of range.');
  let out = '';
  let rest = time;
  for (let i = 0; i < 10; i += 1) {
    out = ALPHABET[rest % 32] + out;
    rest = Math.floor(rest / 32);
  }
  return out;
}

function encodeRandom(bytes: number[]): string {
  // 80 bits as 16 base-32 characters.
  let bits = '';
  for (const byte of bytes) bits += byte.toString(2).padStart(8, '0');
  let out = '';
  for (let i = 0; i < 80; i += 5) out += ALPHABET[parseInt(bits.slice(i, i + 5), 2)];
  return out;
}

function increment(bytes: number[]): number[] {
  const next = bytes.slice();
  for (let i = next.length - 1; i >= 0; i -= 1) {
    const value = (next[i] ?? 0) + 1;
    if (value <= 255) {
      next[i] = value;
      return next;
    }
    next[i] = 0;
  }
  throw new Error('ULID random part overflowed within one millisecond.');
}
