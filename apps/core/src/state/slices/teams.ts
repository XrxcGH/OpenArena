import type { AnyEnvelope, DeskFunLends, DeskTeamsSet } from '@openarena/event-log';
import { compareTeamNumbers, type TeamRecord, type TeamsSlice } from '@openarena/domain';

/** The team list. Each `desk.teams.set` replaces it whole. */
export function teamsSlice(slice: TeamsSlice, ev: AnyEnvelope): TeamsSlice {
  if (ev.type === 'desk.fun.lends') {
    const { team, lends } = ev.data as unknown as DeskFunLends;
    return { ...slice, lends: [...(slice.lends ?? []).filter((t) => t !== team), ...(lends ? [team] : [])].sort(compareTeamNumbers) };
  }
  if (ev.type !== 'desk.teams.set') return slice;
  const data = ev.data as unknown as DeskTeamsSet;
  const byNumber: Record<string, TeamRecord> = {};
  for (const t of data.teams) byNumber[t.number] = { ...t };
  return { byNumber, order: Object.keys(byNumber).sort(compareTeamNumbers), ...(slice.lends ? { lends: slice.lends } : {}) };
}
