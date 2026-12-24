import { describe, expect, it } from 'vitest';
import { daySeason, firstDayPlan, lateWays, newTimes, runDay, setPlayoffs, solveDay, type DayFacts, type DayPlan, type DayRun } from '../src/index.js';
import { loadPack } from './data.js';

const TZ = 'America/Los_Angeles';
const FRC = daySeason(loadPack('frc-2026-rebuilt'), { sideIds: ['red', 'blue'], teamsPerSide: 3 }, { fields: [{ fieldId: '1' }], timeZone: TZ });
const MIN = 60_000;
const say = (ms: number | null | undefined): string => (ms == null ? '-' : new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: TZ }).format(new Date(Math.round(ms / MIN) * MIN)).replace(/\s[AP]M$/, ''));

/** Fern Hollow of the plan: 48 teams, two days, three mentor matches at the end of day 1 and one human player match in each lunch. */
function fern(change: (p: DayPlan) => DayPlan = (p) => p): DayPlan {
  const base = firstDayPlan(FRC, { startDate: '2026-11-14', endDate: '2026-11-15', teams: 48 });
  const fun = (id: string, who: 'robots' | 'people', count: number, place: DayPlan['blocks'][number]['place']) => ({ id, kind: 'fun' as const, title: who === 'robots' ? 'Mentor matches' : 'Human player matches', min: 0, place, fun: { who, count } });
  return change({
    ...setPlayoffs(base, FRC, 'double-8', 1, 1),
    keepFreeMin: 0,
    days: [{ ...base.days[0]!, first: '09:30', stop: '17:30' }, { ...base.days[1]!, first: '09:00', stop: '17:00' }],
    blocks: [...base.blocks, fun('mentor', 'robots', 3, { at: 'dayEnd', day: 0 }), fun('hp1', 'people', 1, { at: 'lunch', block: 'lunch1' }), fun('hp2', 'people', 1, { at: 'lunch', block: 'lunch2' })],
    awards: [{ id: 'a1', title: 'All awards', to: 'team', min: 15, before: null }],
  });
}

/** The published event with `played` matches started `late` minutes after their time. */
function facts(plan: DayPlan, played: number, late: number, teams: (n: number) => string[] = () => []): DayFacts {
  const { starts } = solveDay(plan, FRC);
  const matches = starts.map((given, i) => {
    const at = given + late * MIN;
    return { key: `q${i + 1}`, number: i + 1, fieldId: '1', teams: teams(i + 1), given, started: i < played ? (i === played - 1 ? at : given) : null, over: i < played - 1, loaded: false };
  });
  const now = played > 0 ? matches[played - 1]!.started! : starts[0]! - 60 * MIN;
  return { matches, live: { now, selection: 'none', played: {}, decided: false } };
}
const good = (r: DayRun | { problem: string }): DayRun => {
  if ('problem' in r) throw new Error(r.problem);
  return r;
};

describe('the day as it goes', () => {
  it('on time, everything ends as planned and no time changes', () => {
    const plan = fern();
    const f = facts(plan, 0, 0);
    const r = good(runDay(plan, FRC, f));
    const planned = solveDay(plan, FRC);
    expect(r.starts).toEqual(planned.starts);
    expect(r.days.map((d) => say(d.ends))).toEqual(planned.days.map((d) => say(d.ends)));
    expect([r.lateMin, newTimes(f, r)]).toEqual([0, []]);
  });

  it('14 minutes late: keep going, then the fewest fun matches, and never a qualification match', () => {
    const plan = fern();
    const f = facts(plan, 31, 14);
    const ways = lateWays(plan, FRC, f);
    expect(ways[0]!.run.lateMin).toBe(14);
    expect(ways.map((w) => [w.id, say(w.run.days[0]!.ends), w.pastMin])).toEqual([['keep', '5:41', 11], ['fun', '5:25', 0]]);
    // Two of the three mentor matches. The human player matches in lunch would not help, so they stay.
    expect(ways[1]!.plan.blocks.filter((b) => b.fun).map((b) => [b.id, b.fun!.count])).toEqual([['mentor', 1], ['hp1', 1], ['hp2', 1]]);
    for (const w of ways) expect(w.run.starts).toHaveLength(f.matches.length);
    // Played matches stay, and no team has to come earlier.
    const times = newTimes(f, ways[1]!.run);
    expect(times.every((t) => t.number > 31 && t.start > t.was)).toBe(true);
    expect(ways[1]!.run.starts.slice(0, 31)).toEqual(f.matches.slice(0, 31).map((m) => m.started));
  });

  it('breaks and awards get shorter only after the fun matches, never under the least, and the rest is a later end', () => {
    const plan = fern((p) => ({ ...p, days: [{ ...p.days[0]!, stop: '17:45' }, p.days[1]!], blocks: [...p.blocks, { id: 'pause', kind: 'break', title: 'Break', min: 15, place: { at: 'time', day: 0, time: '16:00' } }] }));
    const f = facts(plan, 31, 50);
    const ways = lateWays(plan, FRC, f);
    expect(ways.map((w) => w.id)).toEqual(['keep', 'fun', 'shorter']);
    expect(ways[1]!.plan.blocks.find((b) => b.id === 'pause')!.min).toBe(15);
    const last = ways[2]!;
    expect(last.plan.blocks.find((b) => b.id === 'mentor')).toBeUndefined();
    expect(last.plan.blocks.find((b) => b.id === 'pause')!.min).toBeGreaterThanOrEqual(plan.least.breakMin);
    expect(last.pastMin).toBeLessThan(ways[1]!.pastMin);
    for (const w of ways) expect(w.run.matches).toBe(f.matches.length);
    // An hour and a half late nothing saves the day: the last way says how much later it ends.
    const lost = lateWays(plan, FRC, facts(plan, 31, 90));
    expect(lost.at(-1)!.pastMin).toBeGreaterThan(0);
    expect(lost.at(-1)!.plan.blocks.find((b) => b.id === 'pause')!.min).toBe(plan.least.breakMin);
  });

  it('day 2: lunch, playoff breaks and awards go down to their least, and rest is never cut', () => {
    const plan = fern();
    const f = facts(plan, 79, 60);
    const ways = lateWays(plan, FRC, f);
    const last = ways.at(-1)!;
    expect(last.run.today).toBe(1);
    expect(last.plan.awards.every((a) => a.min >= plan.least.awardMin)).toBe(true);
    expect(last.plan.blocks.find((b) => b.id === 'lunch2')!.min).toBeGreaterThanOrEqual(plan.least.lunchMin);
    // The fun match inside the lunch goes out before the lunch gets shorter.
    expect([last.plan.blocks.find((b) => b.id === 'lunch2')!.min < 60, last.plan.blocks.some((b) => b.id === 'hp2')]).toEqual([true, false]);
    const po = last.run.playoffs;
    const start = (id: string) => po.find((m) => m.id === id)!.start;
    for (const [from, to] of [['M11', 'M13'], ['M12', 'M13'], ['M14', 'M15'], ['M15', 'M16']] as const) expect(start(to) - start(from)).toBeGreaterThanOrEqual((FRC.matchSec + 15 * 60) * 1000);
  });

  it('a fixed lunch stays, matches that no longer fit go after it, and each team keeps its rest', () => {
    const plan = fern();
    const teams = (n: number) => (n === 21 || n === 22 ? ['99901'] : [`9${n}`]);
    const f = facts(plan, 18, 14, teams);
    const r = good(runDay(plan, FRC, f));
    const lunch = r.blocks.find((b) => b.id === 'lunch1')!;
    expect(say(lunch.start)).toBe('12:00');
    for (const t of r.starts) expect(t + 343_000 <= lunch.start + 1 || t >= lunch.end - 1).toBe(true);
    expect(r.starts[21]! - r.starts[20]!).toBeGreaterThanOrEqual((FRC.matchSec + plan.restMin * 60) * 1000);
  });

  it('once every match is played, the day end says how late it is', () => {
    const plan = fern();
    const f = facts(plan, 80, 20);
    expect(good(runDay(plan, FRC, f)).lateMin).toBeGreaterThanOrEqual(19);
  });
});
