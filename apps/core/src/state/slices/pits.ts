import type { AnyEnvelope, DeskPitsSet, DeskScheduleEdited, DeskTeamsSet } from '@openarena/event-log';
import { emptyPits, type PitsSlice } from '@openarena/domain';

/** Frees the pits of the teams that do not stay. */
function keep(slice: PitsSlice, stays: (team: string) => boolean): PitsSlice {
  const placements = slice.placements.filter((p) => stays(p.team));
  return placements.length === slice.placements.length ? slice : { ...slice, placements };
}

/**
 * The pit layout. Each `desk.pits.set` replaces it whole. A team that
 * withdraws from the schedule or leaves the team list frees its pit. The
 * default lets a state from before pits keep loading.
 */
export function pitsSlice(slice: PitsSlice = emptyPits(), ev: AnyEnvelope): PitsSlice {
  if (ev.type === 'desk.pits.set') {
    const { areas, placements, seed } = ev.data as unknown as DeskPitsSet;
    return { areas, placements, seed };
  }
  if (ev.type === 'desk.schedule.edited') {
    const edit = ev.data as unknown as DeskScheduleEdited;
    return edit.kind === 'withdraw' ? keep(slice, (t) => t !== edit.team) : slice;
  }
  if (ev.type === 'desk.teams.set') {
    const listed = new Set((ev.data as unknown as DeskTeamsSet).teams.map((t) => t.number));
    return keep(slice, (t) => listed.has(t));
  }
  return slice;
}
