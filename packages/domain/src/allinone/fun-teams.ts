/** Which teams may lend a robot for a fun match now, and the fun match that is on a field. */

import { isFunMatch } from '../fun.js';
import type { MatchState, ScheduledMatch } from '../match.js';
import type { OpenArenaState } from '../state.js';
import { selectionView } from './alliance-selection.js';
import { bracketView } from './playoffs.js';

const HELD: readonly MatchState[] = ['loaded', 'running', 'scoring', 'underReview', 'committed', 'aborted'];
/** The fun match that still holds a field, or null. */
export function openFunMatch(state: OpenArenaState): ScheduledMatch | null {
  return Object.values(state.matches.byKey).find((r) => isFunMatch(r.match) && HELD.includes(r.state))?.match ?? null;
}

/**
 * Why these teams may not lend a robot now, one sentence each. Between the
 * bracket and the champion every team that may still be needed is refused: the
 * alliances that are not out, and where the season has backups every unpicked team, but for the teams the
 * desk says are not in it. `soon`: the teams that play again before they had their rest or are on a field, and the words that say so.
 */
export function funTeamProblems(state: OpenArenaState, teams: readonly string[], notInPool: readonly string[] = [], soon: ReadonlyMap<string, string> = new Map()): string[] {
  const bracket = bracketView(state);
  const playing = new Set<string>();
  const picked = new Set<string>();
  if (bracket && bracket.champion === null) {
    const open = new Set(bracket.series.filter((s) => s.status !== 'decided' && s.status !== 'notNeeded').flatMap((s) => [s.red, s.blue]));
    for (const a of selectionView(state.playoffs!)?.alliances ?? []) {
      for (const t of new Set([...a.lineup, ...(a.members ?? []), a.captain, ...a.picks, ...(a.replaced ? [a.replaced] : [])])) {
        picked.add(t);
        if (open.has(a.alliance)) playing.add(t);
      }
    }
  }
  return teams.flatMap((t) => {
    if (!state.teams.order.includes(t)) return [`Team ${t} is not on the team list. Only a team of this event lends its robot.`];
    if (!state.teams.lends?.includes(t)) return [`Team ${t} did not say yes to lending its robot.`];
    if (soon.has(t)) return [`Team ${t} ${soon.get(t)}.`];
    if (playing.has(t)) return [`Team ${t} is still in the playoffs.`];
    if (bracket && bracket.champion === null && state.playoffs!.selection.backupsAllowed && !picked.has(t) && !notInPool.includes(t)) return [`Team ${t} can still be called as a backup.`];
    return [];
  });
}
