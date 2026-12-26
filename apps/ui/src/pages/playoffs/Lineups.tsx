import { useState } from 'react';
import { allianceMembers, selectionView, type OpenArenaState } from '@openarena/domain';
import type { useAction } from '../allinone/client.js';

/** The stations an alliance starts in when nothing was set: its lineup, with the captain in the middle where the manual says so. */
function stations(lineup: string[], playing: number, middle: boolean): string[] {
  const teams = lineup.slice(0, playing);
  return middle && teams.length > 1 ? [teams[1]!, teams[0]!, ...teams.slice(2)] : teams;
}

/** Who of each alliance plays its next match and at which station. Two taps swap two teams; the core checks and saves. */
export function Lineups({ state, act, middle }: { state: OpenArenaState; act: ReturnType<typeof useAction>; middle: boolean }) {
  const [from, setFrom] = useState<{ alliance: number; team: string } | null>(null);
  const run = state.playoffs.selection.run;
  const view = selectionView(state.playoffs);
  if (!run || !view) return null;
  const four = view.alliances.some((a) => allianceMembers(a).length > run.playing);
  return (
    <div className="ps ps-lineups">
      <p>{four ? 'Tap two teams to swap them. The team that sits out stays on the alliance.' : 'Tap two teams to swap their stations.'}</p>
      {view.alliances.map((a) => {
        const members = allianceMembers(a);
        const play = state.playoffs.lineups?.[a.alliance] ?? stations(a.lineup, run.playing, middle);
        const row = [...play, ...members.filter((t) => !play.includes(t))];
        const tap = (team: string) => {
          if (act.busy) return;
          if (!from || from.alliance !== a.alliance) return setFrom({ alliance: a.alliance, team });
          setFrom(null);
          if (from.team === team) return;
          const next = row.map((t) => (t === team ? from.team : t === from.team ? team : t)).slice(0, play.length);
          if (next.join() !== play.join()) void act.run('/api/playoffs/lineup', { alliance: a.alliance, teams: next, saw: play });
        };
        return (
          <div key={a.alliance} className="ps-lineup" role="group" aria-label={`Alliance ${a.alliance}`}>
            <b>{a.alliance}</b>
            {row.map((t, i) => (
              <button key={t} type="button" className={`${i >= play.length ? 'out' : ''}${from?.alliance === a.alliance && from.team === t ? ' held' : ''}`} aria-pressed={from?.team === t} onClick={() => tap(t)}>
                {t}
                <small>{i >= play.length ? 'SITS OUT' : `STATION ${i + 1}`}</small>
              </button>
            ))}
          </div>
        );
      })}
    </div>
  );
}
