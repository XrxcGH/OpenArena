/**
 * EMERGENCY on a referee or scorer tablet: one press calls the desk. It never
 * stops the match; STOP is at the desk and with the head referee. The call
 * stays at the desk until somebody there answers it.
 */

export interface EmergencyCall {
  callId: string;
  /** Which tablet, so one person has one open call. */
  from: string;
  /** Where that person stands: RED NEAR, BLUE SCORER. */
  label: string;
  fieldId: string | null;
  /** The match on that field then, or null. */
  matchKey: string | null;
  /** When it was pressed. With no link the call arrives later. */
  at: string;
  answeredAt: string | null;
}

/** Answered calls the state keeps, so a tablet still hears that the desk answered. */
export const ANSWERED_CALLS_KEPT = 20;

export const CALL_SAYS = {
  badCall: 'This page did not say which call it is. Go to the desk.',
  gone: 'That call is no longer here.',
} as const;

/** The calls nobody answered yet, oldest first. */
export const openCalls = (calls: readonly EmergencyCall[] | undefined): EmergencyCall[] => (calls ?? []).filter((c) => c.answeredAt === null);
