import type { AnyEnvelope, DeskTeamsSet } from '@fieldside/event-log';
import { compareTeamNumbers, type TeamRecord, type TeamsSlice } from '@fieldside/domain';

/** The team list. Each `desk.teams.set` replaces it whole. */
export function teamsSlice(slice: TeamsSlice, ev: AnyEnvelope): TeamsSlice {
  if (ev.type !== 'desk.teams.set') return slice;
  const data = ev.data as unknown as DeskTeamsSet;
  const byNumber: Record<string, TeamRecord> = {};
  for (const t of data.teams) byNumber[t.number] = { ...t };
  return { byNumber, order: Object.keys(byNumber).sort(compareTeamNumbers) };
}
