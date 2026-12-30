/**
 * The emergency banner and status cards. Both are latched: they survive a
 * restart and show on every surface until cleared.
 */

import type { EmergencyKind } from '@openarena/event-log';

export type { EmergencyKind };

export interface EmergencyState {
  kind: EmergencyKind;
  message: string;
  /** Shelter in a storm: the place everybody goes to. Absent on any other plate. */
  place?: string;
  raisedBy: string;
  raisedAt: string;
  /** Id of the emergency.raised event. */
  eventId: string;
}

export const EMERGENCY_LABELS: Record<EmergencyKind, string> = {
  evacuate: 'Evacuate',
  shelter: 'Shelter in place',
  medical: 'Medical',
  hold: 'Hold',
  custom: 'Message',
};

/** The big word of a plate. A shelter plate with a place sends people there. */
export const emergencyWord = (e: { kind: EmergencyKind; place?: string }): string => (e.kind === 'shelter' && e.place ? 'Go to shelter' : EMERGENCY_LABELS[e.kind]);

/** The longest shelter place, so the plate can be read from the seats. */
export const SHELTER_PLACE_MAX = 40;

/** The text of a shelter plate that sends people to a place: only the place, under GO TO SHELTER. */
export const shelterText = (place: string): string => place;

/** Default plate text per kind. A host edits these as templates. */
export const EMERGENCY_DEFAULT_TEXT: Record<Exclude<EmergencyKind, 'custom'>, string> = {
  evacuate: 'Leave the building now by the nearest safe exit. Follow staff directions.',
  shelter: 'Stay inside. Follow staff directions.',
  medical: 'Medical response in progress. Keep the area clear.',
  hold: 'Matches are on hold. Please stay where you are.',
};

/** What the custom message box starts with. The desk can change it. */
export const CUSTOM_EMERGENCY_START = 'Please stay in your seats. The event crew is fixing the field and will be done soon.';

/** The longest message of any kind, so it stays readable from the seats. */
export const CUSTOM_EMERGENCY_MAX = 100;

export function emergencyMessageProblem(kind: EmergencyKind, message: string): string | null {
  if (kind === 'custom') {
    if (message.trim().length === 0) return 'A custom message needs text.';
    if (message.length > CUSTOM_EMERGENCY_MAX) return `A custom message is one line of at most ${CUSTOM_EMERGENCY_MAX} characters.`;
    if (/[\r\n]/.test(message)) return 'A custom message is one line.';
  }
  return null;
}

export type StatusCardKind = 'fieldReset' | 'technicalDelay' | 'lunch' | 'break' | 'custom';

/** The cards that stand for a delay: they are about a field, and end by themselves. */
export const DELAY_CARDS: readonly StatusCardKind[] = ['fieldReset', 'technicalDelay'];

export interface StatusCardState {
  kind: StatusCardKind;
  message: string;
  /** Return time, ISO 8601; the card counts down to it. */
  returnAt: string | null;
  raisedAt: string;
  /** The field a delay is on, or null for all fields. Absent on any other card. */
  fieldId?: string | null;
}
