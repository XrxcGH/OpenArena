import { describe, expect, it, vi } from 'vitest';
import { addBlock, daySeason, firstDayPlan, lateWays, newTimes, randomInt, readDayPlan, runDay, screenBreak, seededRandom, setPlayoffs, solveDay, stableRun, type DayFacts, type DayPlan, type DayRun } from '../src/index.js';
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

/** From `from` on, no two blocks of a day stand on each other and no match stands in a block. */
function clean(r: DayRun, from = -Infinity, name = ''): void {
  // The playoffs are one line around their breaks, so their matches count here, not the line.
  const own = [...r.blocks.filter((b) => !b.inside && !['doors', 'qualification', 'playoffs'].includes(b.kind)), ...r.playoffs.map((m) => ({ title: m.id, start: m.start, end: m.over }))];
  own.forEach((a, i) => {
    for (const b of own.slice(i + 1)) if (Math.min(a.end, b.end) - Math.max(a.start, b.start) > 1) expect.fail(`${name}: ${a.title} ${say(a.start)} to ${say(a.end)} stands on ${b.title} ${say(b.start)} to ${say(b.end)}`);
    for (const t of r.starts) if (t > from && t < a.end - 1 && t + 343_000 > a.start + 1) expect.fail(`${name}: a match at ${say(t)} stands in ${a.title} ${say(a.start)} to ${say(a.end)}`);
  });
}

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
    expect(ways.map((w) => [w.id, say(w.run.days[0]!.ends), w.pastMin])).toEqual([['keep', '5:34', 4], ['fun', '5:26', 0]]);
    // One of the three mentor matches. The human player matches in lunch would not help, so they stay.
    expect(ways[1]!.plan.blocks.filter((b) => b.fun).map((b) => [b.id, b.fun!.count])).toEqual([['mentor', 2], ['hp1', 1], ['hp2', 1]]);
    for (const w of ways) expect(w.run.starts).toHaveLength(f.matches.length);
    // Played matches stay, and no team has to come earlier.
    const times = newTimes(f, ways[1]!.run);
    expect(times.every((t) => t.number > 31 && t.start > t.was)).toBe(true);
    expect(ways[1]!.run.starts.slice(0, 31)).toEqual(f.matches.slice(0, 31).map((m) => m.started));
  });

  it('matches carried to the next morning take selection and the playoffs along', () => {
    const base = fern();
    const plan = setPlayoffs({ ...base, blocks: base.blocks.filter((b) => b.kind === 'lunch').map((b, day) => ({ ...b, place: { at: 'time' as const, day, time: '12:00' } })) }, FRC, 'double-8', 1, 0);
    const f = facts(plan, solveDay(plan, FRC).starts.length - 6, 0);
    f.live.now = Date.parse('2026-11-15T08:30:00-08:00');
    const r = good(runDay(plan, FRC, { ...f, matches: f.matches.map((m) => (m.started ? { ...m, over: true } : m)) }));
    const [last, sel, po] = [Math.max(...r.starts), r.blocks.find((b) => b.id === 'selection')!, r.blocks.find((b) => b.id === 'playoffs')!];
    expect(sel.day).toBe(1);
    expect(sel.start).toBeGreaterThan(last);
    expect(po.start).toBeGreaterThanOrEqual(sel.end);
    clean(r, f.live.now);
  });

  it('matches carried to the next day wait for its first match time', () => {
    const plan = fern();
    const f = facts(plan, 40, 0);
    f.live.now = Date.parse('2026-11-15T07:30:00-08:00');
    const r = good(runDay(plan, FRC, { ...f, matches: f.matches.map((m) => (m.started ? { ...m, over: true } : m)) }));
    expect(say(r.starts[40])).toBe('9:00');
    clean(r, f.live.now);
  });

  it('a day later than planned is late by its matches, not by years', () => {
    const plan = setPlayoffs(fern(), FRC, 'double-8', 0, 0);
    const f = facts(plan, 0, 0);
    const shift = 24 * 60 * MIN;
    f.matches.forEach((m) => Object.assign(m, { started: m.given + shift, over: true }));
    f.live.now = f.matches.at(-1)!.started! + 10 * MIN;
    expect(good(runDay(plan, FRC, f)).lateMin).toBeLessThanOrEqual(24 * 60);
  });

  it('once selection has begun, what stood before it is over, and a lunch still to come waits for its end', () => {
    const plan = fern((p) => ({ ...p, blocks: [...p.blocks.map((b) => (b.id === 'lunch2' ? { ...b, place: { at: 'time' as const, day: 1, time: '12:00' } } : b)), { id: 'talk', kind: 'own', title: 'Talk', min: 60, place: { at: 'qualEnd' } }] }));
    const f = facts(plan, 0, 0);
    f.matches.forEach((m) => Object.assign(m, { started: m.given, over: true }));
    const end = f.matches.at(-1)!.started! + 10 * MIN;
    const run = (selection: 'open' | 'final', now: number) => good(runDay(plan, FRC, { ...f, live: { ...f.live, now, selection, ...(selection === 'final' ? { selectionEnd: now } : {}) } }));
    for (const r of [run('final', end), run('open', end), run('open', Date.parse('2026-11-15T11:55:00-08:00')), run('open', Date.parse('2026-11-15T12:10:00-08:00'))]) clean(r);
    expect(run('final', end).playoffs[0]!.start).toBeLessThanOrEqual(end + plan.selection!.gapMin * MIN);
  });

  it('selection a day early takes the playoffs along', () => {
    const plan = setPlayoffs(fern(), FRC, 'double-8', 1, 1);
    const f = facts(plan, 0, 0);
    f.matches.forEach((m, i) => Object.assign(m, { started: f.matches[0]!.given + i * 5 * MIN, over: true }));
    const now = f.matches.at(-1)!.started! + 30 * MIN;
    const r = good(runDay(plan, FRC, { ...f, live: { ...f.live, now, selection: 'final', selectionEnd: now } }));
    expect(r.blocks.filter((b) => b.id === 'selection' || b.id === 'playoffs').map((b) => b.day)).toEqual([0, 0]);
    clean(r, now);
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

  it('day 2: playoff breaks and awards go down to their least, and rest is never cut', () => {
    const plan = fern();
    const f = facts(plan, 79, 60);
    const ways = lateWays(plan, FRC, f);
    const last = ways.at(-1)!;
    expect(last.run.today).toBe(1);
    expect(last.plan.awards.every((a) => a.min >= plan.least.awardMin)).toBe(true);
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

  it('no way through a late day ever shortens a lunch: what is missing makes the day end later', () => {
    const plan = fern();
    for (const [played, late] of [[5, 90], [31, 90], [79, 60], [70, 200]] as const) {
      const ways = lateWays(plan, FRC, facts(plan, played, late));
      expect(ways.at(-1)!.pastMin).toBeGreaterThan(0);
      for (const w of ways) {
        expect(w.lines.join(' ')).not.toContain('Lunch');
        for (const id of ['lunch1', 'lunch2']) {
          const lunch = w.run.blocks.find((b) => b.id === id)!;
          expect(w.plan.blocks.find((b) => b.id === id)!.min).toBe(60);
          expect(lunch.end - lunch.start).toBeGreaterThanOrEqual(60 * MIN);
        }
      }
    }
  });

  /** Day 1 with everything on time up to match n, which started `after` minutes into lunch; the ones before it one cycle apart, so lunch was not held. */
  const intoLunch = (after: number, held = 0): { plan: DayPlan; f: DayFacts; n: number; t: number } => {
    const plan = fern();
    const f = facts(plan, 0, 0);
    const noon = Date.parse('2026-11-14T12:00:00-08:00');
    const n = f.matches.filter((m) => m.given < noon).length - 2;
    const t = noon + after * MIN;
    f.matches.slice(0, n).forEach((m, i) => Object.assign(m, { started: Math.max(m.given, t - (n - 1 - i) * 7 * MIN - (i < n - 1 ? held * MIN : 0)), over: i < n - 1 }));
    f.live.now = t;
    return { plan, f, n, t };
  };

  it.each([1, 10, 40])('a match started %i minutes into lunch does not use the lunch up: it follows at its full length', (after) => {
    const { plan, f, n, t } = intoLunch(after);
    const r = good(runDay(plan, FRC, f));
    const lunch = r.blocks.find((b) => b.id === 'lunch1')!;
    expect(lunch.start).toBeGreaterThan(t);
    expect(lunch.end - lunch.start).toBeGreaterThanOrEqual(60 * MIN);
    for (const start of r.starts.slice(n)) expect(start).toBeGreaterThanOrEqual(lunch.end);
    expect(r.lateMin).toBeGreaterThan(60);
    // The fun match stays inside the lunch, away from every match.
    expect(r.blocks.find((b) => b.id === 'hp1')).toMatchObject({ start: lunch.start, inside: 'lunch1' });
    expect(newTimes(f, r).length).toBeGreaterThan(0);
  });

  it('a match that was left out in the morning does not use the lunch up either, and does not make the day late', () => {
    const { plan, f, n, t } = intoLunch(5);
    const before = good(runDay(plan, FRC, f)).lateMin;
    Object.assign(f.matches[3]!, { started: null, over: false });
    const r = good(runDay(plan, FRC, f));
    const lunch = r.blocks.find((b) => b.id === 'lunch1')!;
    expect(lunch.start).toBeGreaterThan(t);
    for (const start of [r.starts[3]!, ...r.starts.slice(n)]) expect(start).toBeGreaterThanOrEqual(lunch.end);
    // One more match after lunch, not the hours since the time it was meant for.
    expect(r.lateMin - before).toBeLessThanOrEqual(8);
  });

  it('a lunch that was held is over once play goes on, a few minutes early too', () => {
    const { plan, f, n, t } = intoLunch(55, 50);
    const r = good(runDay(plan, FRC, f));
    const lunch = r.blocks.find((b) => b.id === 'lunch1')!;
    expect(lunch.end).toBeLessThanOrEqual(t);
    expect(r.starts[n]!).toBeLessThan(t + 15 * MIN);
  });

  it.each([['frc-2026-rebuilt', 3], ['ftc-2026-27-biobuzz', 2]])('a start ends a break of one press for good, and the times follow (%s)', (pack, teamsPerSide) => {
    const s = daySeason(loadPack(pack), { sideIds: ['red', 'blue'], teamsPerSide }, { fields: [{ fieldId: '1' }], timeZone: TZ });
    const base: DayPlan = { ...firstDayPlan(s, { startDate: '2026-11-14', endDate: '2026-11-14', teams: 24 }), blocks: [], awards: [] };
    const { starts } = solveDay(base, s);
    // Q1 to Q3 are over, and the desk starts a break when Q4 is due.
    const from = starts[3]!;
    const clock = new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(from);
    const plan: DayPlan = { ...base, blocks: [{ id: 'break1', kind: 'break', title: 'Break', min: 10, place: { at: 'time', day: 0, time: clock }, pressed: from }] };
    const at = (min: number, more: Partial<DayFacts> = {}, played = 4): DayFacts => ({
      matches: starts.map((given, i) => ({ key: `q${i + 1}`, number: i + 1, fieldId: '1', teams: [], given, started: i < 3 ? given : i < played ? from + min * MIN : null, over: i < 3, loaded: false })),
      live: { now: from + min * MIN, selection: 'none', played: {}, decided: false },
      ...more,
    });
    expect(good(runDay(plan, s, at(2, {}, 3))).expected.q4).toBe(from + 10 * MIN);
    for (const min of [1, 3, 5, 8]) {
      const over = { break1: from + min * MIN };
      const r = good(runDay(plan, s, at(min, { over })));
      expect(r.blocks.find((b) => b.id === 'break1'), `${min}`).toMatchObject({ start: from, end: from + min * MIN });
      // The times are those of a day with no break in it.
      expect(r.expected, `${min}`).toEqual(good(runDay(base, s, at(min))).expected);
      // Stopped and loaded again: the match waits, and the break stays over.
      const again = good(runDay(plan, s, at(min, { over }, 3)));
      expect(again.expected.q4, `${min}`).toBe(from + min * MIN);
    }
    // The page sends the plan back with the mark.
    const read = readDayPlan(JSON.parse(JSON.stringify(plan)), s);
    expect(read.ok && read.plan.blocks).toEqual(plan.blocks);
  });

  it.each([['frc-2026-rebuilt', 3], ['ftc-2026-27-biobuzz', 2]])('a break of one press begins at the press, whatever the fields do (%s)', (pack, teamsPerSide) => {
    const s = daySeason(loadPack(pack), { sideIds: ['red', 'blue'], teamsPerSide }, { fields: [{ fieldId: '1' }, { fieldId: '2' }], timeZone: TZ });
    const base: DayPlan = { ...firstDayPlan(s, { startDate: '2026-11-14', endDate: '2026-11-14', teams: 24 }), blocks: [], awards: [] };
    const { starts } = solveDay(base, s);
    const began = starts[0]!;
    const at = began + 50_000;
    const plan = (min: number, more: DayPlan['blocks'] = []): DayPlan => ({ ...base, blocks: [...more, { id: 'break1', kind: 'break', title: 'Break', min, place: { at: 'time', day: 0, time: '00:00' }, pressed: at }] });
    const matches = (over: boolean): DayFacts['matches'] => starts.map((given, i) => ({ key: `q${i + 1}`, number: i + 1, fieldId: String((i % 2) + 1), teams: [], given, started: i < 2 ? began : null, over: i === 0 || (i === 1 && over), loaded: false }));
    const run = (p: DayPlan, over: boolean, now = at) => good(runDay(p, s, { matches: matches(over), live: { now, selection: 'none', played: {}, decided: false } }));
    for (const over of [true, false]) {
      const r = run(plan(10), over);
      expect(r.blocks.find((b) => b.id === 'break1')).toMatchObject({ start: at, end: at + 10 * MIN });
      expect(screenBreak(r, at)).toEqual({ kind: 'break', title: 'Break', from: at, to: at + 10 * MIN });
      expect(Math.min(...Object.values(r.expected))).toBeGreaterThanOrEqual(at + 10 * MIN);
      // After a short one the next match still waits for the field.
      expect(run(plan(1), over, at + MIN).expected.q3).toBe(good(runDay(base, s, { matches: matches(over), live: { now: at + MIN, selection: 'none', played: {}, decided: false } })).expected.q3);
    }
    // A planned one waits until the field is clear, and one that waits already goes behind the pressed one.
    const talk = { id: 'talk', kind: 'break' as const, title: 'Talk', min: 5, place: { at: 'match' as const, number: 2 } };
    expect(run({ ...base, blocks: [talk] }, true).blocks.find((b) => b.id === 'talk')!.start).toBeGreaterThan(at);
    const both = run(plan(10, [talk]), true).blocks;
    expect([both.find((b) => b.id === 'break1')!.start, both.find((b) => b.id === 'talk')!.start]).toEqual([at, at + 10 * MIN]);
  });

  it('a break of one press between playoff matches begins at the press too', () => {
    const plan = fern();
    const all = facts(plan, 0, 0);
    const day2 = solveDay(plan, FRC).playoffs;
    const [first, second] = [day2[0]!, day2[1]!];
    // Right after the first one, and when the second one is long due.
    for (const at of [first.start + 50_000, second.start + 30 * MIN]) {
      const f: DayFacts = { matches: all.matches.map((m) => ({ ...m, started: m.given, over: true })), live: { now: at, selection: 'final', selectionEnd: first.start - 60 * MIN, played: { [first.id]: first.start }, decided: false } };
      const r = good(runDay({ ...plan, blocks: [...plan.blocks, { id: 'break1', kind: 'break', title: 'Break', min: 10, place: { at: 'time', day: 1, time: '00:00' }, pressed: at }] }, FRC, f));
      const without = good(runDay(plan, FRC, f));
      expect(r.blocks.find((b) => b.id === 'break1')).toMatchObject({ start: at, end: at + 10 * MIN });
      expect(r.playoffs.find((m) => m.id === second.id)!.start).toBeGreaterThanOrEqual(at + 10 * MIN);
      // What was before the press stays where it was.
      for (const b of without.blocks.filter((x) => x.end <= at)) expect(r.blocks.find((x) => x.id === b.id && x.day === b.day && x.start === b.start), b.id).toMatchObject({ end: b.end });
    }
  });

  it('a photo and mentor matches at the end of a day stand after each other, as planned', () => {
    const plan = fern((p) => ({ ...p, blocks: [...p.blocks, { id: 'photo', kind: 'own', title: 'Group photo', min: 15, place: { at: 'time', day: 0, time: '16:50' } }] }));
    expect(good(runDay(plan, FRC, facts(plan, 0, 0))).blocks).toEqual(solveDay(plan, FRC).blocks);
    clean(good(runDay(plan, FRC, facts(plan, 31, 14))));
  });

  it('a talk right after lunch waits for a lunch that starts late', () => {
    const plan = fern((p) => ({ ...p, blocks: [...p.blocks, { id: 'talk', kind: 'own', title: 'Sponsor talk', min: 15, place: { at: 'time', day: 0, time: '13:00' } }] }));
    const { matches, live } = facts(plan, 0, 0);
    const n = matches.filter((m) => m.given < Date.parse('2026-11-14T12:00:00-08:00')).length;
    matches.slice(0, n).forEach((m, i) => Object.assign(m, { started: m.given + 10 * MIN, over: i < n - 1 }));
    const r = good(runDay(plan, FRC, { matches, live: { ...live, now: matches[n - 1]!.started! } }));
    const [lunch, talk] = ['lunch1', 'talk'].map((id) => r.blocks.find((b) => b.id === id)!);
    expect(lunch!.start).toBeGreaterThan(Date.parse('2026-11-14T12:00:00-08:00'));
    expect(talk!.start).toBe(lunch!.end);
    clean(r);
  });

  it('a playoff match started in a lunch at a clock time moves the lunch after it', () => {
    const plan = fern((p) => ({ ...p, blocks: p.blocks.map((b) => (b.id === 'lunch2' ? { ...b, place: { at: 'time', day: 1, time: '12:00' } } : b)) }));
    const f = facts(plan, 0, 0);
    f.matches.forEach((m) => Object.assign(m, { started: m.given, over: true }));
    const noon = Date.parse('2026-11-15T12:00:00-08:00');
    const planned = solveDay(plan, FRC).playoffs;
    const before = planned.filter((m) => m.start < noon);
    // Without playoffs before noon the first one starts in lunch.
    const ids = (before.length > 0 ? before : planned.slice(0, 1)).map((m) => m.id);
    const at = noon + 5 * MIN;
    f.live = { now: at, selection: 'final', selectionEnd: at - 60 * MIN, played: Object.fromEntries(ids.map((id, i) => [id, at - (ids.length - 1 - i) * 9 * MIN])), decided: false };
    // Play went on right up to it.
    if (ids.length === 1) f.matches.at(-1)!.started = at - 7 * MIN;
    const r = good(runDay(plan, FRC, f));
    const lunch = r.blocks.find((b) => b.id === 'lunch2')!;
    expect(lunch.start).toBeGreaterThan(at);
    expect(lunch.end - lunch.start).toBeGreaterThanOrEqual(60 * MIN);
    for (const m of r.playoffs.slice(ids.length)) expect(m.start).toBeGreaterThanOrEqual(lunch.end);
  });

  it('random plans: on time the day is the plan, and late nothing stands on anything else', () => {
    let seed = 7;
    const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 60; round += 1) {
      let plan = fern((p) => ({ ...p, teams: 24 + pick(5) * 6 }));
      for (let i = pick(4); i > 0; i -= 1) {
        const { id, plan: more } = addBlock(plan, 'break', 0);
        const day = pick(2);
        const place = [{ at: 'time', day, time: `${10 + pick(7)}:${10 + pick(5) * 10}` }, { at: 'match', number: 3 + pick(50) }, { at: 'dayEnd', day: 0 }][pick(3)] as DayPlan['blocks'][number]['place'];
        plan = { ...more, blocks: more.blocks.map((b) => (b.id === id ? { ...b, min: 5 + pick(6) * 5, place } : b)) };
      }
      const planned = solveDay(plan, FRC);
      if (planned.each === 0) continue;
      const f = facts(plan, 0, 0);
      const r = good(runDay(plan, FRC, f));
      expect(r.blocks, `round ${round}`).toEqual(planned.blocks);
      expect(newTimes(f, r)).toEqual([]);
      // Play goes on without a pause, some minutes late, up to a match of the day.
      const n = 1 + pick(planned.starts.length - 1);
      let t = -Infinity;
      f.matches.slice(0, n).forEach((m, i) => {
        t = Math.max(m.given + pick(25) * MIN, t + 7 * MIN);
        Object.assign(m, { started: t, over: i < n - 1 });
      });
      f.live.now = t;
      // Now and then a match was left out and still waits.
      if (n > 3 && pick(3) === 0) Object.assign(f.matches[pick(n - 2)]!, { started: null, over: false });
      const late = good(runDay(plan, FRC, f));
      clean(late, t, `round ${round}`);
      for (const b of late.blocks) if (b.kind === 'lunch' && b.start > t) expect(b.end - b.start).toBeGreaterThanOrEqual(60 * MIN);
    }
  }, 60_000);

  it('an evening that runs on past midnight keeps blocks and matches apart', () => {
    for (const [late, end] of [[135, 'dayEnd'], [135, 'time'], [150, 'dayEnd'], [165, 'time']] as const) {
      const plan = fern((p) => ({
        ...p,
        days: [{ ...p.days[0]!, first: '14:30', stop: '23:30' }, p.days[1]!],
        blocks: [...p.blocks, { id: 'photo', kind: 'own', title: 'Group photo', min: 30, place: end === 'dayEnd' ? { at: 'dayEnd', day: 0 } : { at: 'time', day: 0, time: '23:50' } }],
      }));
      const f = facts(plan, 0, 0);
      const day1 = f.matches.filter((m) => m.given < Date.parse('2026-11-15T00:00:00-08:00')).length;
      f.matches.slice(0, day1 - 12).forEach((m, i) => Object.assign(m, { started: m.given + late * MIN, over: i < day1 - 13 }));
      f.live.now = f.matches[day1 - 13]!.started!;
      const r = good(runDay(plan, FRC, f));
      expect(r.starts[day1 - 1]!).toBeGreaterThan(Date.parse('2026-11-15T00:00:00-08:00'));
      clean(r, f.live.now, `${late} minutes late, ${end}`);
      expect(r.starts).toHaveLength(f.matches.length);
    }
  });

  it('the end of a day waits for matches that go on behind a block that runs past midnight', () => {
    const own = (id: string, min: number, place: DayPlan['blocks'][number]['place']) => ({ id, kind: 'own' as const, title: id, min, place });
    const plan = fern((p) => ({
      ...p,
      days: [{ ...p.days[0]!, first: '14:30', stop: '23:30' }, p.days[1]!],
      blocks: [...p.blocks, own('Toast', 35, { at: 'time', day: 0, time: '23:20' }), own('Raffle', 40, { at: 'time', day: 0, time: '23:30' }), own('Photo', 30, { at: 'dayEnd', day: 0 })],
    }));
    const f = facts(plan, 0, 0);
    const day1 = f.matches.filter((m) => m.given < Date.parse('2026-11-15T00:00:00-08:00')).length;
    f.matches.slice(0, day1 - 12).forEach((m, i) => Object.assign(m, { started: m.given + 135 * MIN, over: i < day1 - 13 }));
    f.live.now = f.matches[day1 - 13]!.started!;
    const r = good(runDay(plan, FRC, f));
    const at = (id: string) => r.blocks.find((b) => b.id === id)!;
    expect(at('Raffle').end).toBeGreaterThan(Date.parse('2026-11-15T00:00:00-08:00'));
    expect(r.starts[day1 - 1]!).toBeGreaterThanOrEqual(at('Raffle').end);
    expect(at('Photo').start).toBeGreaterThan(r.starts[day1 - 1]!);
    clean(r, f.live.now);
  });

  it('with another schedule published, a lunch after a match of another day goes to its own day, and that is said', () => {
    const base = firstDayPlan(FRC, { startDate: '2026-11-14', endDate: '2026-11-15', teams: 24 });
    const plan: DayPlan = { ...base, blocks: base.blocks.map((b) => (b.id === 'lunch1' ? { ...b, place: { at: 'match', number: 35, day: 0 } } : b)) };
    expect(good(runDay(plan, FRC, facts(plan, 0, 0)))).toMatchObject({ problems: [] });
    // With 40 matches number 35 is on day 2, and with 16 there is none.
    for (const mostEach of [10, 4]) {
      const f = facts({ ...base, mostEach }, 0, 0);
      const r = good(runDay(plan, FRC, f));
      expect(r.blocks.filter((b) => b.kind === 'lunch').map((b) => [b.id, b.day]), String(mostEach)).toEqual([['lunch1', 0], ['lunch2', 1]]);
      expect(r.problems.map((p) => p.says)).toEqual(['Lunch on day 1 is at 12:00 now: match 35 is not on that day']);
      expect(r.settled!.blocks[0]!.place).toEqual({ at: 'time', day: 0, time: '12:00' });
      expect(good(runDay(r.settled!, FRC, f)).blocks).toEqual(r.blocks);
      expect(lateWays(plan, FRC, f)[0]!.run.blocks).toEqual(r.blocks);
    }
  });

  it('a move of less than a minute is not a new time', () => {
    const plan = fern();
    const f = facts(plan, 0, 0);
    const r = good(runDay(plan, FRC, f));
    // A break after a match gives starts at odd seconds.
    const odd = f.matches.map((m, i) => ({ ...m, given: m.given + 43_000, key: `q${i + 1}` }));
    const at = (ms: number) => newTimes({ ...f, matches: odd }, { ...r, expected: Object.fromEntries(odd.map((m) => [m.key, m.given + ms])) });
    expect([at(0), at(50_000)]).toEqual([[], []]);
    expect(at(MIN).length).toBe(odd.length);
    expect(at(MIN).every((c) => c.start % MIN === 0 && c.start >= c.was + MIN)).toBe(true);
  });

  it('reads the clock of the event a few times for a whole day, not for every match, so the ways never hold the page', () => {
    const plan = fern();
    const f = facts(plan, 31, 50);
    const asked = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts');
    try {
      // A zone that nothing asked for before: known answers are kept.
      runDay(plan, { ...FRC, timeZone: 'America/Tijuana' }, f);
      expect(asked.mock.calls.length).toBeGreaterThan(0);
      expect(asked.mock.calls.length).toBeLessThan(f.matches.length);
    } finally {
      asked.mockRestore();
    }
  });

  it('knows the day where the clocks change at midnight', () => {
    const s = { ...FRC, timeZone: 'America/Santiago' };
    // On September 6, 2026 the time from 0:00 to 1:00 does not exist there.
    const plan = firstDayPlan(s, { startDate: '2026-09-05', endDate: '2026-09-06', teams: 24 });
    const r = solveDay(plan, s);
    expect(r.each).toBeGreaterThan(0);
    expect(r.days.map((d) => d.matches > 0)).toEqual([true, true]);
    expect(r.starts.filter((t) => t < Date.parse('2026-09-06T04:00:00Z')).length).toBe(r.days[0]!.matches);
  });

  it('a plan saved with a shortest lunch still opens, without it', () => {
    const plan = fern();
    const old = { ...plan, least: { ...plan.least, lunchMin: 30 } };
    expect(readDayPlan(old, FRC)).toEqual({ ok: true, plan });
  });

  it('selection the next morning waits for the opening, and one that began in it ends the opening there', () => {
    const plan = fern((p) => ({ ...p, blocks: [...p.blocks, { id: 'open2', kind: 'ceremony', title: 'Opening', min: 30, place: { at: 'start', day: 1 } }] }));
    const f = facts(plan, 0, 0);
    f.matches.forEach((m) => Object.assign(m, { started: Math.min(m.given, Date.parse('2026-11-14T23:00:00-08:00')), over: true }));
    for (const [selection, time] of [['open', '08:20'], ['open', '08:40'], ['final', '08:40']] as const) {
      const now = Date.parse(`2026-11-15T${time}:00-08:00`);
      const r = good(runDay(plan, FRC, { ...f, live: { ...f.live, now, selection, ...(selection === 'final' ? { selectionEnd: now } : {}) } }));
      expect(r.blocks.find((b) => b.id === 'selection')!.day).toBe(1);
      clean(r, Infinity, `${selection} ${time}`);
    }
    // The last matches ran past midnight and selection has not begun in the morning: it follows the opening.
    f.matches.slice(-6).forEach((m, i) => (m.started = Date.parse('2026-11-15T00:10:00-08:00') + i * 7 * MIN));
    const r = good(runDay(plan, FRC, { ...f, live: { ...f.live, now: Date.parse('2026-11-15T08:20:00-08:00') } }));
    expect(say(r.blocks.find((b) => b.id === 'selection')!.start)).toBe('9:00');
    clean(r, Infinity, 'none');
  });

  it('no two blocks of one day plan ever stand on each other, over many seeded days', () => {
    const rand = seededRandom('day-blocks');
    const pick = (n: number) => randomInt(rand, n);
    const block = (id: string, place: DayPlan['blocks'][number]['place']) => ({ id, kind: 'ceremony' as const, title: id, min: 10 + pick(50), place });
    const bases = Array.from({ length: 6 }, (_, i) => {
      const plan = fern((p) => ({ ...p, selection: { ...p.selection!, day: i % 2 }, blocks: [...p.blocks, block('open1', { at: 'start', day: 0 }), block('open2', { at: 'start', day: 1 }), ...(i > 2 ? [block('talk', { at: 'qualEnd' }), block('noon', { at: 'time', day: 1, time: '10:30' })] : [])] }));
      return { plan, matches: facts(plan, 0, 0).matches };
    });
    const morning = Date.parse('2026-11-15T07:00:00-08:00');
    for (let round = 0; round < 300; round += 1) {
      const { plan, matches } = bases[pick(bases.length)]!;
      const over = pick(2) === 0;
      const played = over ? matches.length : pick(matches.length);
      const late = pick(360) * MIN;
      const done = matches.map((m, i) => (i < played ? { ...m, started: Math.min(m.given + late, morning - (matches.length - i) * MIN), over: true } : m));
      const now = over ? morning + pick(6 * 60) * MIN : played ? done[played - 1]!.started! + pick(30) * MIN : done[0]!.given - 60 * MIN;
      const selection = over ? (['none', 'open', 'final'] as const)[pick(3)]! : 'none';
      const r = good(runDay(plan, FRC, { matches: done, live: { now, selection, ...(selection === 'final' ? { selectionEnd: now } : {}), played: {}, decided: false } }));
      clean(r, Infinity, `round ${round}, ${selection} at ${say(now)}`);
    }
  });

  it('once every match is played, the day end says how late it is', () => {
    const plan = fern();
    const f = facts(plan, 80, 20);
    expect(good(runDay(plan, FRC, f)).lateMin).toBeGreaterThanOrEqual(19);
  });
});

// Another page can publish the schedule with shorter gaps than the plan's own: its default is 5 minutes a field.
describe.each([
  ['one field and 24 teams', 'ftc-2026-27-biobuzz', 2, ['1'], 24],
  ['FRC with 2 fields and 40 teams', 'frc-2026-rebuilt', 3, ['1', '2'], 40],
])('a published schedule with its own gaps: %s', (_, pack, teamsPerSide, fieldIds, count) => {
  const s = daySeason(loadPack(pack), { sideIds: ['red', 'blue'], teamsPerSide }, { fields: fieldIds.map((fieldId) => ({ fieldId })), timeZone: TZ });
  const plan = firstDayPlan(s, { startDate: '2026-11-14', endDate: '2026-11-14', teams: count });
  const first = Date.parse('2026-11-14T09:00:00-08:00');
  const each = teamsPerSide * 2;
  const given = (n: number): number => first + ((n * 5) / fieldIds.length) * MIN;
  const published = (late: number): DayFacts => {
    const matches = Array.from({ length: 30 }, (_, i) => ({ key: `q${i + 1}`, number: i + 1, fieldId: fieldIds[i % fieldIds.length]!, teams: Array.from({ length: each }, (_, t) => String((i * each + t) % count)), given: Math.floor(given(i)), started: i < 6 ? given(i) + (i === 5 ? late * MIN : 0) : null, over: i < 5, loaded: false }));
    return { matches, live: { now: matches[5]!.started!, selection: 'none', played: {}, decided: false } };
  };

  it('offers no new times while play is on time', () => {
    const f = published(0);
    expect(newTimes(f, good(runDay(plan, s, f)))).toEqual([]);
  });

  it('still offers later times on a late day, and never more than the delay', () => {
    const f = published(20);
    const times = newTimes(f, good(runDay(plan, s, f)));
    expect(times.length).toBeGreaterThan(10);
    expect(times.every((t) => t.start > t.was && t.start - t.was <= 21 * MIN)).toBe(true);
  });
});

describe('new times after they are published (L22)', () => {
  it('stay: two fields do not count as late again at once', () => {
    const two = daySeason(loadPack('frc-2026-rebuilt'), { sideIds: ['red', 'blue'], teamsPerSide: 3 }, { fields: [{ fieldId: '1' }, { fieldId: '2' }], timeZone: TZ });
    const plan = firstDayPlan(two, { startDate: '2026-11-14', endDate: '2026-11-15', teams: 30 });
    const { starts } = solveDay(plan, two);
    const matches = starts.map((given, i) => ({ key: `q${i + 1}`, number: i + 1, fieldId: String((i % 2) + 1), teams: Array.from({ length: 6 }, (_, k) => String((i * 6 + k) % 30)), given, started: i === 0 ? given + 47 * MIN : null, over: false, loaded: false }));
    const f: DayFacts = { matches, live: { now: matches[0]!.started!, selection: 'none', played: {}, decided: false } };
    const way = stableRun(plan, two, f, good(runDay(plan, two, f)));
    const times = new Map(newTimes(f, way).map((c) => [c.matchKey, c.start]));
    const told = { ...f, matches: f.matches.map((m) => ({ ...m, given: times.get(m.key) ?? m.given })) };
    const after = good(runDay(plan, two, told));
    expect([after.lateMin, newTimes(told, after)]).toEqual([0, []]);
  });
});
