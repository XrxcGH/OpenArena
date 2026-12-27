import { describe, expect, it } from 'vitest';
import { checkScheduleQuality, draftDiffers, generateScheduleFit, planScheduleFit, type ScheduleDay, type ScheduleDraft, type ScheduleFitFacts, type ScheduleFitInput, type ScheduleShape } from '../src/index.js';

const FRC: ScheduleShape = { sideIds: ['red', 'blue'], teamsPerSide: 3 };
const FTC: ScheduleShape = { sideIds: ['red', 'blue'], teamsPerSide: 2 };
const SAT = '2027-02-06';
const SUN = '2027-02-07';
const at = (date: string, time: string) => `${date}T${time}:00-08:00`;
const lunch = (date: string, from = '12:00', to = '13:00') => ({ kind: 'lunch' as const, label: 'Lunch', startsAt: at(date, from), endsAt: at(date, to) });
const day = (date: string, from: string, to: string, breaks = [lunch(date)]): ScheduleDay => ({ firstMatchAt: at(date, from), endBy: at(date, to), breaks });

function ask(n: number, extra: Partial<ScheduleFitInput> = {}): ScheduleFitInput {
  return {
    level: 'qualification',
    teams: Array.from({ length: n }, (_, i) => String(99901 + i)),
    days: [day(SAT, '09:00', '16:00')],
    fieldIds: ['1'],
    cycleTimeSec: 420,
    matchSec: 160,
    resetSec: 180,
    turnaroundMin: 5,
    timeZone: 'America/Los_Angeles',
    seed: 'fit',
    ...extra,
  };
}

function facts(input: ScheduleFitInput, shape: ScheduleShape): ScheduleFitFacts {
  const r = planScheduleFit(input, shape);
  if (!r.ok) throw new Error(r.problems.join(' '));
  return r.plan.facts;
}

function fitted(input: ScheduleFitInput, shape: ScheduleShape, iterations = 2000): ScheduleDraft {
  const r = generateScheduleFit(input, shape, { iterations, surrogateMatchIndex: 3 });
  if (!r.ok) throw new Error(r.problems.join(' '));
  return r.draft;
}

const problems = (extra: Partial<ScheduleFitInput>, n = 12): string[] => {
  const r = planScheduleFit(ask(n, extra), FTC);
  return r.ok ? [] : r.problems;
};

// ---------------------------------------------------------------------------
// The independent checker: it reads the draft and the request, never the generator's own numbers.
// ---------------------------------------------------------------------------

const ms = (iso: string) => Date.parse(iso);

/** Seconds from one start to the next that a team needs, from the request alone. */
function restNeeded(input: ScheduleFitInput): number {
  const asked = [input.cycleTimeSec];
  if (input.fieldIds.length > 1) asked.push(input.matchSec + 120);
  if (input.turnaroundMin !== undefined) asked.push(input.matchSec + input.turnaroundMin * 60);
  if (input.minGapMatches !== undefined) asked.push((input.minGapMatches + 1) * (input.cycleTimeSec / input.fieldIds.length));
  return Math.max(...asked);
}

const busy = (input: ScheduleFitInput) => Math.min(input.matchSec + input.resetSec, input.cycleTimeSec) * 1000;

/** True when a match may start then: inside a day, clear of its breaks, and off the field in time. */
function mayStart(input: ScheduleFitInput, t: number): boolean {
  const off = t + busy(input);
  return input.days.some(
    (d) =>
      t >= ms(d.firstMatchAt) - 1 &&
      (!d.lastStartBy || t <= ms(d.lastStartBy) + 1) &&
      (!d.endBy || off <= ms(d.endBy) + 1) &&
      d.breaks.every((b) => off <= ms(b.startsAt) + 1 || t >= ms(b.endsAt) - 1),
  );
}

/** The most matches the days can hold, by trying every second in turn. Fields start whenever they are free, or in turns. */
function mostMatches(input: ScheduleFitInput, shape: ScheduleShape, turns: boolean): number {
  const fields = input.fieldIds.length;
  const spacing = turns ? (input.cycleTimeSec / fields) * 1000 : 0;
  const atOnce = Math.floor(input.teams.length / (shape.sideIds.length * shape.teamsPerSide));
  const rest = restNeeded(input) * 1000;
  const starts: number[] = [];
  for (const d of input.days) {
    for (let t = ms(d.firstMatchAt); t <= Math.min(ms(d.lastStartBy ?? d.endBy!), ms(d.endBy ?? d.lastStartBy!)); t += 1000) {
      for (let field = 0; field < fields; field += 1) {
        if (starts.length > 0 && t - starts[starts.length - 1]! < spacing - 1) break;
        // Every field is still in its cycle.
        if (starts.slice(-fields).filter((s) => t - s < input.cycleTimeSec * 1000 - 1).length >= fields) break;
        // More than this many starts inside one turnaround would need a team twice.
        if (starts.slice(-atOnce).filter((s) => t - s < rest - 1).length >= atOnce) break;
        if (mayStart(input, t)) starts.push(t);
      }
    }
  }
  return starts.length;
}

function brokenRules(input: ScheduleFitInput, shape: ScheduleShape, draft: ScheduleDraft): string[] {
  const bad: string[] = [];
  const perMatch = shape.sideIds.length * shape.teamsPerSide;
  const M = draft.request.matchesPerTeam;
  const starts = draft.matches.map((m) => ms(m.scheduledStart));
  const byField = new Map<string, number>();
  const seen = new Map<string, number[]>(input.teams.map((t) => [t, []]));
  const scored = new Map<string, number>();
  const extra = new Map<string, number>();
  const red = new Map<string, number>();
  draft.matches.forEach((m, i) => {
    const all = m.sides.flatMap((s) => s.teams);
    if (m.sides.some((s) => s.teams.length !== shape.teamsPerSide) || new Set(all).size !== perMatch) bad.push(`${m.matchKey} has the wrong teams`);
    if (!mayStart(input, starts[i]!)) bad.push(`${m.matchKey} at ${m.scheduledStart} runs into a break or past the stop`);
    if (i > 0 && starts[i]! < starts[i - 1]!) bad.push(`${m.matchKey} is out of order`);
    const before = byField.get(m.fieldId);
    if (before !== undefined && starts[i]! - before < input.cycleTimeSec * 1000 - 1) bad.push(`${m.matchKey} starts too soon on field ${m.fieldId}`);
    byField.set(m.fieldId, starts[i]!);
    for (const t of all) seen.get(t)!.push(i);
    for (const t of m.sides[0]!.teams) red.set(t, (red.get(t) ?? 0) + 1);
    for (const s of m.sides) for (const t of s.teams) (s.surrogates?.includes(t) ? extra : scored).set(t, ((s.surrogates?.includes(t) ? extra : scored).get(t) ?? 0) + 1);
  });
  for (const t of input.teams) {
    const own = seen.get(t)!;
    if (scored.get(t) !== M) bad.push(`team ${t} scores ${scored.get(t)} of ${M}`);
    if ((extra.get(t) ?? 0) > 1) bad.push(`team ${t} is a surrogate twice`);
    for (let k = 1; k < own.length; k += 1) if (starts[own[k]!]! - starts[own[k - 1]!]! < restNeeded(input) * 1000 - 2) bad.push(`team ${t} has too little rest before ${draft.matches[own[k]!]!.matchKey}`);
    const r = red.get(t) ?? 0;
    const difference = Math.abs(r - (own.length - r));
    if (difference > (own.length % 2 === 0 ? 2 : 1)) bad.push(`team ${t} plays ${r} of ${own.length} on red`);
  }
  if ([...extra.values()].length >= perMatch) bad.push('too many surrogates');
  if (draft.matches.length !== Math.ceil((input.teams.length * M) / perMatch)) bad.push('the match count is wrong');
  return bad;
}

const TWO_DAYS = [day(SAT, '10:00', '17:30'), { firstMatchAt: at(SUN, '09:00'), lastStartBy: at(SUN, '11:45'), breaks: [{ kind: 'break' as const, label: 'Break', startsAt: at(SUN, '10:00'), endsAt: at(SUN, '10:10') }] }];
const WAYS: Array<[string, Partial<ScheduleFitInput>]> = [
  ['one day, one field', {}],
  ['two days, two fields', { days: TWO_DAYS, fieldIds: ['1', '2'] }],
  ['three fields, turnaround in matches', { fieldIds: ['1', '2', '3'], turnaroundMin: undefined, minGapMatches: 3, cycleTimeSec: 400 }],
  ['a long turnaround and a limit', { turnaroundMin: 22, maxMatchesPerTeam: 6, days: TWO_DAYS }],
  ['no turnaround', { turnaroundMin: 0, cycleTimeSec: 200, days: [day(SAT, '09:00', '10:30', [])] }],
];
const SIZES = [4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 17, 18, 24, 31, 40, 64, 75];

describe('fitting as many matches as the days hold', () => {
  for (const [game, shape] of [['FRC', FRC], ['FTC', FTC]] as const) {
    it.each(WAYS)(`${game}, %s: every size and seed keeps every rule, and one more match per team never fits`, (_, extra) => {
      for (const n of SIZES.filter((x) => x >= shape.teamsPerSide * 2)) {
        for (const seed of ['one', 'two', 'three']) {
          const input = ask(n, { ...extra, seed });
          const draft = fitted(input, shape, seed === 'three' ? 20_000 : 500);
          expect({ n, seed, bad: brokenRules(input, shape, draft) }).toEqual({ n, seed, bad: [] });
          const passed = Object.fromEntries(draft.quality.map((q) => [q.rule, q.passed]));
          expect({ n, seed, ...passed }).toMatchObject({ equalMatches: true, minTurnaround: true, sideBalance: true, surrogates: true });
        }
        const input = ask(n, extra);
        const f = facts(input, shape);
        const perTeam = (starts: number) => Math.min(input.maxMatchesPerTeam ?? 20, Math.floor((starts * shape.teamsPerSide * 2) / n));
        const most = mostMatches(input, shape, false);
        const inTurns = mostMatches(input, shape, true);
        const together = perTeam(most) > perTeam(inTurns);
        expect({ n, starts: f.startTimes, perTeam: f.matchesPerTeam, together: f.fieldsTogether }).toEqual({ n, starts: together ? most : inTurns, perTeam: perTeam(most), together });
        expect(f.spareStarts).toBe(f.startTimes - f.matches);
      }
    }, 120_000);
  }

  it('starts fields together only when that gives every team one more match', () => {
    const input = ask(28, { fieldIds: ['1', '2'], days: [day(SAT, '09:00', '15:00')] });
    const f = facts(input, FRC);
    expect(f).toMatchObject({ matchesPerTeam: 18, matches: 84, startTimes: 84, fieldsTogether: true });
    expect(f.says).toContain('Fields start their matches at the same time. Taking turns would give 17 matches per team.');
    const draft = fitted(input, FRC, 20_000);
    expect(brokenRules(input, FRC, draft)).toEqual([]);
    expect(draft.matches.slice(0, 2).map((m) => [m.fieldId, m.scheduledStart])).toEqual([['1', '2027-02-06T09:00:00.000-08:00'], ['2', '2027-02-06T09:00:00.000-08:00']]);

    // One crew for both fields: the person asks for turns, and the facts say what that costs.
    const turns = facts({ ...input, takeTurns: true }, FRC);
    expect(turns).toMatchObject({ matchesPerTeam: 17, startTimes: 83, fieldsTogether: false, oneMore: { matchesPerTeam: 18, startsShort: 1, fieldsTogether: true } });
    expect(turns.says.join(' ')).toContain('or fields that start their matches at the same time.');
    expect(problems({ takeTurns: 'yes' as never })).toEqual(['Taking turns must be true or false.']);

    // No gain: the fields take turns, so one crew can follow both.
    expect(facts(ask(40, { fieldIds: ['1', '2'], maxMatchesPerTeam: 5 }), FRC).fieldsTogether).toBe(false);
  });

  it('keeps every rule at events of 16 to 72 teams on two fields, together or in turns', () => {
    let together = 0;
    for (const shape of [FRC, FTC]) {
      for (let n = 16; n <= 72; n += 4) {
        for (const stop of ['15:00', '16:00', '17:00']) {
          const input = ask(n, { fieldIds: ['1', '2'], cycleTimeSec: 600, days: [day(SAT, '09:00', stop)] });
          const draft = fitted(input, shape, 300);
          expect({ n, stop, bad: brokenRules(input, shape, draft) }).toEqual({ n, stop, bad: [] });
          expect(draft.request.matchesPerTeam).toBe(Math.min(20, Math.floor((mostMatches(input, shape, false) * shape.teamsPerSide * 2) / n)));
          if (draft.fit!.fieldsTogether) together += 1;
        }
      }
    }
    expect(together).toBeGreaterThan(5);
  }, 60_000);

  it('tells a person what helps most when teams repeat too often', () => {
    const draft = fitted(ask(12, { days: TWO_DAYS }), FRC, 500);
    const repeats = draft.quality.filter((q) => !q.passed && /Repeats$/.test(q.rule));
    expect(repeats.length).toBeGreaterThan(0);
    for (const q of repeats) expect(q.says).toMatch(/should be enough\. A shorter team rest helps most\. A different limit on matches per team or a new seed may help too\.$/);
  });

  it('fits table play, where each table is a side of one team', () => {
    const tables: ScheduleShape = { sideIds: ['A', 'B', 'C', 'D'], teamsPerSide: 1 };
    for (const n of [4, 7, 12, 30]) {
      const draft = fitted(ask(n), tables, 60_000);
      expect({ n, failed: draft.quality.filter((q) => !q.passed && q.rule !== 'opponentRepeats').map((q) => q.says) }).toEqual({ n, failed: [] });
    }
  });

  it('says exactly how much more time or how short a cycle one more match takes', () => {
    for (const shape of [FRC, FTC]) {
      for (const n of [8, 12, 17, 24, 40, 64]) {
        for (const extra of [{}, { fieldIds: ['1', '2'], minGapMatches: 4 }, { fieldIds: ['1', '2'], takeTurns: true }, { days: TWO_DAYS }] as Array<Partial<ScheduleFitInput>>) {
          const input = ask(n, extra);
          const f = facts(input, shape);
          if (!f.oneMore) continue;
          const later = (min: number): ScheduleDay[] => {
            const push = (iso: string) => new Date(ms(iso) + min * 60_000).toISOString();
            return input.days.map((d, i) => (i < input.days.length - 1 ? d : { ...d, ...(d.endBy ? { endBy: push(d.endBy) } : {}), ...(d.lastStartBy ? { lastStartBy: push(d.lastStartBy) } : {}) }));
          };
          const want = f.matchesPerTeam + 1;
          expect(f.oneMore.matchesPerTeam).toBe(want);
          expect(facts({ ...input, days: later(f.oneMore.extraMinutes) }, shape).matchesPerTeam).toBe(want);
          expect(facts({ ...input, days: later(f.oneMore.extraMinutes - 1) }, shape).matchesPerTeam).toBe(f.matchesPerTeam);
          const cycle = f.oneMore.cycleTimeSec;
          if (cycle === null) continue;
          expect(cycle).toBeLessThan(input.cycleTimeSec);
          expect(facts({ ...input, cycleTimeSec: cycle }, shape).matchesPerTeam).toBeGreaterThanOrEqual(want);
          expect(facts({ ...input, cycleTimeSec: cycle + 1 }, shape).matchesPerTeam).toBe(f.matchesPerTeam);
        }
      }
    }
  });

  it('names what stops it: the time, the turnaround, the limit asked for, or 20 matches', () => {
    expect(facts(ask(40), FRC).stoppedBy).toBe('time');
    expect(facts(ask(6, { turnaroundMin: 30 }), FRC)).toMatchObject({ stoppedBy: 'turnaround' });
    expect(facts(ask(12, { maxMatchesPerTeam: 4 }), FTC)).toMatchObject({ stoppedBy: 'limit', matchesPerTeam: 4, oneMore: null });
    expect(facts(ask(8, { cycleTimeSec: 300, turnaroundMin: 0 }), FTC)).toMatchObject({ stoppedBy: 'most', matchesPerTeam: 20, oneMore: null });
  });

  it('says the facts in plain sentences', () => {
    const f = facts(ask(38), FTC);
    expect(f).toMatchObject({ matchesPerTeam: 5, matches: 48, surrogates: 2, startTimes: 50, spareStarts: 2, fieldBusySec: 340, restSec: 460 });
    expect(f.days).toEqual([{ matches: 48, firstStart: '2027-02-06T09:00:00.000-08:00', lastStart: '2027-02-06T15:34:00.000-08:00', lastEnd: '2027-02-06T15:39:40.000-08:00' }]);
    expect(f.says).toEqual([
      '5 matches per team, 48 matches in all.',
      '2 teams play one extra match as a surrogate, because the teams do not divide evenly.',
      '48 matches, the last at 3:34 PM, off the field by 3:39 PM.',
      'A match holds its field for 5 minutes 40 seconds (the match and the reset), and is off it before a break or the end of the day.',
'Time stops it there. 6 matches per team needs 7 more start times: 43 minutes more on the last day, or 6.21 minutes between starts on one field.',
      '2 start times are left over.',
    ]);
    // A cycle shorter than the match and the reset is still offered, with what it leaves for the reset.
    expect(facts(ask(40, { cycleTimeSec: 340 }), FTC).says.join(' ')).toMatch(/or 5\.\d+ minutes between starts on one field, which leaves 2 minutes \d+ seconds to reset the field instead of 3 minutes\./);
  });

  it('counts a break and a night as rest', () => {
    // Six teams all play every match, so 40 minutes of rest comes from the clock, not from matches in between.
    const input = ask(6, { turnaroundMin: 40, days: TWO_DAYS });
    const draft = fitted(input, FRC);
    expect(brokenRules(input, FRC, draft)).toEqual([]);
    expect(draft.quality.find((q) => q.rule === 'minTurnaround')).toMatchObject({ passed: true, worst: 40 });
  });

  it('uses spare time so a small field of teams mixes when the turnaround is tight', () => {
    const input = ask(8, { maxMatchesPerTeam: 10 });
    const draft = fitted(input, FTC, 60_000);
    expect(draft.fit!.mixingPauses).toBeGreaterThan(0);
    const met = new Set(draft.matches.flatMap((m) => m.sides.flatMap((s) => s.teams)).filter((_, i, all) => all.slice(i - (i % 4), i - (i % 4) + 4).includes('99901')));
    expect(met.size).toBe(8);
    expect(draft.quality.filter((q) => !q.passed)).toEqual([]);
  });

  it('says less rest than the event asks for also when it was typed as matches in between', () => {
    const { turnaroundMin: _, ...input } = ask(8, { minGapMatches: 0, maxMatchesPerTeam: 6 });
    const draft = fitted(input, FTC);
    const worst = draft.quality.find((q) => q.rule === 'minTurnaround')!.worst!;
    expect(draftDiffers(draft, { matchesPerTeam: 6, restMin: worst + 1 })).toEqual([expect.stringContaining(`The Event page says ${worst + 1}.`)]);
    expect(draftDiffers(draft, { matchesPerTeam: 6, restMin: worst })).toEqual([]);
  });

  it('gives a small field with many matches even sides too', () => {
    for (const seed of ['s1', 's2', 's3']) {
      const input = ask(12, { seed, turnaroundMin: 8, maxMatchesPerTeam: 20, days: [day(SAT, '09:00', '17:00', []), day(SUN, '09:00', '17:00', [])] });
      const draft = fitted(input, FRC, 20_000);
      expect(draft.quality.find((q) => q.rule === 'sideBalance')!.worst, seed).toBeLessThanOrEqual(1);
      expect(brokenRules(input, FRC, draft)).toEqual([]);
    }
  });

  it('passes every quality check at usual event sizes', () => {
    for (const [n, shape, extra] of [[24, FTC, {}], [40, FRC, { days: TWO_DAYS }], [30, FRC, {}]] as const) {
      const draft = fitted(ask(n, extra as Partial<ScheduleFitInput>), shape, 600_000);
      expect({ n, failed: draft.quality.filter((q) => !q.passed).map((q) => q.says) }).toEqual({ n, failed: [] });
    }
  }, 60_000);

  it('gives the same draft for the same seed, and the check notices a team moved too close', () => {
    const input = ask(12);
    const a = fitted(input, FTC);
    expect(JSON.stringify(fitted(input, FTC))).toBe(JSON.stringify(a));
    expect(JSON.stringify(fitted({ ...input, seed: 'other' }, FTC).matches)).not.toBe(JSON.stringify(a.matches));
    const moved = a.matches.map((m, i) => (i === 0 ? m : { ...m, scheduledStart: a.matches[0]!.scheduledStart }));
    const rest = checkScheduleQuality(moved, a.request, FTC).find((q) => q.rule === 'minTurnaround')!;
    expect(rest).toMatchObject({ passed: false, says: expect.stringMatching(/^Only .* minutes of rest for team \d+ between qm\d+ and qm\d+; the minimum is 5\.$/) });
  });
});

describe('days, clocks, and nonsense', () => {
  it('reads local times in the event zone, across the night the clocks change', () => {
    const local = (date: string): ScheduleDay => ({ firstMatchAt: `${date}T09:00`, lastStartBy: `${date}T10:00`, breaks: [] });
    const f = facts(ask(4, { days: [local('2027-03-13'), local('2027-03-14')] }), FTC);
    expect(f.days.map((d) => d.firstStart)).toEqual(['2027-03-13T09:00:00.000-08:00', '2027-03-14T09:00:00.000-07:00']);
    // A match across the change itself keeps real time: 1:55 AM plus 10 minutes is 3:05 AM.
    const night = fitted(ask(4, { cycleTimeSec: 600, turnaroundMin: 0, days: [{ firstMatchAt: '2027-03-14T01:55', lastStartBy: '2027-03-14T03:10', breaks: [] }] }), FTC);
    expect(night.matches.map((m) => m.scheduledStart)).toEqual(['2027-03-14T01:55:00.000-08:00', '2027-03-14T03:05:00.000-07:00']);
    expect(problems({ days: [{ firstMatchAt: '2027-03-14T02:30', endBy: '2027-03-14T09:00', breaks: [] }] })).toEqual(['Day 1: the first match time does not exist that day, because the clocks change. Pick another time.']);
  });

  it('writes an instant given in another offset in the event zone', () => {
    const f = facts(ask(12, { days: [{ firstMatchAt: '2027-02-06T17:00:00.000Z', endBy: '2027-02-07T00:00:00.000Z', breaks: [] }] }), FTC);
    expect(f.days[0]!.firstStart).toBe('2027-02-06T09:00:00.000-08:00');
  });

  it('advises a time between starts that works as typed in the box', () => {
    for (const n of [6, 7, 20]) {
      for (const fieldIds of [['1'], ['1', '2']]) {
        const input = ask(n, { days: [day(SAT, '09:00', '10:30', [])], fieldIds, cycleTimeSec: 460, matchSec: 160, resetSec: 300 });
        const f = facts(input, FRC);
        const typed = Number(/([\d.]+) minutes between starts/.exec(f.says.join(' '))?.[1]);
        expect(typed, `${n} teams`).toBeGreaterThan(0);
        expect(facts({ ...input, cycleTimeSec: Math.round(typed * 60_000) / 1000 }, FRC).matchesPerTeam, `${n} teams, ${typed}`).toBeGreaterThanOrEqual(f.oneMore!.matchesPerTeam);
      }
    }
  });

  it('starts after a break that covers the first match, and merges breaks that overlap', () => {
    const f = facts(ask(12, { days: [day(SAT, '09:00', '16:00', [lunch(SAT, '12:30', '13:30'), lunch(SAT, '08:30', '09:20'), lunch(SAT, '12:00', '13:00')])] }), FTC);
    expect(f.days[0]!.firstStart).toBe('2027-02-06T09:20:00.000-08:00');
  });

  it('answers nonsense with plain sentences', () => {
    const one = (d: Partial<ScheduleDay>) => problems({ days: [{ ...day(SAT, '09:00', '16:00'), ...d }] });
    expect(problems({ days: undefined as never })).toEqual(['Add at least one day with a first match time and a stop time.']);
    expect(problems({ days: [null as never] })).toEqual(['Day 1 needs a first match time and a stop time.']);
    expect(one({ endBy: undefined })).toEqual(['Day 1 needs a stop time: when the last match must start, or when it must end.']);
    expect(one({ firstMatchAt: '2027-02-30T09:00' })).toEqual(['Day 1: the first match time is not a date and time.']);
    expect(one({ firstMatchAt: '' })).toEqual(['Day 1: the first match time is empty. Type it.']);
    expect(one({ breaks: [{ ...lunch(SAT), endsAt: '' }] })).toEqual(['Day 1: the end of the break "Lunch" is empty. Type it.']);
    expect(one({ endBy: at(SAT, '08:00') })).toEqual(['Day 1 stops before its first match. Check the times.']);
    expect(one({ endBy: at('2027-02-16', '16:00') })).toEqual(['Day 1 is longer than 24 hours. Check the dates.']);
    expect(one({ breaks: [lunch(SAT, '13:00', '12:00')] })).toEqual(['Day 1: the break "Lunch" needs a start before its end.']);
    expect(one({ breaks: [lunch(SUN)] })).toEqual(['Day 1: the break "Lunch" is outside the day\'s matches. Check its times, or leave it out.']);
    expect(problems({ days: [day(SUN, '09:00', '16:00'), day(SAT, '09:00', '16:00')] })).toEqual(['Day 2 starts before day 1 stops. Put the days in order.']);
    expect(problems({ cycleTimeSec: 60 })[0]).toMatch(/^Minutes between starts on one field must be at least 2\.67, as long as a match runs\.$/);
    expect(problems({ cycleTimeSec: '7' as never })).toEqual(['Minutes between starts on one field must be a number more than 0.']);
    expect(problems({ turnaroundMin: -1 })).toEqual(['Shortest team rest in minutes must be a number from 0 to 600.']);
    expect(problems({ minGapMatches: 1.5 })).toEqual(['The turnaround in matches must be a whole number from 0 to 100.']);
    expect(problems({ maxMatchesPerTeam: 21 })).toEqual(['The most matches per team must be a whole number from 1 to 20.']);
    expect(problems({ fieldIds: ['1', '1'] })).toEqual(['A field is listed twice.']);
    expect(problems({}, 3)).toEqual(['A schedule needs at least 4 teams; there are 3.']);
    expect(problems({ days: [day(SAT, '09:00', '09:20', [])] }, 40)[0]).toMatch(/^One match for each of 40 teams takes 10 matches, and only 3 fit in the time given\. Time stops it there\. 1 match per team needs 7 more start times: /);
  });
});
