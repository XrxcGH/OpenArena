import { describe, expect, it } from 'vitest';
import { emptyTeam, type Team } from '@openarena/domain';
import { mergeTeamEdits } from '../src/lib/teamMerge.js';

const LABELS = { displayName: 'Team name', city: 'City' };
const team = (number: string, over: Partial<Team> = {}): Team => ({ ...emptyTeam(number, 'ftc'), displayName: `Team ${number}`, ...over });
const base = ['1', '2', '3', '4'].map((n) => team(n));

describe('two desks editing the team list', () => {
  it('keeps what each desk changed, added, and removed', () => {
    const mine = [team('1', { city: 'Springfield' }), team('3'), team('4'), team('8')];
    const theirs = [team('1', { displayName: 'Gears' }), team('2'), team('3'), team('9')];
    const r = mergeTeamEdits(base, mine, theirs, LABELS);
    expect(r.rows).toEqual([team('1', { displayName: 'Gears', city: 'Springfield' }), team('3'), team('8'), team('9')]);
    expect(r.theirs).toEqual(['Team 1 was changed: team name.', 'Team 9 was added.', 'Team 4 was removed.']);
    expect(r.clashes).toEqual([]);
  });

  it('keeps this desk\'s value where both changed the same thing, and says so', () => {
    const mine = [team('1', { displayName: 'Ours' }), team('2', { city: 'Shelbyville' }), team('4')];
    const theirs = [team('1', { displayName: 'Theirs' }), team('3', { city: 'Ogdenville' }), team('4')];
    const r = mergeTeamEdits(base, mine, theirs, LABELS);
    expect(r.rows).toEqual(mine);
    expect(r.clashes).toEqual([
      'Team 3 is not in your list, so it stays out.',
      'Team 1, team name: they have "Theirs", and your list keeps "Ours".',
      'Team 2 was removed, but you changed it, so your list keeps it.',
    ]);
  });

  it('keeps a row with no number yet, and joins a team both added', () => {
    const r = mergeTeamEdits(base, [...base, team('', { displayName: 'Half typed' }), team('9', { displayName: '', city: 'Springfield' })], [...base, team('9')], LABELS);
    expect(r.rows.slice(4)).toEqual([team('', { displayName: 'Half typed' }), team('9', { city: 'Springfield' })]);
  });
});
