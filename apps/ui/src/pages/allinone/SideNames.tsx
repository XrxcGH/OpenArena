import { teamLabel, type OpenArenaState } from '@openarena/domain';
import { SideTeams } from './parts.js';

/** A side's chip, with the team names after it, for results and schedule tables. */
export function SideNames({ state, id, teams, mark }: { state: Pick<OpenArenaState, 'teams'>; id: string; teams: string[]; mark?: (team: string) => string }) {
  const any = teams.some((t) => teamLabel(state.teams.byNumber[t]));
  return (
    <div className="aio-names">
      <SideTeams id={id} teams={mark ? teams.map(mark) : teams} />
      {any ? <span className="aio-muted">{teams.map((t) => teamLabel(state.teams.byNumber[t]) || t).join(', ')}</span> : null}
    </div>
  );
}
