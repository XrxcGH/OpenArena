import type { AnyEnvelope, DeskStatusCard, EmergencyCleared, EmergencyRaised, MatchStarted } from '@openarena/event-log';
import type { AlertsSlice, StatusCardKind } from '@openarena/domain';

/** The emergency banner and status card are latched: they hold until cleared, across restarts. Only a delay on a field ends with the next match there. */
export function alertsSlice(slice: AlertsSlice, ev: AnyEnvelope): AlertsSlice {
  switch (ev.type) {
    case 'emergency.raised': {
      const data = ev.data as unknown as EmergencyRaised;
      return { ...slice, emergency: { kind: data.kind, message: data.message, ...(data.place ? { place: data.place } : {}), raisedBy: data.raisedBy, raisedAt: ev.at, eventId: ev.id } };
    }
    case 'emergency.cleared': {
      const data = ev.data as unknown as EmergencyCleared;
      return slice.emergency && slice.emergency.kind === data.kind ? { ...slice, emergency: null } : slice;
    }
    case 'desk.status.card': {
      const data = ev.data as unknown as DeskStatusCard;
      if (data.kind === 'cleared') return { ...slice, statusCard: null };
      return { ...slice, statusCard: { kind: data.kind as StatusCardKind, message: data.message, returnAt: data.returnAt, raisedAt: ev.at, ...(data.fieldId === undefined ? {} : { fieldId: data.fieldId }) } };
    }
    // Play goes on where the delay was.
    case 'match.started':
      return slice.statusCard?.fieldId && slice.statusCard.fieldId === (ev.data as unknown as MatchStarted).fieldId ? { ...slice, statusCard: null } : slice;
    default:
      return slice;
  }
}
