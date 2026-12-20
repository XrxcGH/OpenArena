import type { AnyEnvelope, DeskEventSet } from '@fieldside/event-log';
import type { EventSettings, EventSlice } from '@fieldside/domain';

/** The event's settings, as last saved by the admin. */
export function eventSlice(slice: EventSlice, ev: AnyEnvelope): EventSlice {
  if (ev.type !== 'desk.event.set') return slice;
  const data = ev.data as unknown as DeskEventSet;
  return { settings: data.settings as unknown as EventSettings };
}
