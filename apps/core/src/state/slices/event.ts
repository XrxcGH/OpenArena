import type { AnyEnvelope, DeskEventSet, DeskSettingsApplied } from '@openarena/event-log';
import type { EventSettings, EventSlice } from '@openarena/domain';

/** The event's settings, as last saved by the admin, and the values it set for itself. */
export function eventSlice(slice: EventSlice, ev: AnyEnvelope): EventSlice {
  if (ev.type === 'desk.settings.applied') {
    const rules = { ...slice.rules };
    for (const { key, to } of (ev.data as unknown as DeskSettingsApplied).changes) {
      if (to === null) delete rules[key];
      else rules[key] = to;
    }
    return { ...slice, rules, rulesSeq: ev.seq };
  }
  if (ev.type !== 'desk.event.set') return slice;
  const data = ev.data as unknown as DeskEventSet;
  return { ...slice, settings: data.settings as unknown as EventSettings };
}
