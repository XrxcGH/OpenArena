/**
 * Works out the day plan: the largest number of qualification matches, the
 * same for each team, that still lets every day end on time with everything
 * else in it.
 *
 * The day runs forward. First the latest time qualification may end: the end
 * from which selection, lunch, playoffs and awards still finish on time. The
 * schedule maker (schedule-fit.ts) then fills the days up to that time. It is
 * never given the stop time itself: with a tight rest it spreads matches over
 * spare time, and would use the time the playoffs need.
 */

import type { ScheduleDay } from '../schedule.js';
import { blockSec, breakContentSec, dayFormat, funCount, funInLunchSec, officialBreaks, playoffName, playoffTimes, playoffsLongerSec, plannedPlayoffs, selectionSec, setFunCount, cutFun, type DayBlock, type DayPlace, type DayPlan, type DaySeason, type FunWho, type PlayoffLive, type PlayoffTime } from './day-plan.js';
import { Clock, MOST_MATCHES_PER_TEAM, planScheduleFit } from './schedule-fit.js';

const MIN = 60_000;

export interface Span {
  from: number;
  to: number;
}

/** One line of the day: a block, a stretch of qualification, selection, the playoffs, or the closing awards. */
export interface TimedBlock {
  id: string;
  kind: DayBlock['kind'] | 'doors' | 'qualification' | 'selection' | 'playoffs' | 'awards';
  title: string;
  day: number;
  start: number;
  end: number;
  /** At a clock time the host chose. */
  fixed?: boolean;
  /** The block it stands in: a lunch, or the playoffs. */
  inside?: string;
  /** The first and last match number of a qualification stretch. */
  matches?: [number, number];
  /** Its place is gone, so it went to the end of qualification. */
  moved?: boolean;
}

export interface DayEnd {
  /** The last thing ends; null when nothing is on that day. */
  ends: number | null;
  stop: number;
  matches: number;
  /** Whole minutes left before the stop. Negative: past it. */
  roomMin: number;
}

export interface DayProblem {
  level: 'red' | 'amber';
  says: string;
}

export interface DayResult {
  /** 0 when not even one match each fits. */
  each: number;
  matches: number;
  surrogates: number;
  /** Start of every qualification match, in ms. */
  starts: number[];
  blocks: TimedBlock[];
  playoffs: PlayoffTime[];
  days: DayEnd[];
  /** The last day's end without the last final, as planned, and when everything goes long. */
  finish: { short: number; planned: number; long: number } | null;
  keepFreeMin: number;
  problems: DayProblem[];
  /** The days as the schedule maker takes them. */
  fitDays: ScheduleDay[];
}

/** The plan with its clock read once. */
export interface DayContext {
  plan: DayPlan;
  s: DaySeason;
  clock: Clock;
  first: number[];
  stop: number[];
  doors: Array<number | null>;
  closes: Array<number | null>;
  /** When each day's date begins. */
  dates: number[];
  /** From a match start until its field is free. */
  busyMs: number;
  /** The blocks at a clock time, by day, in order. */
  fixed: Array<Array<{ block: DayBlock } & Span>>;
}

/** The first instant of a date. In some places the clocks change at midnight, and the day begins at one. */
const dateFrom = (clock: Clock, date: string): number => {
  for (const time of ['00:00', '01:00']) {
    const r = clock.read(`${date}T${time}`, date);
    if ('ms' in r) return r.ms;
  }
  return NaN;
};

/** `extraMin`: minutes added to a day's stop, for asking what more time would give. */
export function dayContext(plan: DayPlan, s: DaySeason, extraMin: readonly number[] = []): DayContext | { problem: string } {
  const clock = new Clock(s.timeZone);
  let problem: string | null = null;
  const at = (day: number, time: string): number => {
    const r = clock.read(`${plan.days[day]!.date}T${time}`, `Day ${day + 1}: ${time}`);
    if ('ms' in r) return r.ms;
    problem ??= r.problem;
    return NaN;
  };
  const c: DayContext = {
    plan,
    s,
    clock,
    first: plan.days.map((d, i) => at(i, d.first)),
    stop: plan.days.map((d, i) => at(i, d.stop) + (extraMin[i] ?? 0) * MIN),
    doors: plan.days.map((d, i) => (d.doors ? at(i, d.doors) : null)),
    closes: plan.days.map((d, i) => (d.closes ? at(i, d.closes) : null)),
    dates: plan.days.map((d) => dateFrom(clock, d.date)),
    busyMs: Math.min(s.matchSec + s.resetSec, plan.cycleSec) * 1000,
    fixed: plan.days.map(() => []),
  };
  for (const block of plan.blocks) {
    if (block.place.at !== 'time') continue;
    const from = at(block.place.day, block.place.time);
    c.fixed[block.place.day]!.push({ block, from, to: from + blockSec(plan, block, s) * 1000 });
  }
  for (const list of c.fixed) {
    list.sort((a, b) => a.from - b.from);
    // Two blocks at the same clock time: the second follows the first.
    for (let i = 1; i < list.length; i += 1) {
      const late = list[i - 1]!.to - list[i]!.from;
      if (late > 0) Object.assign(list[i]!, { from: list[i]!.from + late, to: list[i]!.to + late });
    }
  }
  return problem ? { problem } : c;
}

/** The last day with qualification matches: selection's day, else the last. */
export const qualDay = (plan: DayPlan): number => plan.selection?.day ?? plan.days.length - 1;

const at = (plan: DayPlan, where: DayPlace['at'], day?: number): DayBlock[] => plan.blocks.filter((b) => b.place.at === where && (day === undefined || ('day' in b.place && b.place.day === day)));
const sumMs = (c: DayContext, blocks: readonly DayBlock[]): number => blocks.reduce((sum, b) => sum + blockSec(c.plan, b, c.s) * 1000, 0);

export interface AfterLive extends PlayoffLive {
  selection: 'none' | 'open' | 'final';
  /** When the selection ended. */
  selectionEnd?: number;
}

export interface After {
  blocks: TimedBlock[];
  playoffs: PlayoffTime[];
  /** When the last thing ends, by day. */
  ends: Map<number, number>;
}

/**
 * Runs everything after the last qualification match forward from when its
 * field is clear. `spans` are the blocks at clock times that are still to
 * come. `extra` are blocks whose match is gone, which go first.
 */
export function runAfter(c: DayContext, from: number, hasMatches: boolean, spans: ReadonlyArray<readonly Span[]>, extra: readonly DayBlock[] = [], live?: AfterLive): After {
  const { plan, s } = c;
  const blocks: TimedBlock[] = [];
  const ends = new Map<number, number>();
  let day = qualDay(plan);
  let t = from;
  const free = (start: number, ms: number): number => {
    let to = start;
    for (const b of spans[day] ?? []) if (to + ms > b.from && to < b.to) to = b.to;
    return to;
  };
  const put = (id: string, kind: TimedBlock['kind'], title: string, ms: number, more: Partial<TimedBlock> = {}, notBefore = -Infinity) => {
    const start = free(Math.max(t, notBefore), ms);
    t = start + ms;
    blocks.push({ id, kind, title, day, start, end: t, ...more });
    if (kind !== 'packUp') ends.set(day, Math.max(ends.get(day) ?? -Infinity, t));
  };
  const putBlock = (b: DayBlock, more: Partial<TimedBlock> = {}) => {
    put(b.id, b.kind, b.title, blockSec(plan, b, s) * 1000, more);
    if (b.kind === 'lunch') putInside(c, blocks, b, blocks[blocks.length - 1]!.start, day);
  };
  for (const b of extra) putBlock(b, { moved: true });
  for (const b of at(plan, 'qualEnd')) putBlock(b);
  const time = (d: number, value: string | null): number => {
    const r = value ? c.clock.read(`${plan.days[d]!.date}T${value}`, '') : null;
    return r && 'ms' in r ? r.ms : -Infinity;
  };
  const sel = plan.selection;
  const format = dayFormat(plan, s);
  let playoffs: PlayoffTime[] = [];
  if (sel && plan.playoffs && format) {
    if (hasMatches) t += sel.beforeMin * MIN;
    put('selection', 'selection', 'Alliance selection', selectionSec(format.alliances, sel.pickSec, s.event?.breakSec) * 1000, sel.at ? { fixed: true } : {}, Math.max(time(day, sel.at), live?.selection === 'none' ? live.now : -Infinity));
    const last = blocks[blocks.length - 1]!;
    if (live && live.selection !== 'none') {
      // It started earlier than worked out, or it runs on.
      last.start = Math.min(last.start, live.selectionEnd ?? live.now);
      last.end = t = live.selection === 'open' ? Math.max(t, live.now) : (live.selectionEnd ?? Math.min(t, live.now));
      ends.set(day, t);
    }
    const between = at(plan, 'selection');
    for (const b of between) putBlock(b);
    const sameDay = plan.playoffs.day === day;
    if (sameDay && between.length === 0) t += sel.gapMin * MIN;
    for (const b of at(plan, 'dayEnd', day)) if (!sameDay) putBlock(b);
    if (!sameDay) {
      day = plan.playoffs.day;
      t = c.first[day]!;
    }
    playoffs = playoffTimes(plan, s, Math.max(t, time(day, plan.playoffs.at)), spans[day], live);
    if (playoffs.length > 0) {
      const over = playoffs[playoffs.length - 1]!.over;
      t = Math.max(t, over);
      blocks.push({ id: 'playoffs', kind: 'playoffs', title: 'Playoffs', day, start: playoffs[0]!.start, end: over, ...(plan.playoffs.at ? { fixed: true } : {}) });
      ends.set(day, Math.max(ends.get(day) ?? -Infinity, over));
      for (const m of playoffs) {
        let inside = m.breakFrom ?? m.start;
        for (const b of plan.blocks.filter((x) => x.place.at === 'playoff' && x.place.before === m.id)) {
          const end = inside + blockSec(plan, b, s) * 1000;
          blocks.push({ id: b.id, kind: b.kind, title: b.title, day, start: inside, end, inside: 'playoffs' });
          inside = end;
        }
      }
    }
  }
  for (const b of at(plan, 'dayEnd', day)) putBlock(b);
  const last = at(plan, 'end');
  for (const b of last) if (b.kind !== 'packUp') putBlock(b);
  // Awards before a final that is not needed join the end.
  const closing = plan.awards.filter((a) => a.before === null || !playoffs.some((m) => m.id === a.before));
  if (closing.length > 0) put('awards', 'awards', plan.playoffs ? 'Closing awards' : 'Awards', closing.reduce((sum, a) => sum + a.min * MIN, 0), plan.awardsAt ? { fixed: true } : {}, time(day, plan.awardsAt));
  for (const b of last) if (b.kind === 'packUp') putBlock(b);
  return { blocks, playoffs, ends };
}

/** The fun matches inside a lunch, from its start: the crew's own break stays in one piece after them. */
export function putInside(c: DayContext, blocks: TimedBlock[], lunch: DayBlock, start: number, day: number): void {
  let t = start;
  for (const b of c.plan.blocks) {
    if (b.place.at !== 'lunch' || b.place.block !== lunch.id) continue;
    const end = t + blockSec(c.plan, b, c.s) * 1000;
    blocks.push({ id: b.id, kind: b.kind, title: b.title, day, start: t, end, inside: lunch.id });
    t = end;
  }
}

/** Whole minutes from the end to the stop, both as people read them. */
const roomMin = (stop: number, end: number): number => Math.round(stop / MIN) - Math.round(end / MIN);

interface Layout {
  starts: number[];
  surrogates: number;
  after: After;
  added: TimedBlock[];
  fitDays: ScheduleDay[];
}

function solveKeeping(c: DayContext, keepMin: number): { each: number; layout: Layout | null } {
  const { plan, s } = c;
  const last = qualDay(plan);
  const keep = keepMin * MIN;
  const onTime = (a: After): boolean => [...a.ends].every(([day, end]) => roomMin(c.stop[day]!, end) >= keepMin);
  const nothing = { each: 0, layout: null };
  // The latest end of qualification that everything after it can follow.
  const atEnd = at(plan, 'match');
  let endBy: number | null = null;
  const canEnd = (t: number): boolean => onTime(runAfter(c, t, true, c.fixed));
  let low = c.first[last]! + c.busyMs;
  if (canEnd(low)) {
    let high = c.stop[last]! - keep;
    if (high >= low) {
      if (!canEnd(high))
        while (high - low > 1000) {
          const mid = (low + high) / 2;
          if (canEnd(mid)) low = mid;
          else high = mid;
        }
      else low = high;
      endBy = low;
    }
  }
  if (endBy === null && !onTime(runAfter(c, c.first[last]!, false, c.fixed))) return nothing;

  const days: Array<{ day: number; endBy: number }> = [];
  for (let day = 0; day <= last; day += 1) {
    const end = day === last ? endBy : c.stop[day]! - keep - sumMs(c, at(plan, 'dayEnd', day));
    if (end !== null && end >= c.first[day]! + c.busyMs) days.push({ day, endBy: end });
  }
  if (days.length === 0) return nothing;
  // Breaks as the schedule maker takes them: inside the day, and none over another.
  const fitDays = (added: readonly TimedBlock[]): ScheduleDay[] =>
    days.map(({ day, endBy: end }) => {
      const spans = [...c.fixed[day]!.map((f) => ({ from: f.from, to: f.to, lunch: f.block.kind === 'lunch', label: f.block.title })), ...added.filter((b) => b.day === day).map((b) => ({ from: b.start, to: b.end, lunch: false, label: b.title }))]
        .filter((b) => b.to > c.first[day]! && b.from < end)
        .sort((a, b) => a.from - b.from);
      return { firstMatchAt: c.clock.write(c.first[day]!), endBy: c.clock.write(end), breaks: spans.map((b) => ({ kind: b.lunch ? 'lunch' : 'break', label: b.label, startsAt: c.clock.write(b.from), endsAt: c.clock.write(b.to) })) };
    });
  const teams = Array.from({ length: plan.teams }, (_, i) => String(i + 1));
  const fit = (list: ScheduleDay[], most: number) =>
    planScheduleFit({ level: 'qualification', teams, days: list, fieldIds: s.fieldIds, cycleTimeSec: plan.cycleSec, matchSec: s.matchSec, resetSec: s.resetSec, turnaroundMin: plan.restMin, maxMatchesPerTeam: most, timeZone: s.timeZone, seed: 'plan' }, s.shape);

  const layout = (each: number, first?: ReturnType<typeof fit>): Layout | null => {
    let list = fitDays([]);
    let r = first ?? fit(list, each);
    const added: TimedBlock[] = [];
    const gone: DayBlock[] = [];
    if (!r.ok || r.plan.facts.matchesPerTeam < each) return null;
    for (const b of [...atEnd].sort((x, y) => numberOf(x) - numberOf(y))) {
      const starts = r.plan.timing.starts;
      if (numberOf(b) >= starts.length) {
        gone.push(b);
        continue;
      }
      let start = Date.parse(starts[numberOf(b) - 1]!) + c.busyMs;
      const day = dayAt(c, start);
      const ms = blockSec(plan, b, s) * 1000;
      for (const o of [...c.fixed[day]!, ...added.filter((x) => x.day === day).map((x) => ({ from: x.start, to: x.end }))].sort((x, y) => x.from - y.from)) if (start + ms > o.from && start < o.to) start = o.to;
      added.push({ id: b.id, kind: b.kind, title: b.title, day, start, end: start + ms });
      list = fitDays(added);
      r = fit(list, each);
      if (!r.ok || r.plan.facts.matchesPerTeam < each) return null;
    }
    const starts = r.plan.timing.starts.map((t) => Date.parse(t));
    const off = Math.max(...starts) + c.busyMs;
    const today = dayAt(c, off) === last;
    const after = runAfter(c, today ? off : c.first[last]!, today, c.fixed, gone);
    return onTime(after) ? { starts, surrogates: r.plan.facts.surrogates, after, added, fitDays: list } : null;
  };
  const most = fit(fitDays([]), plan.mostEach ?? MOST_MATCHES_PER_TEAM);
  if (!most.ok) return nothing;
  for (let each = most.plan.facts.matchesPerTeam; each >= 1; each -= 1) {
    const found = layout(each, each === most.plan.facts.matchesPerTeam ? most : undefined);
    if (found) return { each, layout: found };
  }
  return nothing;
}

const numberOf = (b: DayBlock): number => (b.place.at === 'match' ? b.place.number : 0);

/** The event day an instant is on: the last one that has begun. */
export function dayAt(c: DayContext, ms: number): number {
  let day = 0;
  while (day + 1 < c.plan.days.length && ms >= c.dates[day + 1]!) day += 1;
  return day;
}

/** Blocks before the first match, ending when it starts, and the doors. */
export function openingBlocks(c: DayContext): TimedBlock[] {
  return c.plan.days.flatMap((_, day) => {
    const list = at(c.plan, 'start', day);
    let t = c.first[day]! - sumMs(c, list);
    const out: TimedBlock[] = list.map((b) => {
      const start = t;
      t += blockSec(c.plan, b, c.s) * 1000;
      return { id: b.id, kind: b.kind, title: b.title, day, start, end: t };
    });
    const doors = c.doors[day];
    if (doors != null) out.unshift({ id: `doors${day + 1}`, kind: 'doors', title: 'Doors open', day, start: doors, end: Math.max(doors, out[0]?.start ?? c.first[day]!) });
    return out;
  });
}

/** Qualification as rows: one for each stretch between the blocks around it. */
export function qualificationBlocks(c: DayContext, starts: readonly number[], others: readonly TimedBlock[]): TimedBlock[] {
  const out: TimedBlock[] = [];
  const splits = others.filter((b) => !b.inside);
  starts.forEach((start, i) => {
    const day = dayAt(c, start);
    const prev = out[out.length - 1];
    if (prev && prev.day === day && !splits.some((b) => b.day === day && b.start >= prev.start && b.start < start)) {
      prev.end = Math.max(prev.end, start + c.busyMs);
      prev.matches = [prev.matches![0], i + 1];
    } else out.push({ id: `q${out.length + 1}`, kind: 'qualification', title: 'Qualification', day, start, end: start + c.busyMs, matches: [i + 1, i + 1] });
  });
  return out;
}

export const byTime = (a: TimedBlock, b: TimedBlock): number => a.day - b.day || a.start - b.start || Number(Boolean(a.inside)) - Number(Boolean(b.inside)) || a.end - b.end;

/** Every day's end, and the last day's three finish times. */
export function dayEnds(c: DayContext, starts: readonly number[], blocks: readonly TimedBlock[]): DayEnd[] {
  return c.plan.days.map((_, day) => {
    const list = blocks.filter((b) => b.day === day && b.kind !== 'packUp' && b.kind !== 'doors' && b.end > c.first[day]!);
    const ends = list.length > 0 ? Math.max(...list.map((b) => b.end)) : null;
    return { ends, stop: c.stop[day]!, matches: starts.filter((t) => dayAt(c, t) === day).length, roomMin: ends === null ? 0 : roomMin(c.stop[day]!, ends) };
  });
}

export function finishTimes(c: DayContext, playoffs: readonly PlayoffTime[], days: readonly DayEnd[]): DayResult['finish'] {
  const planned = days[days.length - 1]?.ends;
  if (planned == null) return null;
  const last = playoffs[playoffs.length - 1];
  const before = playoffs[playoffs.length - 2];
  return { planned, short: last?.ifNeeded && before ? planned - (last.over - before.over) : planned, long: planned + playoffsLongerSec(c.plan, c.s) * 1000 };
}

const lineNumber = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

function problemsOf(c: DayContext, r: Omit<DayResult, 'problems'>): DayProblem[] {
  const { plan, s } = c;
  const out: DayProblem[] = [];
  const say = (level: DayProblem['level'], says: string) => out.push({ level, says });
  const oClock = (ms: number) => c.clock.say(ms).replace(/ [AP]M$/, '');
  if (r.each === 0) say('red', 'Not one match each fits');
  const openings = openingBlocks(c);
  c.plan.days.forEach((_, day) => {
    const start = openings.find((b) => b.day === day && b.kind !== 'doors');
    if (start && c.doors[day] != null && start.start < c.doors[day]!) say('amber', `${start.title} on day ${day + 1} would start ${oClock(start.start)}, before the doors open`);
  });
  const lunches = plan.blocks.filter((b) => b.kind === 'lunch');
  for (const lunch of lunches) {
    const min = blockSec(plan, lunch, s) / 60;
    if (min > lunch.min) say('amber', `Lunch${lunches.length > 1 ? ` on day ${('day' in lunch.place ? lunch.place.day : qualDay(plan)) + 1}` : ''} takes ${min} minutes, was ${lunch.min}. Tell the food people`);
  }
  if (r.each === 0) return out;
  const last = r.days.length - 1;
  if (r.finish && c.closes[last] != null && r.finish.long > c.closes[last]!) say('amber', `Day ${last + 1} could end ${oClock(r.finish.long)}. The building closes ${oClock(c.closes[last]!)}`);
  const format = dayFormat(plan, s);
  if (format)
    for (const [id, min] of Object.entries(officialBreaks(format))) {
      const have = plan.playoffs!.breaks[id] ?? 0;
      if (have < min) say('amber', `The break before ${playoffName(format, id).toLowerCase()} is ${have} minutes. Official ${min}`);
    }
  if (plan.keepFreeMin === null)
    r.days.forEach((d, day) => {
      if (d.ends !== null && d.roomMin < 5) say('amber', `Only ${lineNumber(Math.max(0, d.roomMin), 'minute', 'minutes')} for delays on day ${day + 1}`);
    });
  for (const b of r.blocks) if (b.moved) say('amber', `${b.title}: that match is gone, so it goes after the last one`);
  return out;
}

/** The plan worked out. Quick enough to run on every change: it deals no teams. */
export function solveDay(plan: DayPlan, s: DaySeason, extraMin: readonly number[] = []): DayResult {
  const c = dayContext(plan, s, extraMin);
  if ('problem' in c) return { each: 0, matches: 0, surrogates: 0, starts: [], blocks: [], playoffs: [], days: plan.days.map(() => ({ ends: null, stop: NaN, matches: 0, roomMin: 0 })), finish: null, keepFreeMin: 0, problems: [{ level: 'red', says: c.problem }], fitDays: [] };
  // Ten minutes a day held back, when that costs nobody a match.
  let keep = plan.keepFreeMin ?? 10;
  let found = solveKeeping(c, keep);
  if (plan.keepFreeMin === null) {
    const all = solveKeeping(c, 0);
    if (all.each > found.each) [found, keep] = [all, 0];
  }
  const { each, layout } = found;
  const around: TimedBlock[] = [...openingBlocks(c)];
  c.fixed.forEach((list, day) => {
    for (const f of list) {
      around.push({ id: f.block.id, kind: f.block.kind, title: f.block.title, day, start: f.from, end: f.to, fixed: true });
      if (f.block.kind === 'lunch') putInside(c, around, f.block, f.from, day);
    }
  });
  if (layout) {
    around.push(...layout.added, ...layout.after.blocks);
    for (let day = 0; day < qualDay(plan); day += 1) {
      let t = Math.max(c.first[day]!, ...layout.starts.filter((x) => dayAt(c, x) === day).map((x) => x + c.busyMs));
      for (const b of at(plan, 'dayEnd', day)) {
        const ms = blockSec(plan, b, s) * 1000;
        for (const f of [...c.fixed[day]!, ...layout.added.filter((x) => x.day === day).map((x) => ({ from: x.start, to: x.end }))].sort((x, y) => x.from - y.from)) if (t + ms > f.from && t < f.to) t = f.to;
        around.push({ id: b.id, kind: b.kind, title: b.title, day, start: t, end: t + ms });
        t += ms;
      }
    }
  }
  const starts = layout?.starts ?? [];
  const blocks = [...around, ...qualificationBlocks(c, starts, around)].sort(byTime);
  const days = layout ? dayEnds(c, starts, blocks) : c.stop.map((stop) => ({ ends: null, stop, matches: 0, roomMin: 0 }));
  const playoffs = layout?.after.playoffs ?? [];
  const r = { each, matches: starts.length, surrogates: layout?.surrogates ?? 0, starts, blocks, playoffs, days, finish: layout ? finishTimes(c, playoffs, days) : null, keepFreeMin: keep, fitDays: layout?.fitDays ?? [] };
  return { ...r, problems: problemsOf(c, r) };
}

// ---------------------------------------------------------------------------
// When it does not fit
// ---------------------------------------------------------------------------

/** More than this is not a fix anybody wants. */
const MOST_MISSING_MIN = 600;

/** The fewest minutes added to one day's stop that give `each` matches, or null. */
export function missingMinutes(plan: DayPlan, s: DaySeason, each: number, day: number): number | null {
  const enough = (min: number): boolean => solveDay({ ...plan, mostEach: each, keepFreeMin: plan.keepFreeMin ?? 0 }, s, plan.days.map((_, i) => (i === day ? min : 0))).each >= each;
  let high = MOST_MISSING_MIN;
  // Not past midnight.
  const [h, m] = plan.days[day]!.stop.split(':').map(Number);
  high = Math.min(high, 24 * 60 - 1 - (h! * 60 + m!));
  if (high <= 0 || !enough(high)) return null;
  let low = 0;
  while (high - low > 1) {
    const mid = Math.floor((low + high) / 2);
    if (enough(mid)) high = mid;
    else low = mid;
  }
  return high;
}

export const addMinutes = (time: string, min: number): string => {
  const [h, m] = time.split(':').map(Number);
  const all = Math.min(24 * 60 - 1, Math.max(0, h! * 60 + m! + min));
  return `${String(Math.floor(all / 60)).padStart(2, '0')}:${String(all % 60).padStart(2, '0')}`;
};

export interface DayFix {
  kind: 'lunch' | 'stop' | 'fun' | 'break' | 'less';
  title: string;
  line: string;
  plan: DayPlan;
  result: DayResult;
}

/** What is missing for `target` matches each, and up to three ways to get there. Each is worked out in full, so it gives what it says. */
export function dayFixes(plan: DayPlan, s: DaySeason, target: number): { missing: { day: number; min: number } | null; fixes: DayFix[] } {
  const now = solveDay(plan, s);
  const want = Math.max(1, target);
  if (now.each >= want) return { missing: null, fixes: [] };
  const fixes: DayFix[] = [];
  const offer = (kind: DayFix['kind'], title: string, line: string, next: DayPlan): boolean => {
    const result = solveDay(next, s);
    if (result.each >= want) fixes.push({ kind, title, line, plan: next, result });
    return result.each >= want;
  };
  const fun = funCount(plan, 'robots') + funCount(plan, 'people');
  const outside = plan.blocks.some((b) => b.fun && b.place.at !== 'lunch');
  if (fun > 0 && outside && plan.funInLunch) {
    const next = (['people', 'robots'] as FunWho[]).reduce((p, who) => setFunCount(p, s, who, funCount(plan, who)), { ...plan, blocks: plan.blocks.filter((b) => !b.fun) });
    const longest = Math.max(0, ...next.blocks.filter((b) => b.kind === 'lunch' && funInLunchSec(next, b.id, s) > 0).map((b) => blockSec(next, b, s) / 60));
    offer('lunch', 'Put the fun matches in lunch', `The crew keeps ${plan.crewLunchMin} minutes${longest > 0 ? `. The longest lunch is ${longest}` : ''}`, next);
  }
  const missing = plan.days
    .map((_, day) => ({ day, min: missingMinutes(plan, s, want, day) }))
    .filter((m): m is { day: number; min: number } => m.min !== null)
    .reduce<{ day: number; min: number } | null>((best, m) => (best && best.min <= m.min ? best : m), null);
  if (missing) {
    const stop = addMinutes(plan.days[missing.day]!.stop, missing.min);
    offer('stop', `End day ${missing.day + 1} at ${sayTime(stop)}`, `The stop is ${lineNumber(missing.min, 'minute', 'minutes')} later`, { ...plan, days: plan.days.map((d, i) => (i === missing.day ? { ...d, stop } : d)) });
  }
  let next = plan;
  for (let out = 1; out <= fun; out += 1) {
    next = cutFun(next, [...next.blocks].reverse().find((b) => b.fun && b.place.at !== 'lunch')?.id ?? [...next.blocks].reverse().find((b) => b.fun)!.id);
    if (offer('fun', `Take out ${lineNumber(out, 'fun match', 'fun matches')}`, fun - out === 0 ? 'No fun matches stay' : `${fun - out} ${fun - out === 1 ? 'stays' : 'stay'}`, next)) break;
  }
  if (fixes.length < 3) {
    const breaks = { ...plan, blocks: plan.blocks.filter((b) => b.kind !== 'break') };
    if (breaks.blocks.length < plan.blocks.length) offer('break', 'Take out the breaks', 'Lunch and the playoff breaks stay', breaks);
  }
  if (fixes.length < 3) {
    const lunches = { ...plan, blocks: plan.blocks.map((b) => (b.kind === 'lunch' && b.min > 45 ? { ...b, min: 45 } : b)) };
    if (lunches.blocks.some((b, i) => b !== plan.blocks[i])) offer('break', 'Lunch of 45 minutes', 'Every day', lunches);
  }
  if (now.each > 0 && fixes.length < 3) fixes.push({ kind: 'less', title: `Keep ${now.each} each`, line: 'Nothing else changes', plan, result: now });
  return { missing, fixes: fixes.slice(0, 3) };
}

/** "17:47" as "5:47". */
export function sayTime(time: string): string {
  const [h, m] = time.split(':').map(Number);
  return `${h! % 12 || 12}:${String(m).padStart(2, '0')}`;
}

// ---------------------------------------------------------------------------
// Places
// ---------------------------------------------------------------------------

export interface PlaceChoice {
  place: DayPlace;
  label: string;
  /** Why it cannot go there, or null. */
  why: string | null;
  result: DayResult | null;
}

/** Every place a block may go, best first, each worked out in full. Fun matches in the rows after them when lunch is left alone. */
export function placesFor(plan: DayPlan, s: DaySeason, id: string): PlaceChoice[] {
  const block = plan.blocks.find((b) => b.id === id);
  if (!block) return [];
  const format = dayFormat(plan, s);
  const places: Array<[DayPlace, string]> = [];
  const dayWord = (day: number) => (plan.days.length > 1 ? `, day ${day + 1}` : '');
  if (block.fun && plan.funInLunch) for (const l of plan.blocks.filter((b) => b.kind === 'lunch')) places.push([{ at: 'lunch', block: l.id }, `Lunch${dayWord('day' in l.place ? l.place.day : qualDay(plan))}`]);
  if (block.kind !== 'lunch' && !block.fun) plan.days.forEach((_, day) => places.push([{ at: 'start', day }, `Before the first match${dayWord(day)}`]));
  const lunchDay = 'day' in block.place ? block.place.day : qualDay(plan);
  // A lunch stays on its day: every day has its own.
  if (block.kind === 'lunch') for (const time of ['11:30', '12:00', '12:30', '13:00']) places.push([{ at: 'time', day: lunchDay, time }, `At ${sayTime(time)}${dayWord(lunchDay)}`]);
  if (block.kind === 'break' || block.kind === 'own') plan.days.forEach((_, day) => places.push([{ at: 'time', day, time: '15:00' }, `At 3:00${dayWord(day)}`]));
  if (block.kind !== 'lunch') plan.days.forEach((_, day) => (day < qualDay(plan) || !plan.playoffs ? places.push([{ at: 'dayEnd', day }, `End of day ${day + 1}`]) : undefined));
  if (plan.selection) {
    if (block.kind !== 'lunch') places.push([{ at: 'qualEnd' }, 'End of qualification']);
    if (block.kind !== 'lunch' || lunchDay === plan.selection.day) places.push([{ at: 'selection' }, 'After selection']);
  }
  if (format && plan.playoffs && block.kind !== 'lunch') for (const m of plannedPlayoffs(format).matches.slice(1)) if ((plan.playoffs.breaks[m.id] ?? 0) > 0) places.push([{ at: 'playoff', before: m.id }, `Before ${playoffName(format, m.id).toLowerCase()}`]);
  if (block.kind !== 'lunch') places.push([{ at: 'end' }, plan.playoffs ? 'After the finals' : 'At the end']);
  const choices = places.map(([place, label]): PlaceChoice => {
    const next = { ...plan, blocks: plan.blocks.map((b) => (b.id === id ? { ...b, place } : b)) };
    const result = solveDay(next, s);
    return result.each > 0 ? { place, label, why: null, result } : { place, label, why: 'Not one match each fits', result: null };
  });
  return choices.sort((a, b) => (b.result?.each ?? 0) - (a.result?.each ?? 0));
}

/** What a playoff break holds, in minutes, and how long it is. */
export function breakRow(plan: DayPlan, s: DaySeason, id: string): { min: number; content: number; takes: number } {
  const min = plan.playoffs?.breaks[id] ?? 0;
  const content = breakContentSec(plan, id, s) / 60;
  return { min, content, takes: Math.max(min, Math.ceil(content - 1e-6)) };
}
