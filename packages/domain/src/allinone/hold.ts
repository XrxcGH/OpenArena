/**
 * HOLD EVENT: one press at the desk or by the head referee, and nothing loads
 * and nothing starts until the hold ends. It never stops a match that runs.
 */

import type { HoldReason } from '@openarena/event-log';

export interface HoldState {
  /** The job that holds: `desk` or `headReferee`. That job ends it; the other one is asked first. */
  heldBy: 'desk' | 'headReferee';
  /** Null until the person who pressed said why. */
  reason: HoldReason | null;
  /** When it began. Saying why does not start it again. */
  at: string;
  /** When the event stood still, also when the other job took the hold over later. Absent in a hold from an earlier version: `at`. */
  from?: string;
}

export const HOLD_REASONS: readonly HoldReason[] = ['safety', 'question', 'other'];

/** The words on every crew screen. */
export const HOLD_WORDS = {
  desk: 'DESK',
  headReferee: 'HEAD REFEREE',
  safety: 'SAFETY',
  question: 'QUESTION',
  other: 'OTHER',
} as const;

export const HOLD_SAYS = {
  held: 'The event is held. End the hold before a match loads or starts.',
  notHeld: 'The event is not held.',
  otherHolds: 'The {job} holds the event. Look why first, then end it with a second press.',
  badReason: 'Say why: safety, question, or other.',
  notYours: 'Only the {job} says why it is held.',
} as const;
