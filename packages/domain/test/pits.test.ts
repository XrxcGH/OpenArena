import { describe, expect, it } from 'vitest';
import {
  addPitLabels,
  emptyPits,
  fillPits,
  freePitOf,
  givePitBack,
  initialState,
  lockPit,
  pitsCsv,
  pitsFreedBy,
  pitsView,
  parseCsv,
  placeInPit,
  planPitLayout,
  publicPits,
  removeFromPit,
  shufflePits,
  swapPits,
  type EventSettings,
  type PitPlan,
  type PitsSlice,
} from '../src/index.js';

const TEAMS = ['99901', '99902', '99903', '99904', '99905', '99906'];
/** 2 rows of 4: A4 is a pillar and B4 is the pit desk, so 6 team pits. */
const GYM = { areaId: 'gym', name: 'Gym', rows: 2, columns: 4, cells: [{ row: 1, column: 4, use: 'blocked', label: 'Pillar' }, { row: 2, column: 4, use: 'reserved', label: 'Pit desk' }] };

const done = (p: PitPlan): PitsSlice => {
  if (!p.ok) throw new Error(p.says);
  return p.pits;
};
const refusal = (p: PitPlan) => {
  if (p.ok) throw new Error('This was not refused.');
  return p;
};
const layout = (areas: unknown = [GYM], from = emptyPits()) => done(planPitLayout(from, areas));
/** Team to pit label. */
const where = (p: PitsSlice): Record<string, string> => Object.fromEntries(addPitLabels(p).map((x) => [x.team, x.pit]));
const labels = (area: object) => pitsView(layout([{ areaId: 'a', name: 'Hall', rows: 2, columns: 3, cells: [], ...area }]), []).areas[0]!.cells.map((c) => c.label);

describe('a pit layout', () => {
  it('names a pit kept for something else that a smaller layout drops, before and after', () => {
    const small = [{ ...GYM, columns: 3, cells: [] }];
    const r = refusal(planPitLayout(layout(), small));
    expect(r).toMatchObject({ code: 'confirm', says: 'This change takes away 1 pit kept for something else. Confirm the change to go on.', problems: ['B4, kept for Pit desk, would be gone.'] });
    expect(planPitLayout(layout(), small, { allowLosing: true })).toMatchObject({ ok: true, says: expect.stringContaining('These kept pits are gone: B4 (Pit desk).') });
    // A whole area goes the same way. A pit opened for a team on purpose does not ask.
    expect(refusal(planPitLayout(layout(), [])).problems).toEqual(['B4, kept for Pit desk, would be gone.']);
    expect(planPitLayout(layout(), [{ ...GYM, cells: [] }]).ok).toBe(true);
  });

  it('labels pits by row letter and number, or with plain numbers, from a chosen start', () => {
    expect(labels({})).toEqual(['A1', 'A2', 'A3', 'B1', 'B2', 'B3']);
    expect(labels({ labels: { style: 'letters', startRow: 'Z', startNumber: 10 } })).toEqual(['Z10', 'Z11', 'Z12', 'AA10', 'AA11', 'AA12']);
    expect(labels({ labels: { style: 'numbers', startNumber: 21 } })).toEqual(['21', '22', '23', '24', '25', '26']);
  });

  it('can leave cells that are not team pits out of the plain numbers, for rows of different length', () => {
    const cells = [{ row: 1, column: 3, use: 'blocked' }];
    expect(labels({ cells, labels: { style: 'numbers', startNumber: 1 } })).toEqual(['1', '2', '3', '4', '5', '6']);
    expect(labels({ cells, labels: { style: 'numbers', startNumber: 1, skipClosed: true } })).toEqual(['1', '2', '', '3', '4', '5']);
  });

  it('refuses a layout it cannot draw, in plain sentences', () => {
    const says = (areas: unknown) => {
      const r = refusal(planPitLayout(emptyPits(), areas));
      return [r.says, ...(r.problems ?? [])].join(' ');
    };
    expect(says('no')).toContain('Send the pit areas.');
    expect(says([{ ...GYM, name: ' ' }])).toContain('Give each area a name');
    expect(says([{ ...GYM, rows: 0 }])).toContain('Gym needs 1 to 50 rows');
    expect(says([{ ...GYM, cells: [{ row: 3, column: 1, use: 'blocked' }] }])).toContain('Gym has no row 3, column 1.');
    expect(says([{ ...GYM, cells: [{ row: 1, column: 1, use: 'reserved' }] }])).toContain('Say what A1 in Gym is kept for.');
    expect(says([GYM, { ...GYM, areaId: 'hall', name: 'Hall' }])).toContain('Two pits are both called A1');
    expect(says([GYM, { ...GYM, name: 'Hall' }])).toContain('Two areas share an id.');
    expect(says([GYM, { ...GYM, areaId: 'x', name: 'gym' }])).toContain('Two areas are both called gym.');
    expect(says([null])).toContain('Give each area a name');
  });

  it('gives a new area an id that no removed area had', () => {
    const first = layout([{ name: 'Gym', rows: 1, columns: 2 }]);
    const second = layout([{ name: 'Hall', rows: 1, columns: 2 }], first);
    expect(second.areas[0]!.areaId).not.toBe(first.areas[0]!.areaId);
  });

  it('keeps teams in their pits, and never takes one away without being told to', () => {
    let p = done(placeInPit(layout(), TEAMS, { team: '99901', pit: 'A1', reason: 'host' }));
    p = done(placeInPit(p, TEAMS, { team: '99902', pit: 'B2' }));
    const grown = done(planPitLayout(p, [{ ...GYM, columns: 6 }]));
    expect(where(grown)).toEqual({ '99901': 'A1', '99902': 'B2' });
    const smaller = [{ ...GYM, rows: 1, cells: [] }];
    const r = refusal(planPitLayout(p, smaller));
    expect(r).toMatchObject({ status: 409, code: 'confirm', says: 'This change takes away the pit of 1 team and takes away 1 pit kept for something else. Move them first, or confirm the change.', problems: ['Team 99902 would lose pit B2.', 'B4, kept for Pit desk, would be gone.'] });
    const forced = planPitLayout(p, smaller, { allowLosing: true });
    expect(where(done(forced))).toEqual({ '99901': 'A1' });
    expect(forced).toMatchObject({ says: expect.stringContaining('99902') });
    expect(refusal(planPitLayout(p, [{ ...GYM, cells: [{ row: 1, column: 1, use: 'reserved', label: 'Inspection' }] }])).problems).toEqual(['Team 99901 would lose pit A1.']);
  });

  it('names at most eight teams in a message, and every team in the question', () => {
    const many = Array.from({ length: 12 }, (_x, i) => String(99901 + i));
    const p = done(shufflePits(layout([{ areaId: 'a', name: 'Hall', rows: 3, columns: 4 }]), many, 's'));
    expect(refusal(planPitLayout(p, [])).problems).toHaveLength(12);
    expect(planPitLayout(p, [], { allowLosing: true }).says).toContain('99907, 99908, and 4 more.');
    const list = pitsFreedBy(p, [], true);
    expect(list.refusal?.problems).toHaveLength(12);
    expect(list.freed).toHaveLength(12);
    expect(list.says).toMatch(/, and 4 more\.$/);
    // None is locked, so only the page that asks about every pit is refused.
    expect(pitsFreedBy(p, []).refusal).toBeNull();
  });

  it('asks before a change gives a placed team a new pit label, and names each one', () => {
    const area = { areaId: 'a', name: 'Hall', rows: 1, columns: 4, labels: { style: 'numbers', startNumber: 1, skipClosed: true } };
    let p = done(placeInPit(layout([area]), TEAMS, { team: '99901', pit: '4' }));
    p = done(placeInPit(p, TEAMS, { team: '99902', pit: '2', lock: false }));
    const closed = [{ ...area, cells: [{ row: 1, column: 1, use: 'blocked' }] }];
    const r = refusal(planPitLayout(p, closed));
    expect(r).toMatchObject({ status: 409, code: 'confirm', problems: ['Team 99901 would go from pit 4 to pit 3.', 'Team 99902 would go from pit 2 to pit 1.'] });
    expect(r.says).toBe('This change gives 2 teams a new pit label. Confirm the change to go on.');
    const forced = planPitLayout(p, closed, { allowLosing: true });
    expect(where(done(forced))).toEqual({ '99901': '3', '99902': '1' });
    expect(forced).toMatchObject({ teams: ['99901', '99902'], says: 'The layout has 3 pits for teams. These teams have a new pit label: 99901 (3), 99902 (1).' });
    // A new draw moves everyone who is not locked anyway, so only locked teams are named.
    expect(refusal(planPitLayout(p, closed, { draw: { teams: TEAMS.slice(0, 2), seed: 's' } })).problems).toEqual(['Team 99901 would go from pit 4 to pit 3.']);
    // One change can do both.
    const both = refusal(planPitLayout(p, [{ ...area, cells: [{ row: 1, column: 2, use: 'blocked' }] }]));
    expect(both.problems).toEqual(['Team 99902 would lose pit 2.', 'Team 99901 would go from pit 4 to pit 3.']);
    expect(both.says).toBe('This change takes away the pit of 1 team and gives 1 team a new pit label. Confirm the change to go on.');
    // A new area name is not a new label.
    expect(planPitLayout(p, [{ ...area, name: 'Gym' }]).ok).toBe(true);
  });
});

describe('random pits', () => {
  it('gives every team its own pit and uses only team pits', () => {
    const p = done(shufflePits(layout(), TEAMS, 'seed-1'));
    expect(Object.keys(where(p))).toEqual(TEAMS);
    expect(Object.values(where(p)).sort()).toEqual(['A1', 'A2', 'A3', 'B1', 'B2', 'B3']);
    expect(p.seed).toBe('seed-1');
  });

  it('gives the same layout from the same seed, whatever stood there before', () => {
    const a = done(shufflePits(layout(), TEAMS, 'same'));
    const b = done(shufflePits(done(shufflePits(layout(), TEAMS, 'other')), [...TEAMS].reverse(), 'same'));
    expect(b).toEqual(a);
    expect(done(shufflePits(layout(), TEAMS, 'other')).placements).not.toEqual(a.placements);
  });

  it('never moves a locked team', () => {
    let p = done(placeInPit(layout(), TEAMS, { team: '99903', pit: 'B1', reason: 'pick' }));
    for (let i = 0; i < 200; i += 1) {
      p = done(shufflePits(p, TEAMS, `s${i}`));
      expect(where(p)['99903']).toBe('B1');
      expect(new Set(Object.values(where(p))).size).toBe(6);
    }
    expect(p.placements.find((x) => x.team === '99903')).toMatchObject({ locked: true, reason: 'pick' });
  });

  it('is fair: over many seeds each free pit is about equally likely for each team', () => {
    // One locked team and 4 others over 5 free pits, so a pit may also stay empty.
    const start = done(placeInPit(layout(), TEAMS, { team: '99906', pit: 'A2' }));
    const four = TEAMS.slice(0, 4);
    const runs = 6000;
    const seen = new Map<string, number>();
    for (let i = 0; i < runs; i += 1) {
      for (const [team, pit] of Object.entries(where(done(shufflePits(start, [...four, '99906'], `fair-${i}`))))) seen.set(`${team} ${pit}`, (seen.get(`${team} ${pit}`) ?? 0) + 1);
    }
    const expected = runs / 5;
    for (const team of four) {
      const counts = ['A1', 'A3', 'B1', 'B2', 'B3'].map((pit) => seen.get(`${team} ${pit}`) ?? 0);
      expect(counts.reduce((x, y) => x + y, 0)).toBe(runs);
      // Chi-squared with 4 degrees of freedom: a fair draw passes 23.5 once in 10,000 teams.
      expect(counts.reduce((x, n) => x + (n - expected) ** 2 / expected, 0), `${team}: ${counts.join(' ')}`).toBeLessThan(23.5);
    }
  });

  it('says how many pits are missing', () => {
    const r = refusal(shufflePits(layout(), [...TEAMS, '99907', '99908'], 's'));
    expect(r).toMatchObject({ status: 409, says: 'There are 8 teams and 6 pits, so 2 pits are missing. Add pits, or open some that are marked not usable or kept for something else.' });
    expect(refusal(shufflePits(emptyPits(), TEAMS, 's')).says).toBe('Make a pit layout first.');
    expect(refusal(shufflePits(layout(), [], 's')).says).toMatch(/^No teams/);
  });

  it('fills only the teams with no pit, and moves nobody', () => {
    const p = done(shufflePits(layout(), TEAMS.slice(0, 4), 's'));
    const filled = done(fillPits(p, TEAMS, 'late'));
    expect(where(filled)).toMatchObject(where(p));
    expect(Object.keys(where(filled))).toHaveLength(6);
    expect(refusal(fillPits(filled, TEAMS, 'late')).says).toBe('Every team has a pit.');
  });
});

describe('changes by hand', () => {
  const start = () => done(placeInPit(layout(), TEAMS, { team: '99901', pit: 'a1', reason: 'host' }));

  it('locks a team placed by hand, with a reason from the list', () => {
    expect(start().placements).toEqual([{ team: '99901', areaId: 'gym', row: 1, column: 1, locked: true, reason: 'host' }]);
    expect(refusal(placeInPit(layout(), TEAMS, { team: '99901', pit: 'A1', reason: 'their mentor asked' })).says).toMatch(/^Choose a reason/);
  });

  it('refuses two teams in one pit, a team twice, and pits or teams that are not there', () => {
    const p = start();
    const says = (team: string, pit: string) => refusal(placeInPit(p, TEAMS, { team, pit })).says;
    expect(says('99902', 'A1')).toBe('Pit A1 has team 99901. Swap the two teams, or choose a free pit.');
    expect(says('99901', 'A2')).toBe('Team 99901 already has pit A1. Move it, or choose another team.');
    expect(says('99902', 'C1')).toBe('There is no pit C1 in the layout.');
    expect(says('99902', 'A4')).toBe('A4 is not usable (Pillar). Choose another pit.');
    expect(says('99902', 'B4')).toBe('B4 is kept for Pit desk. Choose another pit.');
    expect(says('1', 'A2')).toBe('Team 1 is not on the team list. Add it on Teams first.');
  });

  it('moves a team when asked, and keeps its lock and reason', () => {
    const p = done(placeInPit(start(), TEAMS, { team: '99901', pit: 'B3', move: true }));
    expect(p.placements).toEqual([{ team: '99901', areaId: 'gym', row: 2, column: 3, locked: true, reason: 'host' }]);
  });

  it('puts a late team in a random free pit, not locked', () => {
    let p = layout();
    for (const team of TEAMS) p = done(placeInPit(p, TEAMS, { team }, `late-${team}`));
    expect(new Set(Object.values(where(p))).size).toBe(6);
    expect(p.placements.every((x) => !x.locked)).toBe(true);
    expect(refusal(placeInPit(p, [...TEAMS, '99907'], { team: '99907' }, 'x')).says).toBe('Every pit is taken. Add a pit, or free one first.');
  });

  it('swaps, removes, locks, and unlocks', () => {
    let p = done(placeInPit(start(), TEAMS, { team: '99902', pit: 'B2', lock: false }));
    expect(p.placements[1]).toMatchObject({ team: '99902', locked: false, reason: null });
    p = done(swapPits(p, '99901', '99902'));
    expect(where(p)).toEqual({ '99901': 'B2', '99902': 'A1' });
    expect(p.placements.map((x) => [x.locked, x.reason])).toEqual([[true, 'host'], [true, null]]);
    p = done(lockPit(p, '99902', false));
    expect(p.placements[1]).toMatchObject({ locked: false, reason: null });
    p = done(lockPit(p, '99902', true, 'powerOrAccess'));
    expect(p.placements[1]).toMatchObject({ locked: true, reason: 'powerOrAccess' });
    p = done(removeFromPit(p, '99901'));
    expect(where(p)).toEqual({ '99902': 'A1' });
    for (const r of [swapPits(p, '99901', '99902'), removeFromPit(p, '99901'), lockPit(p, '99901', true)]) expect(refusal(r).says).toBe('Team 99901 has no pit.');
    expect(refusal(swapPits(p, '99902', '99902')).says).toBe('Choose two different teams.');
  });
});

describe('a team that withdraws and comes back', () => {
  const start = () => done(placeInPit(layout(), TEAMS, { team: '99901', pit: 'A1', reason: 'host' }));

  it('gets its pit again with its lock and reason, and nothing is kept after that', () => {
    const before = start();
    const out = freePitOf(before, '99901');
    expect(out.says).toBe('This frees its pit A1.');
    expect(where(out.pits)).toEqual({});
    const back = givePitBack(out.pits, '99901');
    expect(back.says).toBe('It has pit A1 again, locked as before.');
    expect(back.pits).toEqual(before);
    for (const none of [freePitOf(before, '99902'), givePitBack(before, '99902')]) expect(none).toEqual({ pits: before, says: null });
  });

  it('is told when the pit is taken or no longer one, and never pushes a team out', () => {
    const out = freePitOf(start(), '99901').pits;
    const taken = givePitBack(done(placeInPit(out, TEAMS, { team: '99902', pit: 'A1' })), '99901');
    expect(taken.says).toBe('Pit A1, which it had, has team 99902 now. Give it another pit on Pits.');
    expect(where(taken.pits)).toEqual({ '99902': 'A1' });
    const closed = givePitBack(done(planPitLayout(out, [{ ...GYM, cells: [{ row: 1, column: 1, use: 'blocked' }] }])), '99901');
    expect(closed.says).toBe('Pit A1, which it had, is not a team pit any more. Give it another pit on Pits.');
    expect(closed.pits.placements).toEqual([]);
    expect(closed.pits.freed).toBeUndefined();
  });
});

describe('what each reader gets', () => {
  const state = (pitList?: boolean) => {
    const s = initialState();
    s.event.settings = { ...(pitList === undefined ? {} : { pitList }) } as EventSettings;
    s.pits = done(placeInPit(layout(), TEAMS, { team: '99901', pit: 'A1', reason: 'host' }));
    s.pits.seed = 'secret-seed';
    return s;
  };

  it('shows the public nothing until the host turns the pit list on, and then only area and pit', () => {
    expect(publicPits(state())).toBeNull();
    expect(publicPits(state(false))).toBeNull();
    expect(publicPits(initialState())).toBeNull();
    expect(publicPits(state(true))).toEqual({ byTeam: { '99901': { area: 'Gym', pit: 'A1' } } });
  });

  it('counts pits and teams for the page', () => {
    const v = pitsView(state().pits, TEAMS, ['99906']);
    expect(v.counts).toEqual({ teams: 5, pits: 6, taken: 1, free: 5, missing: 0 });
    expect(v.unplaced).toEqual(['99902', '99903', '99904', '99905']);
    expect(v.withdrawn).toEqual(['99906']);
    expect(v.areas[0]!.cells[7]).toEqual({ row: 2, column: 4, label: 'B4', use: 'reserved', keptFor: 'Pit desk', team: null, locked: false, reason: null });
  });

  it('writes pits.csv without reasons, locks, or the seed', () => {
    const csv = pitsCsv(state().pits, ['99901', '99902'], { '99901': 'Fixture Team 1' });
    const rows = parseCsv(csv);
    expect(rows).toContainEqual(['area', 'pit', 'team', 'teamName', 'keptFor']);
    expect(rows).toContainEqual(['Gym', 'A1', '99901', 'Fixture Team 1', '']);
    expect(rows).toContainEqual(['Gym', 'A2', '', '', '']);
    expect(rows).toContainEqual(['Gym', 'B4', '', '', 'Pit desk']);
    expect(rows).toContainEqual(['', '', '99902', '', '']);
    expect(rows.some((r) => r[1] === 'A4')).toBe(false);
    expect(csv).not.toMatch(/secret-seed|host/);
  });
});
