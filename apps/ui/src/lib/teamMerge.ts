/** Puts another desk's changes to the team list into a table this desk is still editing. */

import { TEAM_CSV_COLUMNS, type Team } from '@openarena/domain';

export interface TeamMerge {
  /** This desk's table with the other desk's changes in it. */
  rows: Team[];
  /** What the other desk changed, one sentence each. */
  theirs: string[];
  /** Where both changed the same thing. This desk's table keeps its own. */
  clashes: string[];
}

const FIELDS = TEAM_CSV_COLUMNS.filter((k) => k !== 'number');
const same = (a: Team, b: Team): boolean => FIELDS.every((k) => a[k] === b[k]);
const byNumber = (teams: readonly Team[]) => new Map(teams.map((t) => [t.number, t]));

/** `base` is the list both desks started from, `mine` this desk's table, `theirs` the list as saved now. */
export function mergeTeamEdits(base: readonly Team[], mine: readonly Team[], theirs: readonly Team[], labels: Record<string, string>): TeamMerge {
  const was = byNumber(base);
  const now = byNumber(theirs);
  const here = byNumber(mine);
  const said: string[] = [];
  const clashes: string[] = [];
  const words = (keys: readonly (keyof Team)[]) => keys.map((k) => (labels[k] ?? k).toLowerCase()).join(', ');
  for (const t of theirs) {
    const b = was.get(t.number);
    if (!b) said.push(`Team ${t.number} was added.`);
    else if (!same(b, t)) {
      said.push(`Team ${t.number} was changed: ${words(FIELDS.filter((k) => b[k] !== t[k]))}.`);
      if (!here.has(t.number)) clashes.push(`Team ${t.number} is not in your list, so it stays out.`);
    }
  }
  for (const b of base) if (!now.has(b.number)) said.push(`Team ${b.number} was removed.`);

  const rows = mine.flatMap((m) => {
    const b = was.get(m.number);
    const t = now.get(m.number);
    if (!t) {
      if (!b) return [m];
      if (same(b, m)) return [];
      clashes.push(`Team ${m.number} was removed, but you changed it, so your list keeps it.`);
      return [m];
    }
    const row = { ...m };
    for (const k of FIELDS) {
      const from = b?.[k] ?? '';
      if (m[k] === from) row[k] = t[k];
      else if (t[k] !== from && t[k] !== m[k]) clashes.push(`Team ${m.number}, ${words([k])}: they have "${t[k]}", and your list keeps "${m[k]}".`);
    }
    return [row];
  });
  return { rows: [...rows, ...theirs.filter((t) => !was.has(t.number) && !here.has(t.number))], theirs: said, clashes };
}
