import { describe, expect, it } from 'vitest';
import {
  breakdownFromFlat,
  buildCommit,
  computeStandings,
  noShowCommit,
  noShowsBefore,
  planScheduleEdit,
  replaceTeam,
  scheduleChangesCsv,
  scheduleCsv,
  sidesPlayed,
  scheduleEditTargets,
  sideProblems,
  teamsToPutBack,
  teamsWithRemaining,
  withdrawnTeams,
  type MatchRecord,
  type MatchResult,
  type MatchState,
  type ScheduleEdit,
  type ScheduleEditContext,
  type ScheduleEditPlan,
  type Side,
} from '../src/index.js';
import { loadPack } from './data.js';

const pack = loadPack('demo-fictional-ftc');

const t = (n: number): string => String(99900 + n);
const record = (number: number, red: number[], blue: number[], state: MatchState = 'scheduled', extra: { red?: Partial<Side>; blue?: Partial<Side> } = {}): MatchRecord => ({
  match: {
    matchKey: `qm${number}`,
    level: 'qualification',
    number,
    fieldId: '1',
    scheduledStart: `2027-02-06T09:${String(number * 6).padStart(2, '0')}:00.000-08:00`,
    sides: [
      { id: 'red', teams: red.map(t), ...extra.red },
      { id: 'blue', teams: blue.map(t), ...extra.blue },
    ],
  },
  state,
  isReplay: false,
  period: null,
  startedAt: null,
});

/** FTC: 8 teams, 2 a side, 6 matches, 3 each. 99909 and 99910 are on the list but in no match. */
function ftc(records?: MatchRecord[]): ScheduleEditContext {
  return {
    records: records ?? [
      record(1, [1, 2], [3, 4]),
      record(2, [5, 6], [7, 8]),
      record(3, [1, 3], [5, 7]),
      record(4, [2, 4], [6, 8]),
      record(5, [1, 5], [2, 6]),
      record(6, [3, 7], [4, 8]),
    ],
    teams: Array.from({ length: 10 }, (_, i) => t(i + 1)),
    teamsPerSide: 2,
    minGapMatches: 1,
    matchesPerTeam: 3,
  };
}

/** FRC: 6 teams, 3 a side, 4 matches. */
function frc(): ScheduleEditContext {
  return {
    records: [record(1, [1, 2, 3], [4, 5, 6]), record(2, [4, 1, 5], [2, 6, 3]), record(3, [6, 3, 1], [5, 2, 4]), record(4, [2, 4, 6], [3, 1, 5])],
    teams: Array.from({ length: 7 }, (_, i) => t(i + 1)),
    teamsPerSide: 3,
    minGapMatches: 1,
    matchesPerTeam: 4,
  };
}

function ok(plan: ScheduleEditPlan) {
  if (!plan.ok) throw new Error(`${plan.status} ${plan.says} ${(plan.problems ?? []).join(' ')}`);
  return plan;
}
function refused(plan: ScheduleEditPlan) {
  if (plan.ok) throw new Error(`expected a refusal: ${plan.says}`);
  return plan;
}
const sidesOf = (plan: ScheduleEditPlan, key: string): Side[] => ok(plan).changes.find((c) => c.matchKey === key)!.after;

describe('swapping a team in one match', () => {
  it('keeps the slot and the side length, 2 a side for FTC and 3 for FRC', () => {
    const p = ok(planScheduleEdit(ftc(), { kind: 'swap', matchKey: 'qm1', team: t(1), replacement: t(9) }));
    expect(p.changes).toHaveLength(1);
    expect(p.changes[0]!.after).toEqual([
      { id: 'red', teams: [t(9), t(2)] },
      { id: 'blue', teams: [t(3), t(4)] },
    ]);
    expect(p.says).toBe(`Qualification 1: ${t(9)} plays in place of ${t(1)}.`);

    const f = ok(planScheduleEdit(frc(), { kind: 'swap', matchKey: 'qm2', team: t(1), replacement: t(7) }));
    expect(f.changes[0]!.after.map((s) => s.teams)).toEqual([
      [t(4), t(7), t(5)],
      [t(2), t(6), t(3)],
    ]);
  });

  it('marks a surrogate when asked, drops a swapped-out surrogate, and leaves out empty keys', () => {
    const p = ok(planScheduleEdit(ftc(), { kind: 'swap', matchKey: 'qm1', team: t(2), replacement: t(9), surrogate: true }));
    expect(p.changes[0]!.after[0]).toEqual({ id: 'red', teams: [t(1), t(9)], surrogates: [t(9)] });
    expect(p.says).toContain("It plays as a surrogate, so Qualification 1 does not count toward 99909's ranking.");

    const back = replaceTeam(p.changes[0]!.after, t(9), t(10), false);
    expect(back[0]).toEqual({ id: 'red', teams: [t(1), t(10)] });
    expect('surrogates' in back[0]!).toBe(false);
    expect('noShows' in back[0]!).toBe(false);
  });

  it('refuses a match that is loaded, running, committed, or unknown, and a team that does not fit', () => {
    const ctx = ftc([record(1, [1, 2], [3, 4], 'loaded'), record(2, [5, 6], [7, 8], 'running'), record(3, [1, 3], [5, 7], 'committed'), record(4, [2, 4], [6, 8], 'posted'), record(5, [1, 5], [2, 6])]);
    expect(refused(planScheduleEdit(ctx, { kind: 'swap', matchKey: 'qm1', team: t(1), replacement: t(9) }))).toMatchObject({
      status: 409,
      says: 'Qualification 1 is loaded on the field. Unload it first, then change its teams.',
    });
    expect(refused(planScheduleEdit(ctx, { kind: 'swap', matchKey: 'qm2', team: t(5), replacement: t(9) })).says).toBe('Qualification 2 has started, so its teams stay. Mark a no-show instead.');
    expect(refused(planScheduleEdit(ctx, { kind: 'swap', matchKey: 'qm3', team: t(1), replacement: t(9) })).says).toBe('Qualification 3 is committed. A committed match changes only through a correction.');
    expect(refused(planScheduleEdit(ctx, { kind: 'swap', matchKey: 'qm4', team: t(2), replacement: t(9) })).says).toBe('Qualification 4 is posted. A committed match changes only through a correction.');
    expect(refused(planScheduleEdit(ctx, { kind: 'swap', matchKey: 'qm5', team: t(3), replacement: t(9) }))).toMatchObject({ status: 422, says: `Team ${t(3)} is not in Qualification 5.` });
    expect(refused(planScheduleEdit(ctx, { kind: 'swap', matchKey: 'qm5', team: t(1) }))).toMatchObject({ status: 422, says: 'Choose the team that plays in its place.' });
    expect(refused(planScheduleEdit(ctx, { kind: 'swap', matchKey: 'qm5', team: t(1), replacement: '99977' }))).toMatchObject({
      status: 422,
      says: 'Team 99977 is not on the team list. Add it on Teams first.',
    });
    expect(refused(planScheduleEdit(ctx, { kind: 'swap', matchKey: 'qm5', team: t(1), replacement: t(6) }))).toMatchObject({ status: 409, says: `Team ${t(6)} is already in Qualification 5.` });
    expect(refused(planScheduleEdit(ctx, { kind: 'swap', matchKey: 'qm99', team: t(1), replacement: t(9) })).status).toBe(404);
  });

  it('notes a close match for the new team, and never blocks on it', () => {
    const p = ok(planScheduleEdit(ftc(), { kind: 'swap', matchKey: 'qm2', team: t(5), replacement: t(1) }));
    expect(p.notes).toEqual([`Team ${t(1)} also plays Qualification 1, 1 match away.`, `Team ${t(1)} also plays Qualification 3, 1 match away.`]);
  });
});

describe('no-shows', () => {
  it('defaults to a zero, stores not counted, refuses a repeat and a committed match, and clears', () => {
    const zero = ok(planScheduleEdit(ftc(), { kind: 'noShow', matchKey: 'qm1', team: t(2) }));
    expect(zero.changes[0]!.after[0]).toEqual({ id: 'red', teams: [t(1), t(2)], noShows: [{ team: t(2), counts: 'zero' }] });
    expect(zero.says).toBe(`Qualification 1: ${t(2)} is a no-show. It counts as a zero for ${t(2)}, by the season rules.`);

    const nc = ok(planScheduleEdit(ftc(), { kind: 'noShow', matchKey: 'qm1', team: t(3), counts: 'notCounted' }));
    expect(nc.changes[0]!.after[1]!.noShows).toEqual([{ team: t(3), counts: 'notCounted' }]);
    expect(nc.says).toContain(`Qualification 1 does not count toward ${t(3)}'s ranking.`);

    const marked = ftc([record(1, [1, 2], [3, 4], 'loaded', { red: { noShows: [{ team: t(2), counts: 'zero' }] } }), record(2, [5, 6], [7, 8], 'committed')]);
    expect(refused(planScheduleEdit(marked, { kind: 'noShow', matchKey: 'qm1', team: t(2) }))).toMatchObject({ status: 409, says: `Team ${t(2)} is already a no-show in Qualification 1.` });
    expect(refused(planScheduleEdit(marked, { kind: 'noShow', matchKey: 'qm2', team: t(5) })).says).toBe('Qualification 2 is committed. A committed match changes only through a correction.');
    expect(refused(planScheduleEdit(marked, { kind: 'noShow', matchKey: 'qm1', team: t(1), counts: 'half' as never })).status).toBe(422);

    const cleared = ok(planScheduleEdit(marked, { kind: 'clearNoShow', matchKey: 'qm1', team: t(2) }));
    expect(cleared.changes[0]!.after[0]).toEqual({ id: 'red', teams: [t(1), t(2)] });
    expect(cleared.says).toBe(`Qualification 1: the no-show for ${t(2)} is cleared.`);
    expect(refused(planScheduleEdit(marked, { kind: 'clearNoShow', matchKey: 'qm1', team: t(1) }))).toMatchObject({ status: 409, says: `Team ${t(1)} is not marked a no-show in Qualification 1.` });
  });

  it('commits a zero no-show as a loss with no ranking points and leaves a not-counted one out', () => {
    const sides: Side[] = [
      { id: 'red', teams: [t(1), t(2)], noShows: [{ team: t(2), counts: 'zero' }] },
      { id: 'blue', teams: [t(3), t(4)], noShows: [{ team: t(4), counts: 'notCounted' }] },
    ];
    const ns = noShowCommit(sides);
    expect(ns.dq).toEqual([t(2)]);
    expect(ns.sides[1]!.surrogates).toEqual([t(4)]);
    expect(ns.sides[0]!.surrogates).toBeUndefined();

    const c = buildCommit(pack, ns.sides, breakdownFromFlat(pack, ns.sides, {}), { dq: ns.dq, headToHead: true, tier: 'standard' });
    const result: MatchResult = {
      matchKey: 'qm1',
      eventId: 'e1',
      official: true,
      source: 'openarena',
      sides: c.sides.map((s) => ({ ...s, disqualified: c.pack.dq[s.id] ?? [], surrogates: c.pack.surrogates[s.id] ?? [], rankingPoints: c.pack.rp[s.id] ?? {}, aggregates: c.pack.aggregates[s.id] ?? {} })),
      ...(c.result ? { result: c.result } : {}),
      breakdown: c.pack.breakdown,
      committedAt: '2027-02-06T09:10:00.000-08:00',
    };
    const all = [t(1), t(2), t(3), t(4)];
    const before = computeStandings(pack, [], all, { seed: 's', asOfMatch: null, official: true });
    const after = computeStandings(pack, [result], all, { seed: 's', asOfMatch: 'qm1', official: true });
    const row = (s: typeof after, team: string) => s.rows.find((r) => r.team === team)!;
    expect(row(after, t(2)).matchesCounted).toBe(row(before, t(2)).matchesCounted + 1);
    expect(row(after, t(2)).losses).toBe(1);
    expect(row(after, t(2)).rankingScore).toBe(0);
    expect(row(after, t(4))).toMatchObject({ matchesCounted: 0, wins: 0, losses: 0, ties: 0, rankingScore: 0 });
  });
});

describe('withdrawing a team', () => {
  const withStates = () => ftc([record(1, [1, 2], [3, 4], 'committed'), record(2, [5, 6], [7, 8]), record(3, [1, 3], [5, 7], 'loaded'), record(4, [2, 4], [6, 8], 'posted'), record(5, [1, 5], [2, 6]), record(6, [3, 7], [4, 8])]);

  it('changes only matches that have not started, as a no-show that does not count', () => {
    const p = ok(planScheduleEdit(withStates(), { kind: 'withdraw', team: t(1) }));
    expect(p.changes.map((c) => c.matchKey)).toEqual(['qm5']);
    expect(sidesOf(p, 'qm5')[0]!.noShows).toEqual([{ team: t(1), counts: 'notCounted' }]);
    expect(p.says).toBe(`Team ${t(1)} is withdrawn from 1 match: Qualification 5. It is a no-show there, and those matches do not count toward its ranking.`);
  });

  it('takes the team out of a match that waits for its replay, and names one on the field', () => {
    const records = [record(1, [1, 2], [3, 4], 'replayPending'), record(2, [5, 6], [7, 8]), record(3, [1, 3], [5, 7], 'loaded'), record(4, [1, 4], [6, 8], 'aborted'), record(5, [1, 5], [2, 6], 'running'), record(6, [3, 7], [1, 8])];
    const p = ok(planScheduleEdit(ftc(records), { kind: 'withdraw', team: t(1), replacement: t(9) }));
    expect(p.changes.map((c) => c.matchKey)).toEqual(['qm1', 'qm6']);
    expect(p.notes).toContain(`Qualification 3 is loaded and still has team ${t(1)}. Mark a no-show there, or unload it and withdraw the team again.`);
    expect(p.notes).toContain(`Qualification 4 is stopped and still has team ${t(1)}. Mark a no-show there, or unload it and withdraw the team again.`);
    expect(p.notes.join(' ')).not.toContain('Qualification 5 is');
    expect(teamsWithRemaining([records[0]!])).toEqual([t(1), t(2), t(3), t(4)]);
    expect(refused(planScheduleEdit(ftc([records[2]!]), { kind: 'withdraw', team: t(1) })).says).toBe(`Qualification 3 is loaded and still has team ${t(1)}. Mark a no-show there, or unload it and withdraw the team again.`);
  });

  it('swaps in a replacement, and keeps a no-show where the replacement already plays', () => {
    const p = ok(planScheduleEdit(ftc(), { kind: 'withdraw', team: t(2), replacement: t(9) }));
    expect(p.changes.map((c) => c.matchKey)).toEqual(['qm1', 'qm4', 'qm5']);
    expect(sidesOf(p, 'qm4')[0]!.teams).toEqual([t(9), t(4)]);
    expect(p.says).toContain(`Team ${t(9)} plays in its place.`);

    const q = ok(planScheduleEdit(ftc(), { kind: 'withdraw', team: t(1), replacement: t(5) }));
    expect(sidesOf(q, 'qm1')[0]!.teams).toEqual([t(5), t(2)]);
    expect(sidesOf(q, 'qm5')[0]).toEqual({ id: 'red', teams: [t(1), t(5)], noShows: [{ team: t(1), counts: 'notCounted' }] });
    expect(q.notes).toContain(`Team ${t(5)} is already in Qualification 5, so ${t(1)} stays there as a no-show that does not count.`);
  });

  it('refuses a team with no matches left and a team not in the schedule', () => {
    const done = ftc([record(1, [1, 2], [3, 4], 'committed'), record(2, [5, 6], [7, 8])]);
    expect(refused(planScheduleEdit(done, { kind: 'withdraw', team: t(1) }))).toMatchObject({ status: 409, says: `Team ${t(1)} has no matches left that have not started.` });
    expect(refused(planScheduleEdit(done, { kind: 'withdraw', team: t(9) }))).toMatchObject({ status: 422, says: `Team ${t(9)} is not in the schedule.` });
  });
});

describe('putting a withdrawn team back', () => {
  /** The schedule after some changes, with the log of them. */
  function after(...inputs: Array<Parameters<typeof planScheduleEdit>[1]>): ScheduleEditContext {
    return more({ ...ftc([record(1, [1, 2], [3, 4], 'scheduled', { red: { surrogates: [t(2)] } }), ...ftc().records.slice(1)]), edits: [] }, ...inputs);
  }
  function more(ctx: ScheduleEditContext, ...inputs: Array<Parameters<typeof planScheduleEdit>[1]>): ScheduleEditContext {
    for (const input of inputs) {
      const p = ok(planScheduleEdit(ctx, input));
      const sides = new Map(p.changes.map((c) => [c.matchKey, c.after]));
      const surrogateIn = p.changes.filter((c) => c.before.some((s) => s.surrogates?.includes(input.team))).map((c) => c.matchKey);
      const edit: ScheduleEdit = { seq: ctx.edits!.length + 1, at: '', kind: input.kind, team: input.team, replacement: input.replacement ?? null, counts: null, surrogate: false, matchKeys: [...sides.keys()], surrogateIn, noShowIn: noShowsBefore(input.team, p.changes), reason: 'Shop test', byRole: 'admin' };
      ctx = { ...ctx, edits: [...ctx.edits!, edit], records: ctx.records.map((r) => ({ ...r, match: { ...r.match, sides: sides.get(r.match.matchKey) ?? r.match.sides } })) };
    }
    return ctx;
  }
  const sides = (ctx: ScheduleEditContext) => ctx.records.map((r) => r.match.sides);

  it('gives back its matches, from a replacement too, and a surrogate stays one', () => {
    for (const replacement of [null, t(9), t(1)]) {
      const ctx = after({ kind: 'withdraw', team: t(2), replacement }, { kind: 'putBack', team: t(2) });
      expect(sides(ctx)).toEqual(sides(after()));
      expect(teamsToPutBack(ctx.records, ctx.teams, ctx.edits)).toEqual([]);
    }
  });

  it('leaves a place another team has now, and says so', () => {
    const p = ok(planScheduleEdit(after({ kind: 'withdraw', team: t(2) }, { kind: 'swap', matchKey: 'qm4', team: t(2), replacement: t(10) }), { kind: 'putBack', team: t(2) }));
    expect(p.changes.map((c) => c.matchKey)).toEqual(['qm1', 'qm5']);
    expect(p.notes).toEqual([`Another team has the place of ${t(2)} in Qualification 4 now, so that match stays as it is.`]);
  });

  it('gives back the other matches when only one no-show was cleared', () => {
    const ctx = after({ kind: 'withdraw', team: t(2) }, { kind: 'clearNoShow', matchKey: 'qm4', team: t(2) });
    expect(teamsToPutBack(ctx.records, ctx.teams, ctx.edits)).toEqual([t(2)]);
    expect(ok(planScheduleEdit(ctx, { kind: 'putBack', team: t(2) })).changes.map((c) => c.matchKey)).toEqual(['qm1', 'qm5']);
  });

  it('leaves a no-show marked after the team was put back', () => {
    const back = [{ kind: 'withdraw', team: t(2) }, { kind: 'putBack', team: t(2) }] as const;
    const ctx = after(...back, { kind: 'noShow', matchKey: 'qm4', team: t(2) });
    expect(teamsToPutBack(ctx.records, ctx.teams, ctx.edits)).toEqual([]);
    expect(refused(planScheduleEdit(ctx, { kind: 'putBack', team: t(2) })).says).toContain('is not withdrawn');
    // The same for a place the desk gave away again.
    const swapped = after({ kind: 'withdraw', team: t(2), replacement: t(9) }, back[1], { kind: 'swap', matchKey: 'qm4', team: t(2), replacement: t(9) });
    expect(teamsToPutBack(swapped.records, swapped.teams, swapped.edits)).toEqual([]);
  });

  it('keeps a withdrawn team out when it loses the place it was filling', () => {
    const ctx = after({ kind: 'withdraw', team: t(7) }, { kind: 'withdraw', team: t(2), replacement: t(7) });
    expect(withdrawnTeams(ctx.edits)).toEqual([t(2)]);
    expect(withdrawnTeams(after({ kind: 'withdraw', team: t(7) }, { kind: 'withdraw', team: t(2), replacement: t(7) }, { kind: 'putBack', team: t(2) }).edits)).toEqual([t(7)]);
  });

  it('gives back a match that waits for its replay, and says what to do with one on the field', () => {
    const at = (ctx: ScheduleEditContext, state: MatchState): ScheduleEditContext => ({ ...ctx, records: ctx.records.map((r) => (r.match.number === 4 ? { ...r, state } : r)) });
    const ctx = after({ kind: 'withdraw', team: t(2), replacement: t(9) });
    expect(ok(planScheduleEdit(at(ctx, 'replayPending'), { kind: 'putBack', team: t(2) })).changes.map((c) => c.matchKey)).toEqual(['qm1', 'qm4', 'qm5']);
    for (const [state, word] of [['loaded', 'loaded'], ['aborted', 'stopped']] as const) {
      const p = ok(planScheduleEdit(at(ctx, state), { kind: 'putBack', team: t(2) }));
      expect(p.changes.map((c) => c.matchKey)).toEqual(['qm1', 'qm5']);
      expect(p.notes).toEqual([`Qualification 4 is ${word} with ${t(9)} in place of ${t(2)}. Unload it, then put the team back again.`]);
      // Unloaded, that match can still be given back.
      const later = at(more(at(ctx, state), { kind: 'putBack', team: t(2) }), 'scheduled');
      expect(teamsToPutBack(later.records, later.teams, later.edits)).toEqual([t(2)]);
      expect(sides(more(later, { kind: 'putBack', team: t(2) }))).toEqual(sides(after()));
    }
    expect(ok(planScheduleEdit(at(ctx, 'running'), { kind: 'putBack', team: t(2) })).notes).toEqual([`Qualification 4 has started with ${t(9)} in place of ${t(2)}, so it stays as it is.`]);
  });

  it('restores a no-show marked before the team withdrew, also after two withdrawals', () => {
    const marked = after({ kind: 'noShow', matchKey: 'qm4', team: t(2), counts: 'zero' });
    for (const replacement of [null, t(9)]) {
      const out = more(marked, { kind: 'withdraw', team: t(2) }, { kind: 'withdraw', team: t(2), replacement });
      const p = ok(planScheduleEdit(out, { kind: 'putBack', team: t(2) }));
      expect(p.says).toMatch(new RegExp(`^Team ${t(2)} is back and plays 2 matches: Qualification 1.*, Qualification 5`));
      expect(p.notes).toEqual([`Team ${t(2)} is a no-show in Qualification 4 again, as before it withdrew. If it plays there, clear that no-show.`]);
      expect(sides(more(out, { kind: 'putBack', team: t(2) }))).toEqual(sides(marked));
    }
    // One the desk cleared in between stays cleared.
    const cleared = more(marked, { kind: 'withdraw', team: t(2) }, { kind: 'clearNoShow', matchKey: 'qm4', team: t(2) }, { kind: 'withdraw', team: t(2) }, { kind: 'putBack', team: t(2) });
    expect(sides(cleared)).toEqual(sides(after()));
  });

  it('forgets a no-show from before the team withdrew once a change has it play that match again', () => {
    const out = after({ kind: 'noShow', matchKey: 'qm4', team: t(2), counts: 'zero' }, { kind: 'withdraw', team: t(2), replacement: t(9) });
    for (const again of [{ kind: 'swap', matchKey: 'qm4', team: t(9), replacement: t(2) }, { kind: 'withdraw', team: t(9), replacement: t(2) }] as const) {
      const p = ok(planScheduleEdit(more(out, again, { kind: 'withdraw', team: t(2) }), { kind: 'putBack', team: t(2) }));
      expect(p.changes.find((c) => c.matchKey === 'qm4')!.after.flatMap((s) => s.noShows ?? [])).toEqual([]);
      expect(p.notes.join(' ')).not.toContain('as before it withdrew');
    }
  });

  it('works with no match left, and names a match under way', () => {
    const ctx = after({ kind: 'withdraw', team: t(2) });
    const records = ctx.records.map((r) => ({ ...r, state: r.match.number === 5 ? ('running' as const) : ('posted' as const) }));
    const p = ok(planScheduleEdit({ ...ctx, records }, { kind: 'putBack', team: t(2) }));
    expect(p).toMatchObject({ changes: [], says: `Team ${t(2)} is back. No match changes.`, notes: [`Team ${t(2)} is still a no-show in Qualification 5. If it plays there, clear that no-show.`] });
    expect(refused(planScheduleEdit(after(), { kind: 'putBack', team: t(2) })).says).toBe(`Team ${t(2)} is not withdrawn, so there is nothing to put back.`);
  });
});

describe('adding a late team', () => {
  it('takes withdrawn places with time between its matches, and says how many it got', () => {
    const w = ok(planScheduleEdit(ftc(), { kind: 'withdraw', team: t(2) }));
    const after = ftc(ftc().records.map((r) => {
      const c = w.changes.find((x) => x.matchKey === r.match.matchKey);
      return c ? { ...r, match: { ...r.match, sides: c.after } } : r;
    }));
    const p = ok(planScheduleEdit(after, { kind: 'lateTeam', team: t(9) }));
    // Q5 is one match after Q4, so it is skipped.
    expect(p.changes.map((c) => c.matchKey)).toEqual(['qm1', 'qm4']);
    expect(sidesOf(p, 'qm1')[0]).toEqual({ id: 'red', teams: [t(1), t(9)] });
    expect(p.says).toBe(`Team ${t(9)} plays 2 matches: Qualification 1 in place of ${t(2)}, Qualification 4 in place of ${t(2)}. That is 2 of the 3 the others play.`);
  });

  it('fills a not-counted no-show before a surrogate, and stops at matches per team', () => {
    const ctx = ftc([
      record(1, [1, 2], [3, 4], 'scheduled', { red: { surrogates: [t(2)], noShows: [{ team: t(1), counts: 'notCounted' }] } }),
      record(2, [5, 6], [7, 8]),
      record(3, [1, 3], [5, 7], 'scheduled', { blue: { surrogates: [t(7)] } }),
      record(4, [2, 4], [6, 8]),
      record(5, [1, 5], [2, 6], 'scheduled', { blue: { surrogates: [t(6)] } }),
    ]);
    const p = ok(planScheduleEdit({ ...ctx, matchesPerTeam: 2 }, { kind: 'lateTeam', team: t(9) }));
    expect(p.changes.map((c) => c.matchKey)).toEqual(['qm1', 'qm3']);
    expect(sidesOf(p, 'qm1')[0]).toEqual({ id: 'red', teams: [t(9), t(2)], surrogates: [t(2)] });
    expect(sidesOf(p, 'qm3')[1]).toEqual({ id: 'blue', teams: [t(5), t(9)] });
  });

  it('counts a no-show that scored zero as one of the matches of the team', () => {
    const ctx = ftc([record(1, [1, 2], [3, 4], 'posted', { red: { noShows: [{ team: t(1), counts: 'zero' }] } }), record(2, [5, 6], [7, 8], 'scheduled', { red: { surrogates: [t(5)] } })]);
    expect(refused(planScheduleEdit({ ...ctx, matchesPerTeam: 1 }, { kind: 'lateTeam', team: t(1) })).says).toContain('already has 1 match');
  });

  it('refuses when there is no open place, or the team already plays enough', () => {
    expect(refused(planScheduleEdit(ftc(), { kind: 'lateTeam', team: t(9) }))).toMatchObject({ status: 409, says: expect.stringContaining('There is no open place for 99909.') });
    expect(refused(planScheduleEdit(ftc(), { kind: 'lateTeam', team: t(1) })).says).toBe(`Team ${t(1)} already has 3 matches.`);
    expect(refused(planScheduleEdit(ftc(), { kind: 'lateTeam', team: '99977' })).says).toBe('Team 99977 is not on the team list. Add it on Teams first.');
  });
});

describe('checks and lists', () => {
  it('finds a side over its size, a changed length, and a team twice', () => {
    expect(sideProblems([{ id: 'red', teams: [t(1), t(2), t(3)] }], 2, [{ id: 'red', teams: [t(1), t(2)] }])).toEqual(['Red had 2 teams and would have 3.', 'Red has 3 teams. A side holds at most 2.']);
    expect(sideProblems([{ id: 'red', teams: [t(1), t(2)] }, { id: 'blue', teams: [t(2), t(4)] }], 2)).toEqual([`Team ${t(2)} is in the match twice.`]);
    // A schedule wider than the program allows is refused, with the problem named.
    const p = refused(planScheduleEdit({ ...ftc(), teamsPerSide: 1 }, { kind: 'swap', matchKey: 'qm1', team: t(1), replacement: t(9) }));
    expect(p.status).toBe(409);
    expect(p.problems).toContain('Qualification 1: Red has 2 teams. A side holds at most 1.');
  });

  it('lists the matches each change can name and the teams with matches left', () => {
    const ctx = ftc([record(1, [1, 2], [3, 4], 'committed'), record(2, [5, 6], [7, 8], 'loaded', { red: { noShows: [{ team: t(5), counts: 'zero' }] } }), record(3, [1, 3], [5, 7])]);
    expect(scheduleEditTargets(ctx.records, 'swap').map((r) => r.match.matchKey)).toEqual(['qm3']);
    expect(scheduleEditTargets(ctx.records, 'noShow').map((r) => r.match.matchKey)).toEqual(['qm2', 'qm3']);
    expect(scheduleEditTargets(ctx.records, 'clearNoShow').map((r) => r.match.matchKey)).toEqual(['qm2']);
    expect(scheduleEditTargets(ctx.records, 'withdraw')).toEqual([]);
    expect(teamsWithRemaining(ctx.records)).toEqual([t(1), t(3), t(5), t(7)]);
  });

  it('drops a no-show whose zero a correction took back, and keeps the rest', () => {
    const sides = [{ id: 'red', teams: [t(1), t(2)], surrogates: [t(2)], noShows: [{ team: t(1), counts: 'zero' as const }, { team: t(2), counts: 'notCounted' as const }] }, { id: 'blue', teams: [t(3), t(4)] }];
    const result = (dq: string[]) => ({ sides: [{ id: 'red', disqualified: dq }, { id: 'blue', disqualified: [] }] });
    expect(sidesPlayed(sides)).toEqual(sides);
    expect(sidesPlayed(sides, result([t(1)]))).toEqual(sides);
    expect(sidesPlayed(sides, result([]))).toEqual([{ ...sides[0], noShows: [{ team: t(2), counts: 'notCounted' }] }, sides[1]]);
    expect(sidesPlayed([{ id: 'red', teams: [t(1)], noShows: [{ team: t(1), counts: 'zero' }] }], result([]))).toEqual([{ id: 'red', teams: [t(1)] }]);
  });

  it('writes no-shows and changed matches in schedule.csv, and every change in schedule-changes.csv', () => {
    const records = ftc().records;
    records[0] = record(1, [1, 2], [3, 4], 'scheduled', { red: { noShows: [{ team: t(2), counts: 'zero' }] } });
    const csv = scheduleCsv(records.map((r) => r.match), ['red', 'blue'], 2, new Set(['qm1']), 'America/New_York');
    const lines = csv.split(/\r?\n/);
    expect(lines.find((l) => l.startsWith('match,'))).toBe('match,matchName,level,number,field,scheduledStart,red1,red2,blue1,blue2,surrogates,noShows,changed,localDate,localTime,timeZone');
    expect(lines.find((l) => l.startsWith('qm1,'))!).toMatch(new RegExp(`,,${t(2)},yes,`));
    expect(lines.find((l) => l.startsWith('qm2,'))!).toMatch(/,,,,\d{4}-\d{2}-\d{2},\d{2}:\d{2},America\/New_York$/);
    // The exact start stays as it was, and the last columns give it by the event's clock.
    const late = { ...records[1]!.match, scheduledStart: '2026-12-26T14:05:43.000Z' };
    expect(scheduleCsv([late], ['red', 'blue'], 2, new Set(), 'America/New_York')).toMatch(/,2026-12-26T14:05:43\.000Z,.*,2026-12-26,09:05,America\/New_York\r\n$/);

    const edits: ScheduleEdit[] = [
      { seq: 10, at: '2027-02-06T09:05:00.000-08:00', kind: 'noShow', team: t(2), replacement: null, counts: 'zero', surrogate: false, matchKeys: ['qm1'], reason: 'Robot not here', byRole: 'admin' },
      { seq: 12, at: '2027-02-06T09:20:00.000-08:00', kind: 'withdraw', team: t(3), replacement: t(9), counts: null, surrogate: true, matchKeys: ['qm1', 'qm3'], reason: 'Left early', byRole: 'admin' },
    ];
    const changes = scheduleChangesCsv(edits, { qm1: 'Qualification 1', qm3: 'Qualification 3' });
    expect(changes.split(/\r?\n/)[0]).toBe('Schedule changes');
    expect(changes).toContain('at,change,matches,matchNames,team,replacement,counts,surrogate,role,reason');
    expect(changes).toContain('Counts as a zero');
    expect(changes).toContain('Team withdrawn');
    expect(changes).toContain('qm1 qm3,Qualification 1; Qualification 3,99903,99909,,yes,admin,Left early');
    expect(changes).toContain('Robot not here');
    for (const text of [csv, changes]) expect(text).not.toMatch(/[\u2013\u2014]/);
  });
});
