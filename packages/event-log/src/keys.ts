/**
 * Match keys (draft). One program-neutral form so every writer and reader
 * agrees: a level code, then the number, with the set when the level has
 * one. Examples: `qm12`, `pm3`, `sf2m1`, `f1m2`.
 *
 * The frozen contract may replace this with per-program key adapters; until
 * then every Fieldside writer uses this form.
 */

export const MATCH_LEVEL_CODES = {
  practice: 'pm',
  qualification: 'qm',
  playoff: 'sf',
  final: 'f',
  test: 'tm',
  scrimmage: 'xm',
} as const;

export type MatchLevelName = keyof typeof MATCH_LEVEL_CODES;

export interface MatchKeyParts {
  level: MatchLevelName;
  number: number;
  set?: number;
}

const CODE_TO_LEVEL = Object.fromEntries(
  Object.entries(MATCH_LEVEL_CODES).map(([level, code]) => [code, level]),
) as Record<string, MatchLevelName>;

export function formatMatchKey(parts: MatchKeyParts): string {
  const code = MATCH_LEVEL_CODES[parts.level];
  if (!Number.isInteger(parts.number) || parts.number < 1) {
    throw new RangeError('A match number is a whole number from 1.');
  }
  if (parts.set !== undefined) {
    if (!Number.isInteger(parts.set) || parts.set < 1) throw new RangeError('A set number is a whole number from 1.');
    return `${code}${parts.set}m${parts.number}`;
  }
  return `${code}${parts.number}`;
}

export function parseMatchKey(key: string): MatchKeyParts | null {
  const withSet = /^([a-z]+?)(\d+)m(\d+)$/.exec(key);
  if (withSet) {
    const level = CODE_TO_LEVEL[withSet[1] ?? ''];
    if (level && level !== 'qualification' && level !== 'practice') {
      return { level, set: Number(withSet[2]), number: Number(withSet[3]) };
    }
  }
  const plain = /^([a-z]+?)(\d+)$/.exec(key);
  if (plain) {
    const level = CODE_TO_LEVEL[plain[1] ?? ''];
    if (level) return { level, number: Number(plain[2]) };
  }
  return null;
}

/** Event keys for unlisted events: lowercase letters, digits, and dashes. */
export const LOCAL_EVENT_KEY_PATTERN = /^[a-z0-9][a-z0-9-]{2,63}$/;
