import { describe, expect, it } from 'vitest';
import { addBlock, answersNow, blockSec, dayFixes, daySeason, firstDayPlan, followSettings, initialState, funCount, funSec, lunchOf, missingMinutes, movePlayoffs, moveSelection, movedWords, placeAwards, placeFunAgain, placesFor, planScheduleFit, planSettings, playoffTimes, playoffsLongerSec, readDayPlan, removeBlock, selectionSec, setDayCount, setFunCount, setPlayoffs, solveDay, solveDaySteps, type DayAward, type DayBlock, type DayPlan, type DaySeason, type FunWho } from '../src/index.js';
import { loadPack } from './data.js';

const TZ = 'America/Los_Angeles';
const frcPack = loadPack('frc-2026-rebuilt');
const ftcPack = loadPack('ftc-2026-27-biobuzz');
const FRC = daySeason(frcPack, { sideIds: ['red', 'blue'], teamsPerSide: 3 }, { fields: [{ fieldId: '1' }], timeZone: TZ });
const FTC = daySeason(ftcPack, { sideIds: ['red', 'blue'], teamsPerSide: 2 }, { fields: [{ fieldId: '1' }], timeZone: TZ });
const FTC2 = { ...FTC, fieldIds: ['1', '2'] };

const say = (ms: number | null | undefined): string => (ms == null ? '-' : new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ }).format(new Date(Math.round(ms / 60_000) * 60_000)).replace(/\s[AP]M$/, ''));
const award = (min: number): DayAward => ({ id: 'a1', title: 'Awards', to: 'team', min, before: null });

interface Shape {
  teams: number;
  days: Array<[string, string]>;
  lunches?: Array<number | null>;
  awards?: number;
  s?: DaySeason;
  cycle?: number;
  formatId?: string;
}
/** An event of the plan's examples: lunch at noon, or after selection on the last of several days. Nothing is kept free. */
function event({ teams, days, lunches = days.map(() => 60), awards = 15, s = FRC, cycle = 420, formatId = 'double-8' }: Shape): DayPlan {
  const last = days.length - 1;
  const base = firstDayPlan(s, { startDate: '2026-11-14', endDate: `2026-11-${14 + last}`, teams });
  return setPlayoffs(
    {
      ...base,
      cycleSec: cycle,
      keepFreeMin: 0,
      days: base.days.map((d, i) => ({ ...d, first: days[i]![0], stop: days[i]![1] })),
      blocks: base.blocks.flatMap((b, i) => (lunches[i] == null ? [] : [{ ...b, min: lunches[i]! }])),
      awards: [award(awards)],
    },
    s,
    formatId,
    last,
    last,
  );
}
const fun = (plan: DayPlan, who: FunWho, count: number, place: DayBlock['place'], id = `f${plan.blocks.length}`): DayPlan => ({ ...plan, blocks: [...plan.blocks, { id, kind: 'fun', title: 'Fun', min: 0, place, fun: { who, count } }] });
const FERN: Shape = { teams: 48, days: [['09:30', '17:30'], ['09:00', '17:00']] };
const answer = (plan: DayPlan, s = FRC) => {
  const r = solveDay(plan, s);
  return [r.each, say(r.days[r.days.length - 1]!.ends)];
};
const DAY1_END = { at: 'dayEnd', day: 0 } as const;

describe('the event settings in the day plan', () => {
  const season = (over: (s: ReturnType<typeof initialState>) => void) => {
    const state = initialState();
    over(state);
    return daySeason(frcPack, FRC.shape, { fields: [{ fieldId: '1' }], timeZone: TZ }, state);
  };
  const plan = event({ teams: 48, days: [['09:00', '17:00']] });

  it('follows the dates of the event until the schedule is published, and says when a day is outside them', () => {
    const two = event({ teams: 48, days: [['09:00', '17:00'], ['09:00', '17:00']] });
    const on = (startDate: string, endDate: string, published = false) =>
      season((x) => {
        x.event.settings = { startDate, endDate } as never;
        if (published) x.schedule.publishedLevels = ['qualification'];
      });
    const dates = (s: DaySeason) => followSettings(two, s).days.map((d) => d.date);
    expect(dates(on('2026-12-05', '2026-12-06'))).toEqual(['2026-12-05', '2026-12-06']);
    // A day added to the event moves nothing.
    expect(dates(on('2026-11-13', '2026-11-15'))).toEqual(['2026-11-14', '2026-11-15']);
    expect(dates(on('2026-12-05', '2026-12-06', true))).toEqual(['2026-11-14', '2026-11-15']);
    const short = on('2026-11-14', '2026-11-14');
    expect(solveDay(followSettings(two, short), short).problems.map((p) => p.says)).toContain('Day 2 is 2026-11-15, outside the event dates. Change them on the Event page, or choose fewer days in Questions');
  });

  it('changes nothing in a plan that agrees', () => {
    expect(followSettings(plan, season(() => {}))).toEqual(plan);
    expect(followSettings(plan, FRC)).toBe(plan);
  });

  it('gives the plan the count and the pick clock of the event, and official breaks for the new bracket', () => {
    const s = season((x) => {
      x.event.settings = { allianceCount: 5 } as never;
      x.event.rules = { 'selection.pickSec1': 60 };
    });
    const got = followSettings(plan, s);
    expect(s.formats.find((f) => f.id === got.playoffs!.formatId)!.alliances).toBe(5);
    expect(got.selection!.pickSec).toEqual([60, 90]);
    expect(got.playoffs!.day).toBe(plan.playoffs!.day);
    expect(solveDay(got, s).each).toBeGreaterThan(0);
    // The number of teams decides again once the count is official.
    expect(followSettings(got, season(() => {}))).toMatchObject({ playoffs: { formatId: 'double-8' }, selection: { pickSec: [45, 90] } });
  });

  it('takes a setting that changed after the first answers, and keeps the other answers', () => {
    const at = (each: number | null, rest: number | null, endDate: string) =>
      season((s) => {
        s.event.settings = { startDate: '2026-11-14', endDate } as never;
        s.event.rules = { ...(each === null ? {} : { 'schedule.matchesPerTeam': each }), ...(rest === null ? {} : { 'schedule.restMin': rest }) };
      });
    const was = at(null, 12, '2026-11-14');
    const typed = { ...firstDayPlan(was, { startDate: '2026-11-14', endDate: '2026-11-14', teams: 24 }), restMin: 15, mostEach: 9, cycleSec: 500 };
    const now = (s: DaySeason) => answersNow(typed, planSettings(was), planSettings(s));
    expect(now(at(null, 12, '2026-11-14'))).toBe(typed);
    expect(now(at(7, 12, '2026-11-14'))).toEqual({ ...typed, mostEach: 7 });
    expect(now(at(null, 20, '2026-11-14'))).toEqual({ ...typed, restMin: 20 });
    const two = now(at(null, 12, '2026-11-15'));
    expect([two.days.map((d) => d.date), two.playoffs!.day, two.mostEach, two.cycleSec]).toEqual([['2026-11-14', '2026-11-15'], 1, 9, 500]);
    // A playoff break, for the bracket of the plan.
    const { formatId, breaks } = typed.playoffs!;
    const id = Object.keys(planSettings(was).breaks[formatId]!)[0]!;
    const longer = { ...was, formats: was.formats.map((f) => (f.id === formatId ? { ...f, matches: f.matches.map((m) => (m.id === id ? { ...m, breakBeforeMin: 33 } : m)) } : f)) };
    expect(now(longer).playoffs!.breaks).toEqual({ ...breaks, [id]: 33 });
  });

  it('goes by the selection that runs, and keeps an event without playoffs that way', () => {
    const s = season((x) => {
      x.playoffs.selection.run = { count: 4 } as never;
    });
    expect(s.formats.find((f) => f.id === followSettings(plan, s).playoffs!.formatId)!.alliances).toBe(4);
    const none = setPlayoffs(plan, FRC, null, 0, 0);
    expect(followSettings(none, s)).toBe(none);
  });
});

describe('lengths of the day plan', () => {
  const clock = (sec: number) => `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
  it('fun matches and selection take the times of the plan', () => {
    expect([1, 2, 3, 4].map((n) => clock(funSec('robots', n, false)))).toEqual(['13:13', '21:26', '29:39', '37:52']);
    expect([1, 2, 3, 4].map((n) => clock(funSec('robots', n, true)))).toEqual(['13:08', '21:16', '29:24', '37:32']);
    expect([1, 2, 3, 4].map((n) => clock(funSec('people', n, false)))).toEqual(['31:00', '42:00', '53:00', '64:00']);
    expect([2, 3, 4, 5, 6, 7, 8].map((n) => clock(selectionSec(n, [45, 90])))).toEqual(['7:30', '10:15', '13:00', '15:45', '18:30', '21:15', '24:00']);
  });

  it('playoffs take the times of both manuals: short, planned, and long', () => {
    const minutes = (s: DaySeason, formatId: string) => {
      const plan = event({ teams: 48, days: [['09:00', '17:00']], s, formatId });
      const t = playoffTimes(plan, s, 0);
      return [t[t.length - 2]!.over, t[t.length - 1]!.over, t[t.length - 1]!.over + playoffsLongerSec(plan, s) * 1000].map((ms) => Math.round(ms / 60_000));
    };
    expect(minutes(FRC, 'double-8')).toEqual([170, 190, 265]);
    expect(minutes(FRC, 'double-4')).toEqual([107, 127, 202]);
    expect(minutes(FRC, 'final-2')).toEqual([26, 47, 122]);
    expect(minutes(FTC, 'double-8')).toEqual([105, 124, 134]);
    expect(minutes(FTC, 'double-4')).toEqual([70, 88, 98]);
    expect(minutes(FTC, 'double-6')).toEqual([81, 100, 110]);
    // The printed start times of the FTC manual's table for eight alliances.
    const plan = event({ teams: 48, days: [['09:00', '17:00']], s: FTC });
    expect(playoffTimes(plan, FTC, 0).slice(12).map((m) => Math.round(m.start / 60_000))).toEqual([84, 102, 120]);
  });
});

describe('the most qualification matches that fit', () => {
  it('Fern Hollow: 48 teams, two days, every row of the plan', () => {
    const plain = event(FERN);
    const three = fun(plain, 'robots', 3, DAY1_END);
    const two = fun(three, 'people', 2, DAY1_END);
    const lunches = plain.blocks.map((b) => b.id);
    const each = fun(fun(three, 'people', 1, { at: 'lunch', block: lunches[0]! }), 'people', 1, { at: 'lunch', block: lunches[1]! });
    expect(answer(plain)).toEqual([10, '4:44']);
    expect(answer(three)).toEqual([10, '4:58']);
    expect(answer(two)).toEqual([9, '4:51']);
    expect(answer(each)).toEqual([10, '4:59']);
    const r = solveDay(each, FRC);
    const at = (id: string) => r.blocks.filter((b) => b.kind === id).map((b) => [b.day, say(b.start), say(b.end)]);
    expect(r.days.map((d) => d.matches)).toEqual([54, 26]);
    expect(at('lunch')).toEqual([[0, '12:00', '1:01'], [1, '12:33', '1:34']]);
    expect(at('selection')).toEqual([[1, '12:09', '12:33']]);
    expect(at('playoffs')).toEqual([[1, '1:34', '4:44']]);
    expect(at('awards')).toEqual([[1, '4:44', '4:59']]);
    expect([r.finish!.short, r.finish!.planned, r.finish!.long].map(say)).toEqual(['4:38', '4:59', '6:14']);
    // Other places for the same two human player matches.
    expect(answer(fun(three, 'people', 2, { at: 'lunch', block: lunches[1]! }))).toEqual([9, '4:42']);
    expect(answer(fun(three, 'people', 2, { at: 'lunch', block: lunches[0]! }))).toEqual([9, '4:44']);
    expect(answer(fun(three, 'people', 2, { at: 'playoff', before: 'M14' }))).toEqual([9, '4:50']);
    expect(answer(fun(three, 'people', 2, { at: 'qualEnd' }))).toEqual([9, '4:51']);
    expect(answer(fun(three, 'people', 2, { at: 'match', number: 40 }))).toEqual([9, '4:51']);
    expect(answer(fun(three, 'people', 2, { at: 'end' }))).toEqual([9, '4:51']);
    // What is missing, by day.
    expect([0, 1].map((day) => missingMinutes(two, FRC, 10, day))).toEqual([32, 33]);
  });

  it('one day with 24 teams, and an FTC event on two fields', () => {
    const a = event({ teams: 24, days: [['09:15', '17:30']], lunches: [45], awards: 10, cycle: 480, formatId: 'double-4' });
    expect(answer(a)).toEqual([8, '5:12']);
    expect(answer(fun(a, 'robots', 1, { at: 'qualEnd' }))).toEqual([8, '5:25']);
    expect(answer(fun(a, 'robots', 2, { at: 'qualEnd' }))).toEqual([7, '5:01']);
    const c = event({ teams: 60, days: [['10:00', '17:00'], ['09:00', '17:00']], lunches: [45, null], awards: 20, cycle: 720, s: FTC2 });
    const noon: DayPlan = { ...c, blocks: [...c.blocks, { id: 'noon2', kind: 'lunch', title: 'Lunch', min: 45, place: { at: 'time', day: 1, time: '12:00' } }] };
    expect(answer(noon, FTC2)).toEqual([7, '4:56']);
  });

  it('small events with a tight rest keep every match: the schedule maker is never given the playoffs\' time', () => {
    const small = { ...event({ teams: 16, days: [['09:15', '17:30']], lunches: [45], awards: 10, cycle: 480, formatId: 'final-2' }) };
    expect(solveDay(small, FRC).each).toBe(16);
  });

  it('selection stays on its day, and the playoffs may be the day after', () => {
    const d = { ...setPlayoffs(event(FERN), FRC, 'double-8', 1, 0) };
    const plan = { ...d, blocks: d.blocks.filter((b) => b.place.at === 'time') };
    const r = solveDay(plan, FRC);
    expect([r.each, r.matches, say(r.finish!.planned)]).toEqual([6, 48, '12:25']);
    expect(r.blocks.find((b) => b.kind === 'selection')).toMatchObject({ day: 0 });
    expect(r.blocks.filter((b) => b.kind === 'qualification').every((b) => b.day === 0)).toBe(true);
  });

  it('says so when not one match each fits, and how much is missing', () => {
    const plan = { ...event(FERN), days: event(FERN).days.map((d, i) => (i === 1 ? { ...d, stop: '13:00' } : d)) };
    const r = solveDay(plan, FRC);
    expect([r.each, r.matches, r.problems[0]]).toEqual([0, 0, { level: 'red', says: 'Not one match each fits' }]);
    const min = missingMinutes(plan, FRC, 1, 1)!;
    expect(solveDay(plan, FRC, [0, min]).each).toBeGreaterThanOrEqual(1);
    expect(solveDay(plan, FRC, [0, min - 1]).each).toBe(0);
  });

  it('keeps ten minutes a day free only when that costs no match', () => {
    const keep = (plan: DayPlan) => solveDay({ ...plan, keepFreeMin: null }, FRC);
    expect(keep(event(FERN))).toMatchObject({ each: 10, keepFreeMin: 10 });
    expect(keep(fun(fun(event(FERN), 'robots', 3, DAY1_END), 'people', 1, { at: 'lunch', block: 'lunch1' }))).toMatchObject({ each: 10, keepFreeMin: 0 });
  });

  it('with only lunch in the day, the times are those of the schedule maker', () => {
    const base = event({ teams: 24, days: [['09:00', '17:00']], awards: 5 });
    const plan = { ...setPlayoffs(base, FRC, null, 0, 0), awards: [] };
    const r = solveDay(plan, FRC);
    const own = planScheduleFit(
      { level: 'qualification', teams: Array.from({ length: 24 }, (_, i) => String(i + 1)), fieldIds: ['1'], cycleTimeSec: 420, matchSec: FRC.matchSec, resetSec: FRC.resetSec, turnaroundMin: 10, timeZone: TZ, seed: 'x', days: [{ firstMatchAt: '2026-11-14T09:00', endBy: '2026-11-14T17:00', breaks: [{ kind: 'lunch', label: 'Lunch', startsAt: '2026-11-14T12:00', endsAt: '2026-11-14T13:00' }] }] },
      FRC.shape,
    );
    expect(own.ok && own.plan.timing.starts.map((t) => Date.parse(t))).toEqual(r.starts);
  });
});

describe('always true, with random plans', () => {
  it('no match runs into a block, a later stop never costs a match, and a block never adds one', () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 25; i += 1) {
      const s = i % 3 === 0 ? FTC : FRC;
      const days = Array.from({ length: 1 + rnd(2) }, (): [string, string] => [`09:${10 + rnd(40)}`, `17:${10 + rnd(45)}`]);
      let plan = event({ teams: 14 + rnd(40), days, s, cycle: 360 + rnd(120), formatId: rnd(2) ? 'double-8' : 'double-4', awards: 5 + rnd(20) });
      if (rnd(2)) plan = fun(plan, rnd(2) ? 'people' : 'robots', 1 + rnd(3), [DAY1_END, { at: 'lunch', block: plan.blocks[0]!.id }, { at: 'match', number: 5 + rnd(30) }, { at: 'playoff', before: 'M5' }, { at: 'end' }][rnd(5)] as DayBlock['place']);
      const r = solveDay(plan, s);
      const busy = Math.min(s.matchSec + s.resetSec, plan.cycleSec) * 1000;
      const solid = r.blocks.filter((b) => !b.inside && b.kind !== 'qualification' && b.kind !== 'doors');
      for (const t of r.starts) for (const b of solid) expect(t + busy <= b.start + 1 || t >= b.end - 1, `${i}: match at ${say(t)} in ${b.title} ${say(b.start)}`).toBe(true);
      if (r.each > 0) expect(r.days.every((d) => d.ends === null || d.roomMin >= 0)).toBe(true);
      expect(solveDay(plan, s, plan.days.map(() => 20)).each).toBeGreaterThanOrEqual(r.each);
      expect(solveDay(addBlock(plan, 'break', 0).plan, s).each).toBeLessThanOrEqual(r.each);
    }
  }, 60_000);
});

describe('answers and changes', () => {
  const first = firstDayPlan(FRC, { startDate: '2026-11-14', endDate: '2026-11-15', teams: 48 });

  it('fun matches go inside lunch, and the crew keeps its break', () => {
    const plan = setFunCount(setFunCount(first, FRC, 'robots', 2), FRC, 'people', 1);
    const inside = plan.blocks.filter((b) => b.fun);
    expect(inside.every((b) => b.place.at === 'lunch')).toBe(true);
    for (const lunch of plan.blocks.filter((b) => b.kind === 'lunch')) {
      const taken = inside.filter((b) => b.place.at === 'lunch' && b.place.block === lunch.id).reduce((sum, b) => sum + blockSec(plan, b, FRC), 0);
      expect(blockSec(plan, lunch, FRC) - taken).toBeGreaterThanOrEqual(30 * 60);
    }
    expect(funCount(setFunCount(plan, FRC, 'robots', 0), 'robots')).toBe(0);
    // The host may leave lunch alone.
    const out = placeFunAgain({ ...plan, funInLunch: false }, FRC);
    expect(out.blocks.filter((b) => b.fun).map((b) => b.place.at)).toEqual(['dayEnd', 'dayEnd']);
    // A lunch that is taken out does not take the fun matches with it.
    const gone = removeBlock(plan, FRC, 'lunch1');
    expect([funCount(gone, 'robots'), funCount(gone, 'people'), gone.blocks.some((b) => b.id === 'lunch1')]).toEqual([2, 1, false]);
  });

  it('changing the number of days, the bracket or the awards leaves a plan that can be saved', () => {
    const plan = placeAwards(setFunCount(first, FRC, 'people', 2), FRC, 'breaks');
    expect(plan.awards.filter((a) => a.before).map((a) => a.before)).toEqual(['M13', 'M13', 'M14', 'M14', 'M15']);
    for (const next of [setDayCount(plan, 1), setDayCount(plan, 3), setPlayoffs(plan, FRC, 'double-4', 1, 0), setPlayoffs(plan, FRC, null, 0, 0), setDayCount(setDayCount(plan, 1), 2)]) {
      expect(readDayPlan(JSON.parse(JSON.stringify(next)), FRC)).toEqual({ ok: true, plan: next });
      expect(next.blocks.filter((b) => b.kind === 'lunch')).toHaveLength(next.days.length);
      expect(solveDay(next, FRC).each).toBeGreaterThan(0);
    }
  });

  it('refuses a plan that is not one', () => {
    const bad = (change: object) => readDayPlan({ ...first, ...change }, FRC);
    expect(bad({ days: [] }).ok).toBe(false);
    expect(bad({ teams: 1.5 }).ok).toBe(false);
    expect(bad({ days: [{ ...first.days[0], stop: '08:00' }] }).ok).toBe(false);
    expect(bad({ playoffs: { ...first.playoffs, formatId: 'nope' } }).ok).toBe(false);
    expect(bad({ blocks: [{ id: 'x', kind: 'break', title: 'B', min: 10, place: { at: 'playoff', before: 'M99' } }] }).ok).toBe(false);
    expect(readDayPlan(null, FRC).ok).toBe(false);
  });

  it('offers up to three ways to keep the matches, the free one first, and each gives what it says', () => {
    const plan = fun(fun(event(FERN), 'robots', 3, DAY1_END), 'people', 2, DAY1_END);
    const { missing, fixes } = dayFixes(plan, FRC, 10);
    expect(missing).toEqual({ day: 0, min: 32 });
    expect(fixes.map((f) => f.kind)).toEqual(['lunch', 'stop', 'fun']);
    expect(fixes[1]!.title).toBe('End day 1 at 6:02');
    for (const f of fixes) expect(solveDay(f.plan, FRC).each).toBe(10);
  });

  it('lists the places for a block with what each one costs', () => {
    const plan = fun(event(FERN), 'robots', 2, DAY1_END, 'mentor');
    const places = placesFor(plan, FRC, 'mentor');
    expect(places.map((p) => p.label)).toEqual(expect.arrayContaining(['Lunch, day 1', 'Lunch, day 2', 'End of day 1', 'Before final 1', 'After the finals']));
    expect(places[0]!.result!.each).toBe(10);
  });
});

describe('every day of the event has qualification matches', () => {
  const perDay = (p: DayPlan, s = FRC) => solveDay(p, s).days.map((d) => d.matches);
  const own = (id: string, min: number, place: DayBlock['place']): DayBlock => ({ id, kind: 'own', title: id, min, place });
  const amber = (p: DayPlan) => solveDay(p, FRC).problems.map((x) => x.says);

  it('gives each day a share by its time, also when the limit leaves few matches', () => {
    const plan = event({ teams: 24, days: [['09:00', '17:00'], ['09:00', '17:00'], ['09:00', '17:00']] });
    const all = perDay({ ...plan, mostEach: 4 });
    expect(all.reduce((a, b) => a + b)).toBe(16);
    expect(all.every((n) => n >= 3)).toBe(true);
  });

  it('names the reason for a day without one', () => {
    const plan = event({ teams: 24, days: [['09:00', '17:00'], ['09:00', '17:00']] });
    expect(amber(moveSelection(plan, FRC, 'double-8', 1, 0))).toContain('Day 2 has no qualification matches: alliance selection is on day 1');
    expect(amber({ ...plan, blocks: [own('Fair', 480, { at: 'time', day: 0, time: '09:00' })] })).toContain('Day 1 has no qualification matches: its times and blocks leave no room for one');
    expect(amber({ ...plan, days: [plan.days[0]!, { ...plan.days[1]!, first: '12:00' }] })).toContain('Day 2 has no qualification matches: selection, playoffs and awards need all of its time');
  });

  it('comes back as it was when the playoffs go to day 1 and back', () => {
    const plan = firstDayPlan(FRC, { startDate: '2026-11-14', endDate: '2026-11-15', teams: 48 });
    const id = plan.playoffs!.formatId;
    const there = movePlayoffs(plan, FRC, id, 0);
    expect(there.blocks.map((b) => b.place)).toEqual([{ at: 'selection' }, { at: 'time', day: 1, time: '12:00' }]);
    expect(movePlayoffs(there, FRC, id, 1)).toEqual(plan);
    // Selection the day before stays the day before with another day added.
    const apart = moveSelection(plan, FRC, id, 1, 0);
    expect([setDayCount(apart, 3).selection!.day, setDayCount(apart, 3).playoffs!.day]).toEqual([1, 2]);
    for (const p of [there, apart, setDayCount(apart, 3)]) p.days.forEach((_, day) => expect(p.blocks.filter((b) => b.kind === 'lunch' && lunchOf({ ...p, blocks: [b] }, day))).toHaveLength(1));
  });

  it('keeps selection the day before when the playoffs go to day 1 and back, or a day goes away and comes back', () => {
    const plan = firstDayPlan(FRC, { startDate: '2026-11-14', endDate: '2026-11-15', teams: 48 });
    const id = plan.playoffs!.formatId;
    const apart = moveSelection(plan, FRC, id, 1, 0);
    const there = movePlayoffs(apart, FRC, id, 0);
    expect(there.selection!.day).toBe(0);
    expect(movePlayoffs(there, FRC, id, 1)).toEqual(apart);
    expect(setDayCount(setDayCount(apart, 1), 2)).toMatchObject({ selection: { day: 0 }, playoffs: { day: 1 } });
    // Saving and reading it in between forgets nothing.
    expect(readDayPlan(there, FRC)).toEqual({ ok: true, plan: there });
    // A new answer counts from then on.
    const same = moveSelection(there, FRC, id, 1, 1);
    expect(movePlayoffs(movePlayoffs(same, FRC, id, 0), FRC, id, 1).selection).toEqual(plan.selection);
  });

  it('knows the day of a lunch after a match, so that day gets no second one', () => {
    const base = event({ teams: 48, days: [['09:00', '17:00'], ['09:00', '17:00']] });
    const plan = { ...base, blocks: base.blocks.map((b, i) => (i === 0 ? { ...b, place: { at: 'match' as const, number: 20 } } : b)) };
    const { blocks } = solveDay(plan, FRC);
    expect(lunchOf(plan, 0, blocks)!.id).toBe('lunch1');
    expect(addBlock(plan, 'lunch', 0, blocks).plan.blocks.filter((b) => b.kind === 'lunch')).toHaveLength(2);
    expect(setDayCount(plan, 3, blocks).blocks.filter((b) => b.kind === 'lunch')).toHaveLength(3);
  });

  it('keeps one lunch on every day when the match of a lunch goes to another day, and says where it went', () => {
    const lunches = (plan: DayPlan) => {
      const r = solveDay(plan, FRC);
      return [plan.days.map((_, day) => r.blocks.filter((b) => b.kind === 'lunch' && b.day === day).length), r.problems.filter((p) => p.moved).map((p) => p.says)];
    };
    const base = firstDayPlan(FRC, { startDate: '2026-11-14', endDate: '2026-11-15', teams: 24 });
    const plan = { ...base, blocks: base.blocks.map((b) => (b.id === 'lunch1' ? { ...b, place: { at: 'match' as const, number: 35 } } : b)) };
    expect(lunches(plan)).toEqual([[1, 1], []]);
    const three = setDayCount(plan, 3, solveDay(plan, FRC).blocks);
    const said = ['Lunch on day 1 is at 12:00 now: match 35 is not on that day'];
    expect(lunches(three)).toEqual([[1, 1, 1], said]);
    // The plan as worked out is what the schedule is made with. It says nothing more, and gives the same times.
    const { settled, starts } = solveDay(three, FRC);
    expect(lunches(settled!)).toEqual([[1, 1, 1], []]);
    expect(solveDay(settled!, FRC).starts).toEqual(starts);
    // A plan of an older version does not say what day the lunch was for.
    expect(lunches({ ...three, blocks: three.blocks.map((b) => (b.id === 'lunch1' ? { ...b, place: { at: 'match' as const, number: 35 } } : b)) })).toEqual([[1, 1, 1], said]);
    expect(lunches({ ...plan, mostEach: 4 })).toEqual([[1, 1], said]);
  });

  it('keeps every lunch through random days, hours and match counts, with blocks placed by hand', () => {
    let seed = 12;
    const rnd = (n: number) => Math.floor(((seed = (seed * 48271) % 2147483647) / 2147483647) * n);
    const hour = (h: number) => `${String(h).padStart(2, '0')}:${rnd(2) ? '00' : '30'}`;
    let moves = 0;
    for (let run = 0; run < 25; run += 1) {
      const days = 1 + rnd(3);
      let plan = firstDayPlan(FRC, { startDate: '2026-11-14', endDate: `2026-11-${13 + days}`, teams: 18 + rnd(40) });
      const day = rnd(days);
      const { starts, blocks } = solveDay(plan, FRC);
      const today = blocks.filter((b) => b.kind === 'qualification' && b.day === day);
      if (today.length > 0) plan = { ...plan, blocks: plan.blocks.map((b, i) => (i === day ? { ...b, place: { at: 'match' as const, number: today[0]!.matches![0] + rnd(12), day } } : b)) };
      plan = { ...plan, blocks: [...plan.blocks, own('Photo', 10 + rnd(20), rnd(2) ? { at: 'match', number: 1 + rnd(starts.length) } : { at: 'time', day, time: '15:00' })] };
      for (let step = 0; step < 4; step += 1) {
        const before = solveDay(plan, FRC);
        const at = rnd(plan.days.length);
        const next = [
          () => setDayCount(plan, 1 + rnd(3), before.blocks),
          () => ({ ...plan, days: plan.days.map((d, i) => (i === at ? { ...d, first: hour(8 + rnd(3)), stop: hour(15 + rnd(4)) } : d)) }),
          () => ({ ...plan, mostEach: rnd(3) ? 3 + rnd(8) : null }),
          () => ({ ...plan, cycleSec: 360 + 60 * rnd(6) }),
        ][rnd(4)]!();
        const r = solveDay(next, FRC);
        plan = r.settled ?? next;
        if (r.each === 0) continue;
        const why = `run ${run}, step ${step}: ${JSON.stringify(next)}`;
        expect(plan.days.map((_, i) => r.blocks.filter((b) => b.kind === 'lunch' && b.day === i).length), why).toEqual(plan.days.map(() => 1));
        // The other block is there once, and never on a day that is gone.
        expect(r.blocks.filter((b) => b.id === 'Photo' && b.day < plan.days.length), why).toHaveLength(1);
        // A lunch that left its match is said.
        for (const b of next.blocks.filter((x) => x.kind === 'lunch' && x.place.at === 'match')) {
          const now = plan.blocks.find((x) => x.id === b.id)!;
          if (now.place.at === 'match') continue;
          moves += 1;
          expect(r.problems.some((p) => p.moved && p.says.startsWith('Lunch on day')), why).toBe(true);
        }
      }
    }
    expect(moves).toBeGreaterThan(2);
  }, 120_000);

  it('says where a block went when its day or its playoff break is gone', () => {
    const base = event({ teams: 48, days: [['09:00', '17:00'], ['09:00', '17:00'], ['09:00', '17:00']] });
    const plan = { ...base, blocks: [...base.blocks, own('Photo', 10, { at: 'time', day: 2, time: '15:00' }), own('Song', 5, { at: 'playoff', before: 'M13' })] };
    expect(movedWords(plan, setDayCount(plan, 2))).toEqual(['Photo is on day 2 now.']);
    expect(movedWords(plan, setPlayoffs(plan, FRC, null, 0, 0))).toEqual(['Song is at the end now.']);
    expect(movedWords(plan, { ...plan, restMin: 12 })).toEqual([]);
  });

  it('puts a break after its match and before the next one', () => {
    for (let number = 5; number < 60; number += 4)
      for (const teams of [16, 27, 48]) {
        const plan = event({ teams, days: [['09:00', '17:00'], ['09:00', '17:00']] });
        const r = solveDay({ ...plan, blocks: [...plan.blocks, own('Photo', 25, { at: 'match', number })] }, FRC);
        const b = r.blocks.find((x) => x.id === 'Photo')!;
        // Too long to end before lunch, it goes right after it, and matches fill the time before.
        if (b.moved || r.blocks.some((x) => x.kind === 'lunch' && x.end === b.start)) continue;
        expect(r.starts.filter((t) => t < b.start).length, `${teams} teams, Q${number}`).toBe(number);
      }
  });

  it('ends a day in time when its last blocks have to go around a fixed one', () => {
    const base = event({ teams: 48, days: [['09:00', '17:00'], ['09:00', '17:00']] });
    const plan = fun({ ...base, blocks: [...base.blocks, own('Photo', 10, { at: 'time', day: 0, time: '16:30' })] }, 'robots', 3, DAY1_END);
    const r = solveDay(plan, FRC);
    expect(r.each).toBeGreaterThan(0);
    expect(r.days[0]!.roomMin).toBeGreaterThanOrEqual(0);
  });

  it('blocks after a match cost no more matches than their own time', () => {
    // A break after Q49 would end day 1 late, so Q49 opens day 2.
    const base = firstDayPlan(FTC, { startDate: '2026-11-14', endDate: '2026-11-15', teams: 33 });
    const plan = { ...setPlayoffs(base, FTC, null, 0, 0), restMin: 5, days: [{ ...base.days[0]!, first: '08:00', stop: '15:30' }, { ...base.days[1]!, first: '09:00', stop: '18:00' }], blocks: [{ ...base.blocks[0]!, place: { at: 'time' as const, day: 0, time: '12:00' } }, own('Early', 60, { at: 'match', number: 14 }), own('Close', 25, { at: 'qualEnd' }), own('Photo', 30, { at: 'match', number: 43 }), own('Talk', 20, { at: 'match', number: 49 }), own('Pause', 25, { at: 'match', number: 51 })] };
    const r = solveDay(plan, FTC);
    expect(r.each).toBe(14);
    expect(r.days.every((d) => d.matches > 0 && d.roomMin >= 0)).toBe(true);
    // Two blocks close together: the second goes by the matches that the first one moved.
    const two = event({ teams: 36, days: [['08:00', '16:00']], lunches: [null], awards: 21, s: FTC, cycle: 360, formatId: 'double-6' });
    const blocks = [own('Lunch', 60, { at: 'time', day: 0, time: '12:00' }), own('Photo', 25, { at: 'match', number: 17 }), own('Talk', 15, { at: 'match', number: 14 }), own('Clean', 20, { at: 'qualEnd' }), own('Food', 60, { at: 'selection' }), own('Party', 45, { at: 'dayEnd', day: 0 })];
    expect(solveDay({ ...two, restMin: 20, keepFreeMin: 5, blocks }, FTC).each).toBe(2);
  });

  it('gives the turn back between tries when many breaks follow matches, and comes to the same plan', () => {
    const base = event({ teams: 60, days: [['08:00', '17:00'], ['08:00', '17:00']] });
    const plan = { ...base, keepFreeMin: null, blocks: [...base.blocks, ...[9, 21, 34, 47, 58].map((number) => own(`Break ${number}`, 20, { at: 'match', number }))] };
    const steps = solveDaySteps(plan, FRC);
    let turns = 0;
    let step = steps.next();
    for (; !step.done; step = steps.next()) turns += 1;
    expect(turns).toBeGreaterThan(5);
    expect(step.value).toEqual(solveDay(plan, FRC));
  });

  it('selection waits for a block that ends after the last match', () => {
    // It is too long to end before lunch, so it goes after lunch, and so do selection and the playoffs.
    const base = event({ teams: 50, days: [['08:00', '17:00']], s: FTC, cycle: 360 });
    for (const number of [30, 33, 35]) {
      const r = solveDay({ ...base, mostEach: 3, days: [{ ...base.days[0]!, stop: '18:00' }], blocks: [...base.blocks, own('Photo', 55, { at: 'match', number })] }, FTC);
      const [photo, sel] = ['Photo', 'selection'].map((id) => r.blocks.find((b) => b.id === id)!);
      expect([r.each, sel!.start >= photo!.end], `after Q${number}`).toEqual([3, true]);
    }
  });

  it('shows every block: fun in a lunch after a match, and the end of a day after selection', () => {
    const base = event({ teams: 48, days: [['09:00', '17:00'], ['09:00', '17:00'], ['09:00', '17:00']] });
    const blocks = [...base.blocks.map((b, i) => (i === 0 ? { ...b, place: { at: 'match' as const, number: 20 } } : b)), own('Party', 20, { at: 'dayEnd', day: 1 }), own('Clean', 20, { at: 'dayEnd', day: 2 })];
    const plan = fun({ ...base, blocks }, 'robots', 1, { at: 'lunch', block: base.blocks[0]!.id }, 'mentors');
    for (const [playoffs, selection] of [[2, 2], [2, 0], [1, 0], [0, 0]] as const) {
      const p = setPlayoffs(plan, FRC, 'double-8', playoffs, selection);
      const ids = solveDay(p, FRC).blocks.map((b) => b.id);
      for (const b of p.blocks) expect(ids.filter((id) => id === b.id), `${b.id}, selection ${selection}, playoffs ${playoffs}`).toHaveLength(1);
    }
  });

  it('puts the opening before a fixed block that stands there, and names a block after the stop', () => {
    const base = event({ teams: 24, days: [['09:00', '17:00']] });
    const plan = { ...base, blocks: [...base.blocks, own('Doors', 15, { at: 'time', day: 0, time: '08:40' }), own('Opening', 10, { at: 'start', day: 0 }), own('Party', 30, { at: 'time', day: 0, time: '18:00' })] };
    const r = solveDay(plan, FRC);
    expect(['Doors', 'Opening'].map((id) => r.blocks.find((b) => b.id === id)!).map((b) => [say(b.start), say(b.end)])).toEqual([['8:40', '8:55'], ['8:30', '8:40']]);
    expect(amber(plan)).toContain('Party on day 1 ends 6:30, after the stop at 5:00');
  });
});

describe('a fun match beside the alliance selection', () => {
  it('has time for the bracket to be published', () => {
    const block = (at: 'selection' | 'qualEnd', who: FunWho): DayBlock => ({ id: 'f', kind: 'fun', title: 'Fun', min: 0, place: { at }, fun: { who, count: 1 } });
    const plan = firstDayPlan(FRC, { startDate: '2026-11-14', endDate: '2026-11-14', teams: 24 });
    expect(blockSec(plan, block('selection', 'robots'), FRC)).toBe(funSec('robots', 1, false) + 180);
    expect(blockSec(plan, block('qualEnd', 'robots'), FRC)).toBe(funSec('robots', 1, false));
    expect(blockSec(plan, block('selection', 'people'), FRC)).toBe(funSec('people', 1, false));
  });
});
