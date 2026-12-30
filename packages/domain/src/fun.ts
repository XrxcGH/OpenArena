/**
 * Fun matches with robots: a practice match with a label that is written with
 * it, so it can never count, and never reads as a practice either. This file
 * holds the formats; allinone/fun-teams.ts says which teams may lend a robot.
 */

import type { ScheduledMatch } from './match.js';

export type FunId = 'mentor' | 'newDrivers' | 'alumni' | 'swappedSeats' | 'volunteers' | 'luckyDraw';

/** What a match carries: the format, its title, and the name each side has on the screens. */
export interface FunLabel {
  format: string;
  title: string;
  sideNames: Record<string, string>;
}

export interface FunFormat {
  id: FunId;
  title: string;
  /** One word for both sides, or one for each. Never the name of a person. */
  sides: string | readonly [string, string];
}

export const FUN_FORMATS: readonly FunFormat[] = [
  { id: 'mentor', title: 'Mentor match', sides: 'MENTORS' },
  { id: 'newDrivers', title: 'New drivers match', sides: 'NEW DRIVERS' },
  { id: 'alumni', title: 'Alumni match', sides: 'ALUMNI' },
  { id: 'swappedSeats', title: 'Swapped seats', sides: 'WRONG SEATS' },
  { id: 'volunteers', title: 'Volunteers against teams', sides: ['VOLUNTEERS', 'TEAMS'] },
  { id: 'luckyDraw', title: 'Lucky draw alliances', sides: 'LUCKY DRAW' },
];

export const funFormat = (id: unknown): FunFormat | undefined => FUN_FORMATS.find((f) => f.id === id);

export const isFunMatch = (m: Pick<ScheduledMatch, 'fun'>): boolean => m.fun !== undefined;

/** The label of a new fun match. @param sides in the order of the program's profile */
export function funLabel(f: FunFormat, sides: ReadonlyArray<{ id: string; label: string }>): FunLabel {
  return { format: f.id, title: f.title, sideNames: Object.fromEntries(sides.map((s, i) => [s.id, typeof f.sides === 'string' ? `${f.sides} ${s.label.toUpperCase()}` : (f.sides[i] ?? s.label.toUpperCase())])) };
}
