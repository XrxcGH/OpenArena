import type { AnyEnvelope, EventModeSet } from '@fieldside/event-log';
import type { ModeSlice } from '@fieldside/domain';

export function modeSlice(slice: ModeSlice, ev: AnyEnvelope): ModeSlice {
  if (ev.type !== 'event.mode.set') return slice;
  const data = ev.data as unknown as EventModeSet;
  return { fieldMode: data.fieldMode, fieldSystem: data.fieldSystem ?? null, official: data.official, changedAt: ev.at };
}
