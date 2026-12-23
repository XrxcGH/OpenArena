import type { AnyEnvelope, DeskPitsSet, DeskScheduleEdited, DeskTeamsSet } from '@openarena/event-log';
import { emptyPits, freePitOf, givePitBack, withFreed, type PitsSlice } from '@openarena/domain';

/**
 * The pit layout. Each `desk.pits.set` replaces it whole. A team that
 * withdraws from the schedule or leaves the team list frees its pit. One that
 * withdrew gets the same pit when it comes back, while no one else has it. The
 * default lets a state from before pits keep loading.
 */
export function pitsSlice(slice: PitsSlice = emptyPits(), ev: AnyEnvelope): PitsSlice {
  if (ev.type === 'desk.pits.set') {
    const { areas, placements, seed } = ev.data as unknown as DeskPitsSet;
    // A pit given by hand since replaces the one a withdrawal freed. A new area can get the id of one that is gone, and never its teams.
    const freed = (slice.freed ?? []).filter((f) => !placements.some((p) => p.team === f.team));
    const known = new Set(areas.map((a) => a.areaId));
    return withFreed({ areas, placements, seed }, freed.map((f) => (known.has(f.areaId) ? f : { ...f, areaId: '' })));
  }
  if (ev.type === 'desk.schedule.edited') {
    const edit = ev.data as unknown as DeskScheduleEdited;
    if (edit.kind === 'withdraw') return freePitOf(slice, edit.team).pits;
    return edit.kind === 'putBack' || edit.kind === 'lateTeam' ? givePitBack(slice, edit.team).pits : slice;
  }
  if (ev.type === 'desk.teams.set') {
    const listed = new Set((ev.data as unknown as DeskTeamsSet).teams.map((t) => t.number));
    const placements = slice.placements.filter((p) => listed.has(p.team));
    const freed = (slice.freed ?? []).filter((p) => listed.has(p.team));
    return placements.length === slice.placements.length && freed.length === (slice.freed?.length ?? 0) ? slice : withFreed({ ...slice, placements }, freed);
  }
  return slice;
}
