import type { AnyEnvelope, DeskHoldSet } from '@openarena/event-log';
import type { HoldState } from '@openarena/domain';

/** HOLD EVENT stays on until it is ended, across restarts. Absent until the first hold. */
export function holdSlice(slice: HoldState | null | undefined, ev: AnyEnvelope): HoldState | null | undefined {
  if (ev.type === 'desk.hold.ended') return null;
  if (ev.type !== 'desk.hold.set') return slice;
  const d = ev.data as unknown as DeskHoldSet;
  const heldBy = d.heldBy === 'headReferee' ? 'headReferee' : 'desk';
  // The next person takes over with a new time, and the event has stood still since the first one.
  return { heldBy, reason: d.reason, at: slice?.heldBy === heldBy ? slice.at : ev.at, from: slice?.from ?? slice?.at ?? ev.at };
}
