import type { AnyEnvelope, DeskEmergencyAnswered, DeskEmergencyCalled } from '@openarena/event-log';
import { ANSWERED_CALLS_KEPT, type EmergencyCall } from '@openarena/domain';

/** Calls from tablets stay until the desk answers, across restarts. Absent until the first call. */
export function callsSlice(slice: EmergencyCall[] | undefined, ev: AnyEnvelope): EmergencyCall[] | undefined {
  if (ev.type === 'desk.emergency.called') {
    const d = ev.data as unknown as DeskEmergencyCalled;
    if (slice?.some((c) => c.callId === d.callId)) return slice;
    return [...(slice ?? []), { callId: d.callId, from: d.from, label: d.label, fieldId: d.fieldId, matchKey: d.matchKey, at: d.pressedAt, answeredAt: null }];
  }
  if (ev.type !== 'desk.emergency.answered' || !slice) return slice;
  const { callId } = ev.data as unknown as DeskEmergencyAnswered;
  const next = slice.map((c) => (c.callId === callId && c.answeredAt === null ? { ...c, answeredAt: ev.at } : c));
  const answered = next.filter((c) => c.answeredAt !== null);
  const old = new Set(answered.slice(0, Math.max(0, answered.length - ANSWERED_CALLS_KEPT)).map((c) => c.callId));
  return next.filter((c) => !old.has(c.callId));
}
