import { describe, expect, it } from 'vitest';
import {
  buildCommit,
  checkScheduleQuality,
  commitBlockers,
  computeStandings,
  correctionChanges,
  correctionsCsv,
  defaultStations,
  entryProblems,
  flattenBreakdown,
  breakdownFromFlat,
  formatClock,
  generateSchedule,
  importTeamsCsv,
  lostPartWords,
  mergeEntries,
  parseCsv,
  pathsForStation,
  readClock,
  resultsCsv,
  scheduleTimes,
  shapeFromProfile,
  soundCuesBetween,
  toCsv,
  liveComparisonWord,
  HEAD_REFEREE_STATION,
  type MatchResult,
  type ScheduleRequest,
  type StationEntry,
} from '../src/index.js';
import { loadPack, loadProfile } from './data.js';

const pack = loadPack('demo-fictional-ftc');
const ftc = loadProfile('ftc');
const frc = loadProfile('frc');
const tablePlay = loadProfile('table-play');

const teams = (n: number, from = 99901) => Array.from({ length: n }, (_, i) => String(from + i));

function request(n: number, extra: Partial<ScheduleRequest> = {}): ScheduleRequest {
  return {
    level: 'qualification',
    teams: teams(n),
    matchesPerTeam: 5,
    fieldIds: ['1', '2'],
    cycleTimeSec: 420,
    startAt: '2027-02-06T09:00:00.000-08:00',
    breaks: [],
    minGapMatches: 3,
    seed: 'test-seed',
    ...extra,
  };
}

describe('CSV', () => {
  it('reads quotes, doubled quotes, CRLF, and a byte order mark', () => {
    const rows = parseCsv('\ufeffnumber,displayName\r\n99901,"Gear, Inc."\r\n99902,"Say ""hi"""\n');
    expect(rows).toEqual([
      ['number', 'displayName'],
      ['99901', 'Gear, Inc.'],
      ['99902', 'Say "hi"'],
    ]);
  });

  it('writes CSV a spreadsheet will not run as a formula', () => {
    const text = toCsv([['=1+1', '-5', '-x', 'a,b', 3, true, null]]);
    expect(text).toBe(`'=1+1,-5,'-x,"a,b",3,yes,\r\n`);
    expect(parseCsv(text)[0]).toEqual(["'=1+1", '-5', "'-x", 'a,b', '3', 'yes', '']);
  });
});

describe('corrections report', () => {
  const result = (gears: number, dq: number[]) => ({
    breakdown: { sides: { red: { values: { autoGears: gears }, robots: [] }, blue: { values: { autoGears: 2 }, robots: [] } }, field: {} },
    sides: [
      { id: 'red', disqualified: dq },
      { id: 'blue', disqualified: [] },
    ],
  }) as unknown as MatchResult;

  it('names each changed value and a disqualification that changes no total', () => {
    expect(correctionChanges(result(3, []), result(5, []))).toEqual([{ path: 's.red.autoGears', before: 3, after: 5 }]);
    const dqOnly = correctionChanges(result(3, []), result(3, [99901]));
    expect(dqOnly).toEqual([{ path: 'red.disqualified', before: '', after: '99901' }]);
    const csv = correctionsCsv(
      [{ matchKey: 'qm1', eventId: 'e2', supersedes: 'e1', reason: 'Video review.', byRole: 'official', at: '2027-01-16T10:00:00.000-08:00', beforeScores: { red: 10 }, afterScores: { red: 10 }, changes: dqOnly, secondConfirmation: false }],
      [],
    );
    expect(csv).toContain('red.disqualified: none to 99901');
  });
});

describe('team import', () => {
  it('imports team-level fields, sorts by number, and fills short names', () => {
    const r = importTeamsCsv('number,displayName,city\n99903,Cogs,Springfield\n99901,The Gearheads,Riverton\n', ftc);
    expect(r.problems).toEqual([]);
    expect(r.teams.map((t) => t.number)).toEqual(['99901', '99903']);
    expect(r.teams[0]!.shortName).toBe('The Gearhead');
  });

  it('refuses unknown columns, bad numbers, and duplicates with sentences', () => {
    expect(importTeamsCsv('number,email\n1,a@b\n', ftc).problems[0]).toMatch(/column "email"/);
    const r = importTeamsCsv('number\n012\n99901\n99901\n', ftc);
    expect(r.teams).toEqual([]);
    expect(r.problems.join(' ')).toMatch(/not a team number/);
    expect(r.problems.join(' ')).toMatch(/already in the list/);
  });

  it('skips the free-text notes column and says so', () => {
    const r = importTeamsCsv('number,notes\n99901,anything\n', ftc);
    expect(r.problems).toEqual([]);
    expect(r.notes[0]).toMatch(/notes column was skipped/);
    expect(Object.keys(r.teams[0]!)).not.toContain('notes');
  });
});

describe('schedule generator', () => {
  const shape = shapeFromProfile(ftc);

  it('passes every quality rule for 40 FTC teams, 5 matches each, well within 60 seconds', () => {
    const t0 = Date.now();
    const r = generateSchedule(request(40), shape, { surrogateMatchIndex: 3 });
    expect(Date.now() - t0).toBeLessThan(60_000);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.draft.matches).toHaveLength(50);
    for (const q of r.draft.quality) expect({ rule: q.rule, passed: q.passed, says: q.says }).toMatchObject({ passed: true });
    expect(r.draft.matches[0]!.matchKey).toBe('qm1');
    expect(r.draft.matches[1]!.fieldId).toBe('2');
  });

  it('fails the turnaround check when the gap asked for does not fit, so publishing needs the explicit accept', () => {
    // 12 teams, 4 per match: at most 2 matches fit between a team's own matches, short of the 3 asked for.
    const r = generateSchedule(request(12, { minGapMatches: 3 }), shape);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const q = Object.fromEntries(r.draft.quality.map((x) => [x.rule, x]));
    expect(q.minTurnaround!.passed).toBe(false);
    expect(q.minTurnaround!.says).toMatch(/2 is the most that fits, not the 3 that team rest needs\. Set more Minutes between starts on one field, use one field, or accept/);
    const ok = generateSchedule(request(12, { minGapMatches: 2 }), shape);
    expect(ok.ok && Object.fromEntries(ok.draft.quality.map((x) => [x.rule, x])).minTurnaround!.passed).toBe(true);
  });

  it('names the box with a wrong time between starts, and nothing without a box', () => {
    // The core works the gap out from the time, so 0 minutes asks for an endless one.
    expect(generateSchedule(request(12, { cycleTimeSec: 0, minGapMatches: Infinity }), shape)).toEqual({ ok: false, problems: ['Minutes between starts on one field must be a number more than 0.'] });
    expect(generateSchedule(request(12, { minGapMatches: -1 }), shape)).toMatchObject({ ok: false, problems: [expect.stringContaining('minimum gap')] });
  });

  it('is reproducible from its seed', () => {
    const a = generateSchedule(request(16), shape);
    const b = generateSchedule(request(16), shape);
    const c = generateSchedule(request(16, { seed: 'other' }), shape);
    expect(a.ok && b.ok && c.ok).toBe(true);
    if (!a.ok || !b.ok || !c.ok) return;
    expect(JSON.stringify(a.draft.matches)).toBe(JSON.stringify(b.draft.matches));
    expect(a.draft.draftId).toBe(b.draft.draftId);
    expect(JSON.stringify(a.draft.matches)).not.toBe(JSON.stringify(c.draft.matches));
  });

  it('marks surrogate appearances when the count does not divide evenly', () => {
    const r = generateSchedule(request(10, { matchesPerTeam: 5, minGapMatches: 1 }), shape, { surrogateMatchIndex: 3 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    // 10 teams x 5 = 50 appearances; 13 matches x 4 = 52, so 2 surrogate appearances.
    expect(r.draft.matches).toHaveLength(13);
    const surrogates = r.draft.matches.flatMap((m) => m.sides.flatMap((s) => s.surrogates ?? []));
    expect(surrogates).toHaveLength(2);
    const q = Object.fromEntries(r.draft.quality.map((x) => [x.rule, x]));
    expect(q.equalMatches!.passed).toBe(true);
    expect(q.surrogates!.says).toMatch(/2 teams play one extra match as a surrogate/);
    // Never the same team twice in one match.
    for (const m of r.draft.matches) {
      const all = m.sides.flatMap((s) => s.teams);
      expect(new Set(all).size).toBe(all.length);
    }
  });

  it('handles FRC 3 vs 3 with 40 teams and 12 matches each', () => {
    const r = generateSchedule(request(40, { matchesPerTeam: 12, minGapMatches: 3, fieldIds: ['1'] }), shapeFromProfile(frc));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.draft.matches).toHaveLength(80);
    expect(r.draft.quality.filter((q) => !q.passed).map((q) => q.says)).toEqual([]);
  }, 60_000);

  it('handles table play: one team per table', () => {
    const shape = shapeFromProfile(tablePlay, ['A', 'B', 'C', 'D']);
    const r = generateSchedule(request(12, { matchesPerTeam: 3, minGapMatches: 1, fieldIds: ['tables'] }), shape);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.draft.matches[0]!.sides.map((s) => s.id)).toEqual(['A', 'B', 'C', 'D']);
    expect(r.draft.quality.find((q) => q.rule === 'partnerRepeats')!.says).toMatch(/no partners/);
  });

  it('refuses an impossible request with sentences', () => {
    const r = generateSchedule(request(3), shape);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.problems[0]).toMatch(/at least 4 teams/);
  });

  it('flags a hand-made schedule that breaks the rules', () => {
    const m = (n: number, red: string[], blue: string[]) => ({ matchKey: `qm${n}`, level: 'qualification' as const, number: n, fieldId: '1', scheduledStart: '', sides: [{ id: 'red', teams: red }, { id: 'blue', teams: blue }] });
    // Team 1 plays back to back, on red both times, with the same partner.
    const matches = [m(1, ['1', '2'], ['3', '4']), m(2, ['1', '2'], ['5', '6']), m(3, ['7', '8'], ['3', '4']), m(4, ['5', '6'], ['7', '8'])];
    const q = Object.fromEntries(checkScheduleQuality(matches, { teams: ['1', '2', '3', '4', '5', '6', '7', '8'], matchesPerTeam: 2, minGapMatches: 1 }, shape).map((x) => [x.rule, x]));
    expect(q.minTurnaround!.passed).toBe(false);
    expect(q.minTurnaround!.says).toMatch(/Only 0 matches/);
    expect(q.partnerRepeats!.passed).toBe(false);
    const lopsided = [m(1, ['1', '2'], ['3', '4']), m(2, ['1', '3'], ['2', '4']), m(3, ['1', '4'], ['2', '3'])];
    const q2 = Object.fromEntries(checkScheduleQuality(lopsided, { teams: ['1', '2', '3', '4'], matchesPerTeam: 3, minGapMatches: 0 }, shape).map((x) => [x.rule, x]));
    expect(q2.sideBalance!.passed).toBe(false);
    expect(q2.sideBalance!.says).toMatch(/team 1/);
    expect(q.partnerRepeats!.says).toMatch(/partner 2 times/);
  });

  it('moves start times past a break', () => {
    const times = scheduleTimes(4, {
      startAt: '2027-02-06T09:00:00.000-08:00',
      cycleTimeSec: 600,
      fieldIds: ['1'],
      breaks: [{ kind: 'lunch', startsAt: '2027-02-06T09:15:00.000-08:00', endsAt: '2027-02-06T10:00:00.000-08:00', label: 'Lunch' }],
    });
    expect(times).toEqual(['2027-02-06T09:00:00.000-08:00', '2027-02-06T09:10:00.000-08:00', '2027-02-06T10:00:00.000-08:00', '2027-02-06T10:10:00.000-08:00']);
  });
});

describe('match clock', () => {
  it('counts down through AUTO, holds through the transition, and ends at 0:00', () => {
    expect(formatClock(readClock(pack, 0).displaySec)).toBe('2:30');
    expect(readClock(pack, 10_000).period!.id).toBe('auto');
    const t = readClock(pack, 33_000);
    expect(t.period!.id).toBe('transition');
    expect(t.held).toBe(true);
    expect(formatClock(t.displaySec)).toBe('2:00');
    expect(formatClock(readClock(pack, 39_000).displaySec)).toBe('1:59');
    const end = readClock(pack, 158_000);
    expect(end.ended).toBe(true);
    expect(end.displaySec).toBe(0);
  });

  it('lists the timed sound cues between two moments', () => {
    expect(soundCuesBetween(pack, -10, 0).map((s) => s.id)).toEqual(['countdown', 'start']);
    expect(soundCuesBetween(pack, 29.9, 38).map((s) => s.id)).toEqual(['autoEnd', 'teleopStart']);
    expect(soundCuesBetween(pack, 0, 1000).some((s) => s.id === 'abort')).toBe(false);
  });
});

describe('scorer stations and head referee review', () => {
  const sides = [
    { id: 'red', teams: ['99901', '99902'] },
    { id: 'blue', teams: ['99903', '99904'] },
  ];
  const stations = defaultStations(pack, ['red', 'blue']);

  it('says what stays from a lost station, and never that a value counts as zero once someone set it', () => {
    const n = (entered: number, untouched: number, refereeSet = 0, refereeChanged = 0) => lostPartWords({ entered, total: 6, untouched: Array.from({ length: untouched }, (_, i) => `v${i}`), refereeSet, refereeChanged });
    expect(n(0, 6)).toBe('It sent no values, so all 6 count as zero.');
    expect(lostPartWords({ entered: 0, total: 1, untouched: ['v0'], refereeSet: 0, refereeChanged: 0 })).toBe('It sent no values, so its 1 value counts as zero.');
    expect(n(6, 0)).toBe('What it sent, all 6 values, stays in the score.');
    expect(n(1, 5)).toBe('What it sent, 1 of 6 values, stays in the score. The rest count as zero.');
    expect(n(1, 0, 5)).toBe('What it sent, 1 of 6 values, stays in the score. The head referee set the rest.');
    expect(n(2, 0, 4, 1)).toBe('It sent 2 of 6 values, and the head referee changed 1 of them. The head referee set the rest.');
    expect(n(2, 1, 3)).toBe('What it sent, 2 of 6 values, stays in the score. Of the rest, 1 counts as zero.');
    expect(n(2, 0, 3)).toBe('What it sent, 2 of 6 values, stays in the score. The head referee or another station set the rest.');
    expect(n(0, 0, 6)).toBe('It sent no values. The head referee set them all.');
  });

  // Each entry here was sent final, unless a test says otherwise.
  const entry = (stationId: string, flat: Record<string, number | boolean | string>, rev = 1, final = true): StationEntry => ({ matchKey: 'qm1', stationId, side: stationId, rev, seq: rev, values: {}, flat, enteredAt: '', ...(final ? { final: true as const } : {}) });

  it('gives each station only its own side, and fouls only to the head referee', () => {
    expect(stations.map((s) => s.stationId)).toEqual(['red', 'blue', 'field']);
    const red = [...pathsForStation(pack, stations[0]!, sides).keys()];
    expect(red).toContain('s.red.autoGears');
    expect(red).toContain('r.red.red1.park');
    expect(red.some((p) => p.includes('blue'))).toBe(false);
    expect(red.some((p) => p.includes('Fouls'))).toBe(false);
    const field = [...pathsForStation(pack, stations[2]!, sides).keys()];
    expect(field).toEqual(['f.planterOwner.0', 'f.planterOwner.1', 'f.planterOwner.2', 'f.planterGears.0', 'f.planterGears.1', 'f.planterGears.2']);
    expect(entryProblems(pack, stations[0]!, sides, { 's.red.minorFouls': 1 })[0]).toMatch(/does not score/);
    expect(entryProblems(pack, stations[0]!, sides, { 's.red.autoGears': 99 })[0]).toMatch(/from 0 to 60/);
    expect(entryProblems(pack, { stationId: HEAD_REFEREE_STATION, side: 'field', fields: [] }, sides, { 's.red.minorFouls': 1 })).toEqual([]);
  });

  it('merges entries, finds differences, and lets the head referee settle them', () => {
    const entries = {
      red: entry('red', { 's.red.autoGears': 3, 'r.red.red1.park': true }),
      blue: entry('blue', { 's.blue.teleopGears': 5 }),
    };
    let merged = mergeEntries(pack, sides, stations, entries);
    expect(merged.missing).toEqual(['field']);
    expect(commitBlockers(merged)[0]).toMatch(/Waiting for field/);
    expect(commitBlockers(merged, (id) => (id === 'field' ? 'Field scorer' : id))[0]).toMatch(/^Waiting for Field scorer\./);
    // A lost station's values are not committed as zero by default: each must be set, or scored as zero on purpose.
    merged = mergeEntries(pack, sides, stations, entries, { field: 'Tablet battery died.' });
    expect(merged.lostUnset).toEqual([
      {
        stationId: 'field',
        paths: ['f.planterOwner.0', 'f.planterOwner.1', 'f.planterOwner.2', 'f.planterGears.0', 'f.planterGears.1', 'f.planterGears.2'],
        zeros: expect.objectContaining({ 'f.planterGears.0': 0 }),
      },
    ]);
    expect(commitBlockers(merged)).toEqual([expect.stringMatching(/^field was marked lost, so 6 values it scores are not set\. Set each on the head referee panel, or score them as zero there with a reason\.$/)]);
    const partly = mergeEntries(pack, sides, stations, { ...entries, [HEAD_REFEREE_STATION]: entry(HEAD_REFEREE_STATION, { 'f.planterGears.0': 2 }) }, { field: 'lost' });
    expect(partly.lostUnset[0]!.paths).toHaveLength(5);
    const zeroed = mergeEntries(pack, sides, stations, { ...entries, [HEAD_REFEREE_STATION]: entry(HEAD_REFEREE_STATION, merged.lostUnset[0]!.zeros) }, { field: 'lost' });
    expect(commitBlockers(zeroed)).toEqual([]);
    expect(zeroed.zeroed).toEqual([{ stationId: 'field', values: merged.lostUnset[0]!.zeros }]);
    // One the head referee set to something else is not among them, and none are once the station sends.
    const some = { ...entries, [HEAD_REFEREE_STATION]: entry(HEAD_REFEREE_STATION, { ...merged.lostUnset[0]!.zeros, 'f.planterGears.0': 2 }) };
    expect(Object.keys(mergeEntries(pack, sides, stations, some, { field: 'lost' }).zeroed[0]!.values)).toHaveLength(5);
    expect(mergeEntries(pack, sides, stations, { ...some, field: entry('field', {}) }, { field: 'lost' }).zeroed).toEqual([]);

    const twoRed = [...stations, { stationId: 'red-b', label: 'Red second', side: 'red', fields: [] }];
    const fieldSet = entry(HEAD_REFEREE_STATION, merged.lostUnset[0]!.zeros);
    const diff = mergeEntries(pack, sides, twoRed, { ...entries, 'red-b': entry('red-b', { 's.red.autoGears': 4 }), [HEAD_REFEREE_STATION]: fieldSet }, { field: 'lost' });
    expect(diff.differences).toHaveLength(1);
    expect(commitBlockers(diff)[0]).toMatch(/Stations differ on Red: Gears scored in AUTO/);
    const settled = mergeEntries(pack, sides, twoRed, { ...entries, 'red-b': entry('red-b', { 's.red.autoGears': 4 }), [HEAD_REFEREE_STATION]: entry(HEAD_REFEREE_STATION, { ...fieldSet.flat, 's.red.autoGears': 4, 's.blue.majorFouls': 1 }) }, { field: 'lost' });
    expect(commitBlockers(settled)).toEqual([]);
    expect(settled.flat['s.red.autoGears']).toBe(4);
    expect(settled.adjusted).toContain('s.blue.majorFouls');
  });

  it('waits for a station whose newest entry is not final, until it sends final or is marked lost', () => {
    const working = { red: entry('red', { 's.red.autoGears': 3 }, 2, false), blue: entry('blue', {}), field: entry('field', {}) };
    const merged = mergeEntries(pack, sides, stations, working);
    expect(merged.notFinal).toEqual(['red']);
    expect(commitBlockers(merged)).toEqual(['Waiting for red to send final. Ask the scorer to send final, or mark the station lost with a reason.']);
    expect(commitBlockers(mergeEntries(pack, sides, stations, { ...working, red: entry('red', { 's.red.autoGears': 3 }, 3) }))).toEqual([]);
    // Marked lost: its newest entry stays in the totals, and it no longer holds the commit.
    const lost = mergeEntries(pack, sides, stations, working, { red: 'Tablet battery died.' });
    expect(lost.notFinal).toEqual([]);
    expect(lost.flat['s.red.autoGears']).toBe(3);
    expect(commitBlockers(lost)).toEqual([]);
  });

  it('builds the committed score with ranking points, and says Leading or Tied before commit', () => {
    const flat = { 's.red.autoGears': 3, 'r.red.red1.autoLeave': true, 's.blue.teleopGears': 4, 's.blue.majorFouls': 1, 'f.planterOwner.0': 'blue', 'f.planterGears.0': 2 };
    const b = breakdownFromFlat(pack, sides, flat);
    expect(flattenBreakdown(b)['s.red.autoGears']).toBe(3);
    const c = buildCommit(pack, sides, b, { headToHead: true });
    // Red: 3 gears x 4 + leave 3 + blue's major foul 15 = 30. Blue: 4 x 2 + planter 2 x 3 = 14.
    expect(c.sides.map((s) => s.score)).toEqual([30, 14]);
    expect(c.result).toEqual({ winner: 'red', tie: false });
    expect(c.pack.rp.red).toEqual({ win: 3 });
    expect(c.pack.aggregates.red!.totalNoFouls).toBe(15);
    expect(liveComparisonWord([30, 14])).toBe('Leading');
    expect(liveComparisonWord([14, 14])).toBe('Tied');
  });
});

describe('rankings', () => {
  const result = (key: string, red: [string, string, number, Record<string, number>, Record<string, number>], blue: [string, string, number, Record<string, number>, Record<string, number>], opts: { dq?: string[]; surrogate?: string[] } = {}): MatchResult => {
    const side = (id: string, [a, b, score, rp, agg]: [string, string, number, Record<string, number>, Record<string, number>]) => ({
      id,
      teams: [a, b],
      score,
      disqualified: (opts.dq ?? []).filter((t) => t === a || t === b),
      surrogates: (opts.surrogate ?? []).filter((t) => t === a || t === b),
      rankingPoints: rp,
      aggregates: agg,
    });
    return {
      matchKey: key,
      eventId: key,
      official: true,
      source: 'openarena',
      sides: [side('red', red), side('blue', blue)],
      result: red[2] === blue[2] ? { winner: null, tie: true } : { winner: red[2] > blue[2] ? 'red' : 'blue', tie: false },
      breakdown: { sides: {}, field: {} },
      committedAt: '',
    };
  };
  const agg = (totalNoFouls: number, gears: number, autoPoints: number) => ({ total: 0, totalNoFouls, gears, autoPoints, mobility: 0 });

  it('ranks by average RP, then each pack tiebreaker in order, matching a hand-worked table', () => {
    // Team A and B tie on RP; A wins on average points without fouls.
    // Teams C and D tie on RP and points without fouls; D wins on average gears.
    // Teams E and F tie on everything but the random draw.
    const results = [
      result('qm1', ['A', 'C', 50, { win: 3 }, agg(40, 6, 10)], ['B', 'D', 40, {}, agg(40, 8, 10)]),
      result('qm2', ['B', 'D', 50, { win: 3 }, agg(30, 9, 10)], ['A', 'C', 40, {}, agg(40, 5, 12)]),
      result('qm3', ['E', 'F', 20, { tie: 1 }, agg(20, 2, 4)], ['G', 'H', 20, { tie: 1 }, agg(20, 2, 4)], { surrogate: ['H'] }),
      result('qm4', ['F', 'E', 10, { tie: 1 }, agg(20, 2, 4)], ['G', 'H', 10, { tie: 1 }, agg(10, 1, 1)], { dq: ['G'] }),
    ];
    const st = computeStandings(pack, results, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'], { seed: 'ev', asOfMatch: 'qm4', official: true });
    const row = (t: string) => st.rows.find((r) => r.team === t)!;
    // A: RP 3 over 2 = 1.5, avg no-fouls 40. B: 1.5, avg 35. C: 1.5, avg 40, gears 5.5. D: 1.5, avg 35, gears 8.5.
    expect(row('A').rankingScore).toBe(1.5);
    expect(row('A').tiebreakers.avgNoFouls).toBe(40);
    expect(row('D').tiebreakers.avgGears).toBe(8.5);
    const order = st.rows.map((r) => r.team);
    expect(order.slice(0, 4)).toEqual(['C', 'A', 'D', 'B']);
    // H's surrogate match does not count; G is disqualified in qm4 (0 for every key, and a loss).
    expect(row('H').matchesCounted).toBe(1);
    expect(row('G').matchesCounted).toBe(2);
    expect(row('G').rankingScore).toBe(0.5);
    expect(row('G').losses).toBe(1);
    // E and F are level on every key but the random draw, which the seed fixes.
    expect(row('E').rankingScore).toBe(row('F').rankingScore);
    expect(row('E').tiebreakers.random).not.toBe(row('F').tiebreakers.random);
    const again = computeStandings(pack, results, ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'], { seed: 'ev', asOfMatch: 'qm4', official: true });
    expect(again.rows.map((r) => r.team)).toEqual(order);
    expect(st.rows.map((r) => r.rank)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it('exports results with the record line and every breakdown value', () => {
    const sides = [
      { id: 'red', teams: ['1', '2'] },
      { id: 'blue', teams: ['3', '4'] },
    ];
    const b = breakdownFromFlat(pack, sides, { 's.red.autoGears': 2 });
    const c = buildCommit(pack, sides, b, { headToHead: true });
    const r: MatchResult = {
      matchKey: 'qm1',
      eventId: 'x',
      official: true,
      source: 'openarena',
      sides: c.sides.map((s) => ({ ...s, disqualified: [], surrogates: [], rankingPoints: c.pack.rp[s.id]!, aggregates: c.pack.aggregates[s.id]! })),
      result: c.result!,
      breakdown: b,
      committedAt: '2027-02-06T09:00:00.000-08:00',
    };
    const rows = parseCsv(resultsCsv(pack, [r], ['red', 'blue']));
    expect(rows[1]![0]).toBe('Results recorded by OpenArena for this event');
    const header = rows[2]!;
    const values = rows[3]!;
    expect(values[header.indexOf('redScore')]).toBe('8');
    expect(values[header.indexOf('s.red.autoGears')]).toBe('2');
  });
});
