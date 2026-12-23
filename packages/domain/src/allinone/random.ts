/** Seeded randomness, so a restore, a replay, or a second machine gives the same schedule draft and tiebreakers. */

import { createSeededRandom } from '@openarena/event-log';

/** FNV-1a, 32 bits. */
export function hashString(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

export function seededRandom(seed: string | number): () => number {
  return createSeededRandom(typeof seed === 'number' ? seed : hashString(seed));
}

export function randomInt(rand: () => number, below: number): number {
  return Math.floor(rand() * below);
}

/** A shuffled copy (Fisher-Yates). */
export function shuffled<T>(items: readonly T[], rand: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = randomInt(rand, i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}
