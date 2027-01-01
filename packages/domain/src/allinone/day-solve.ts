/**
 * Works out the day plan: the largest number of qualification matches, the
 * same for each team, that still lets every day end on time with everything
 * else in it.
 *
 * The day runs forward. First the latest time qualification may end: the end
 * from which selection, lunch, playoffs and awards still finish on time. The
 * schedule maker (schedule-fit.ts) then gives each day its share and fills the
 * days up to that time. It is never given the stop time itself: with a tight rest it spreads matches over
 * spare time, and would use the time the playoffs need.
 */

import type { FitSplit, ScheduleDay, ScheduleFitInput } from '../schedule.js';
import { blockSec, breakContentSec, dayFormat, funCount, funInLunchSec, lunchesOnTheirDays, officialBreaks, playoffName, playoffTimes, planSettings, playoffsLongerSec, plannedPlayoffs, selectionSec, setFunCount, cutFun, type DayBlock, type DayPlace, type DayPlan, type DaySeason, type FunWho, type PlayoffLive, type PlayoffTime } from './day-plan.js';
import { Clock, MOST_MATCHES_PER_TEAM, planScheduleFit, type FitPlanResult } from './schedule-fit.js';
import { runSteps } from './schedule-gen.js';

const MIN = 60_000;

export interface Span {
  from: number;
  to: number;
  /** A break of one press: what was on before it stays where it was. */
  pressed?: true;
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
  /** Begun by a press at the desk, to the second. */
  pressed?: true;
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
  /** It says where a block went that could not stay where it was put. */
  moved?: true;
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
  /** Given to the schedule maker with them, when the plan had to keep one. */
  split?: FitSplit;
  /** The plan as worked out, when a lunch could not stay after its match, or its day was not in the plan yet. */
  settled?: DayPlan;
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

/** `extraMin`: minutes added to a day's stop, for asking what more time would give. `over`: when a start ended a block, by its id. */
export function dayContext(plan: DayPlan, s: DaySeason, extraMin: readonly number[] = [], over: Readonly<Record<string, number>> = {}): DayContext | { problem: string } {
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
    const from = block.pressed ?? at(block.place.day, block.place.time);
    c.fixed[block.place.day]!.push({ block, from, to: Math.min(from + blockSec(plan, block, s) * 1000, Math.max(from, over[block.id] ?? Infinity)) });
  }
  for (const list of c.fixed) {
    list.sort((a, b) => a.from - b.from);
    // Two blocks at the same clock time: the second follows the first. A break of one press is where it was pressed.
    for (let i = 1; i < list.length; i += 1) {
      const late = list[i - 1]!.to - list[i]!.from;
      if (late > 0 && list[i]!.block.pressed === undefined) Object.assign(list[i]!, { from: list[i]!.from + late, to: list[i]!.to + late });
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
 * come. `extra` are blocks whose match is gone, which go first. `onDay`: the
 * day it is, when it all goes on another one than planned.
 */
export function runAfter(c: DayContext, from: number, hasMatches: boolean, spans: ReadonlyArray<readonly Span[]>, extra: readonly DayBlock[] = [], live?: AfterLive, onDay = qualDay(c.plan)): After {
  const { plan, s } = c;
  const blocks: TimedBlock[] = [];
  const ends = new Map<number, number>();
  let day = onDay;
  let t = from;
  const free = (start: number, ms: number): number => {
    let to = start;
    for (const b of spans[day] ?? []) if ((b.pressed ? to >= b.from : to + ms > b.from) && to < b.to) to = b.to;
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
    put('selection', 'selection', 'Alliance selection', selectionSec(format.alliances, sel.pickSec, s.event?.breakSec) * 1000, sel.at ? { fixed: true } : {}, Math.max(day === sel.day ? time(day, sel.at) : -Infinity, live?.selection === 'none' ? live.now : -Infinity));
    const last = blocks[blocks.length - 1]!;
    if (live && live.selection !== 'none') {
      // It started earlier than worked out, or it runs on.
      const ms = last.end - last.start;
      last.start = Math.min(last.start, live.selectionEnd ?? live.now);
      last.end = t = live.selection === 'open' ? Math.max(last.start + ms, live.now) : (live.selectionEnd ?? Math.min(t, live.now));
      // A block that was held before it ended is not under it.
      for (const b of spans[day] ?? []) if (b.to > last.start && b.to <= last.end) last.start = b.to;
      ends.set(day, t);
      // What stood before it is over.
      for (const b of blocks) if (b !== last) [b.start, b.end] = [Math.min(b.start, last.start), Math.min(b.end, last.start)];
    }
    const between = at(plan, 'selection');
    for (const b of between) putBlock(b);
    // Selection a day early takes the playoffs along.
    const playoffDay = plan.playoffs.day - Math.max(0, sel.day - day);
    const sameDay = playoffDay <= day;
    if (sameDay && between.length === 0) t += sel.gapMin * MIN;
    for (const b of at(plan, 'dayEnd', day)) if (!sameDay) putBlock(b);
    if (!sameDay) {
      day = playoffDay;
      t = c.first[day]!;
    }
    playoffs = playoffTimes(plan, s, Math.max(t, day === plan.playoffs.day ? time(day, plan.playoffs.at) : -Infinity), spans[day], live);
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
  // The days between selection and the playoffs, and the ones after them, have end blocks of their own.
  for (let d = onDay + 1; d < plan.days.length; d += 1) if (d !== day) blocks.push(...endBlocks(c, d, c.first[d]!, spans[d] ?? []));
  return { blocks, playoffs, ends };
}

/** The blocks at the end of a day before selection's, one after the other, around what stands at a clock time. */
export function endBlocks(c: DayContext, day: number, from: number, spans: readonly Span[]): TimedBlock[] {
  let t = from;
  return at(c.plan, 'dayEnd', day).map((b) => {
    const ms = blockSec(c.plan, b, c.s) * 1000;
    for (const o of [...spans].sort((x, y) => x.from - y.from)) if (t + ms > o.from && t < o.to) t = o.to;
    const start = t;
    t += ms;
    return { id: b.id, kind: b.kind, title: b.title, day, start, end: t };
  });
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
  split?: FitSplit;
}

/** The latest time up to `high` for which `ok` holds, to the second. Null when it does not hold at `low`. */
function latest(low: number, high: number, ok: (t: number) => boolean): number | null {
  if (high < low || !ok(low)) return null;
  if (ok(high)) return high;
  let [good, bad] = [low, high];
  while (bad - good > 1000) {
    const mid = (good + bad) / 2;
    if (ok(mid)) good = mid;
    else bad = mid;
  }
  return good;
}

function* solveKeeping(c: DayContext, keepMin: number): Generator<void, { each: number; layout: Layout | null }> {
  const { plan, s } = c;
  const last = qualDay(plan);
  const keep = keepMin * MIN;
  const onTime = (a: After): boolean => [...a.ends].every(([day, end]) => roomMin(c.stop[day]!, end) >= keepMin);
  const nothing = { each: 0, layout: null };
  const atEnd = at(plan, 'match').sort((a, b) => numberOf(a) - numberOf(b));
  /** The latest ends of qualification that everything after it can follow, best first. `gone`: the blocks whose match is not played, which follow it too. */
  const lastEnds = (gone: readonly DayBlock[]): Array<number | null> => {
    const ends = (t: number): After => runAfter(c, t, true, c.fixed, gone);
    const low = c.first[last]! + c.busyMs;
    const end = latest(low, c.stop[last]! - keep, (t) => onTime(ends(t)));
    if (end === null) return onTime(runAfter(c, c.first[last]!, false, c.fixed, gone)) ? [null] : [];
    // Selection or playoffs at a clock time: the matches end before them when that costs nobody a match.
    const placed = (a: After): string => [plan.selection?.at ? a.blocks.find((b) => b.kind === 'selection')?.start : 0, plan.playoffs?.at ? a.playoffs[0]?.start : 0].join();
    const held = plan.selection?.at || plan.playoffs?.at ? latest(low, end, (t) => placed(ends(t)) === placed(ends(low))) : null;
    return held !== null && held < end ? [held, end] : [end];
  };
  const allEnds = lastEnds([]);
  if (allEnds.length === 0) return nothing;
  const endBy = allEnds[allEnds.length - 1]!;

  const early: Array<{ day: number; endBy: number }> = [];
  for (let day = 0; day < last; day += 1) {
    // Pack up may run past the stop.
    const inTime = (t: number): boolean => endBlocks(c, day, t, c.fixed[day]!).every((b) => b.kind === 'packUp' || roomMin(c.stop[day]!, b.end) >= keepMin);
    const end = latest(c.first[day]! + c.busyMs, c.stop[day]! - keep - sumMs(c, at(plan, 'dayEnd', day).filter((b) => b.kind !== 'packUp')), inTime);
    if (end !== null) early.push({ day, endBy: end });
  }
  const daysTo = (end: number | null) => (end === null ? early : [...early, { day: last, endBy: end }]);
  if (daysTo(endBy).length === 0) return nothing;
  // Breaks as the schedule maker takes them: inside the day, and none over another.
  const fitDays = (lastEnd: number | null, added: readonly TimedBlock[]): ScheduleDay[] =>
    daysTo(lastEnd).map(({ day, endBy: end }) => {
      const spans = [...c.fixed[day]!.map((f) => ({ from: f.from, to: f.to, lunch: f.block.kind === 'lunch', label: f.block.title })), ...added.filter((b) => b.day === day).map((b) => ({ from: b.start, to: b.end, lunch: false, label: b.title }))]
        .filter((b) => b.to > c.first[day]! && b.from < end)
        .sort((a, b) => a.from - b.from);
      return { firstMatchAt: c.clock.write(c.first[day]!), endBy: c.clock.write(end), breaks: spans.map((b) => ({ kind: b.lunch ? 'lunch' : 'break', label: b.label, startsAt: c.clock.write(b.from), endsAt: c.clock.write(b.to) })) };
    });
  const teams = Array.from({ length: plan.teams }, (_, i) => String(i + 1));
  /** Many ways to lay the days out come by the same one, so each is worked out once. */
  const fitted = new Map<string, FitPlanResult>();
  const fit = (list: ScheduleDay[], most: number, keep: Pick<ScheduleFitInput, 'split' | 'upTo'> = {}): FitPlanResult => {
    const key = JSON.stringify([list, most, keep]);
    const known = fitted.get(key);
    if (known) return known;
    const r = planScheduleFit({ ...keep, level: 'qualification', teams, days: list, fieldIds: s.fieldIds, cycleTimeSec: plan.cycleSec, matchSec: s.matchSec, resetSec: s.resetSec, turnaroundMin: plan.restMin, maxMatchesPerTeam: most, timeZone: s.timeZone, seed: 'plan' }, s.shape);
    fitted.set(key, r);
    return r;
  };
  /** The blocks after a match, right behind it, around what stands there. */
  const behind = (starts: readonly number[]): TimedBlock[] => {
    const added: TimedBlock[] = [];
    for (const b of atEnd.filter((x) => numberOf(x) < starts.length)) {
      let start = starts[numberOf(b) - 1]! + c.busyMs;
      const day = dayAt(c, start);
      const ms = blockSec(plan, b, s) * 1000;
      for (const o of [...c.fixed[day]!, ...added.filter((x) => x.day === day).map((x) => ({ from: x.start, to: x.end }))].sort((x, y) => x.from - y.from)) if (start + ms > o.from && start < o.to) start = o.to;
      added.push({ id: b.id, kind: b.kind, title: b.title, day, start, end: start + ms });
    }
    return added;
  };

  /** The days before the last one end in time too, with the blocks after their matches. Pack up may run past the stop. */
  const earlyInTime = (starts: readonly number[], added: readonly TimedBlock[]): boolean =>
    early.every(({ day }) => {
      const own = added.filter((b) => b.day === day);
      if (own.length === 0) return true;
      const off = Math.max(...starts.filter((t) => dayAt(c, t) === day).map((t) => t + c.busyMs));
      const spans = [...c.fixed[day]!, ...own.map((b) => ({ from: b.start, to: b.end }))];
      return [...own, ...endBlocks(c, day, off, spans)].every((b) => b.kind === 'packUp' || roomMin(c.stop[day]!, b.end) >= keepMin);
    });

  const layout = function* (each: number, lastEnd: number | null, gone: readonly DayBlock[]): Generator<void, Layout | null> {
    const splits = new Map<string, FitSplit>();
    /** Each block moves the matches behind it, and with them the match the next block follows. So again until all stand still. */
    const settle = function* (keep: Pick<ScheduleFitInput, 'split' | 'upTo'> = {}): Generator<void, Layout | null> {
      let added: TimedBlock[] = [];
      for (let round = 0; round < 2 * atEnd.length + 5; round += 1) {
        yield;
        const list = fitDays(lastEnd, added);
        const r = fit(list, each, keep);
        if (!r.ok || r.plan.facts.matchesPerTeam < each) return null;
        const starts = r.plan.timing.starts.map((t) => Date.parse(t));
        const next = behind(starts);
        const moved = next.findIndex((b, i) => b.start !== added[i]?.start);
        if (moved >= 0) {
          // The blocks behind that one wait: they go by the matches it moves.
          splits.set(JSON.stringify(r.plan.split), r.plan.split);
          added = next.slice(0, moved + 1);
          continue;
        }
        const off = Math.max(...starts) + c.busyMs;
        const today = dayAt(c, off) === last;
        // A block behind the last match but one can end after the last.
        const over = Math.max(off, ...added.filter((b) => b.day === last).map((b) => b.end));
        const after = runAfter(c, today ? over : c.first[last]!, today, c.fixed, gone);
        return onTime(after) && earlyInTime(starts, added) ? { starts, surrogates: r.plan.facts.surrogates, after, added, fitDays: list, ...(keep.split || keep.upTo ? { split: r.plan.split } : {}) } : null;
      }
      return null;
    };
    const found = yield* settle();
    if (found) return found;
    // A block can move the share of each day too, and that the block, for ever. Then one of those shares stays.
    for (const split of splits.values()) {
      const kept = yield* settle({ split });
      if (kept) return kept;
    }
    // Or a day ends right before the match of a block, or right after it: then the block takes no time from the matches there.
    const matches = Math.ceil((plan.teams * each) / s.perMatch);
    for (let days = 1; days < daysTo(lastEnd).length; days += 1)
      for (const upTo of new Set(atEnd.flatMap((b) => [numberOf(b) - 1, numberOf(b)]))) {
        const kept = upTo > 0 && upTo < matches ? yield* settle({ upTo: { days, matches: upTo } }) : null;
        if (kept) return kept;
      }
    // Or the waits that mix the teams took the time a block needs: then fewer of them, and at last none.
    for (const { perDay, pauseEvery } of splits.values())
      for (let every = pauseEvery; every > 0; ) {
        every = 2 * every < matches ? 2 * every : 0;
        const kept = yield* settle({ split: { perDay, pauseEvery: every } });
        if (kept) return kept;
      }
    return null;
  };
  const most = fit(fitDays(endBy, []), plan.mostEach ?? MOST_MATCHES_PER_TEAM);
  if (!most.ok) return nothing;
  for (let each = most.plan.facts.matchesPerTeam; each >= 1; each -= 1) {
    const gone = atEnd.filter((b) => numberOf(b) >= Math.ceil((plan.teams * each) / s.perMatch));
    for (const end of gone.length > 0 ? lastEnds(gone) : allEnds) {
      const found = yield* layout(each, end, gone);
      if (found) return { each, layout: found };
    }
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

/** Blocks before the first match, ending when it starts or before a block at a clock time there, and the doors. */
export function openingBlocks(c: DayContext): TimedBlock[] {
  return c.plan.days.flatMap((_, day) => {
    let t = c.first[day]!;
    const out: TimedBlock[] = [];
    for (const b of at(c.plan, 'start', day).reverse()) {
      const ms = blockSec(c.plan, b, c.s) * 1000;
      for (const f of [...c.fixed[day]!].reverse()) if (t > f.from && t - ms < f.to) t = f.from;
      out.unshift({ id: b.id, kind: b.kind, title: b.title, day, start: t - ms, end: t });
      t -= ms;
    }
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
  const say = (level: DayProblem['level'], says: string, moved?: true) => out.push({ level, says, ...(moved ? { moved } : {}) });
  const oClock = (ms: number) => c.clock.say(ms).replace(/ [AP]M$/, '');
  if (r.each === 0) say('red', 'Not one match each fits');
  const [start, end] = s.event?.dates ?? [];
  plan.days.forEach((d, day) => {
    if (start && end && (d.date < start || d.date > end)) say('amber', `Day ${day + 1} is ${d.date}, outside the event dates. Change them on the Event page${plan.days.length > planSettings(s).days! ? ', or choose fewer days in Questions' : ''}`);
  });
  const openings = openingBlocks(c);
  c.plan.days.forEach((_, day) => {
    const start = openings.find((b) => b.day === day && b.kind !== 'doors');
    if (start && c.doors[day] != null && start.start < c.doors[day]!) say('amber', `${start.title} on day ${day + 1} would start ${oClock(start.start)}, before the doors open`);
  });
  const lunches = plan.blocks.filter((b) => b.kind === 'lunch');
  for (const lunch of lunches) {
    const min = blockSec(plan, lunch, s) / 60;
    if (min > lunch.min) say('amber', `Lunch${lunches.length > 1 ? ` on day ${(r.blocks.find((b) => b.id === lunch.id)?.day ?? qualDay(plan)) + 1}` : ''} takes ${min} minutes, was ${lunch.min}. Tell the food people`);
  }
  /** Blocks at a clock time after the stop, by day. */
  const past = c.fixed.map((list, day) => list.filter((f) => f.block.kind !== 'packUp' && roomMin(c.stop[day]!, f.to) < 0));
  past.forEach((list, day) => {
    for (const f of list) say('amber', `${f.block.title} on day ${day + 1} ends ${oClock(f.to)}, after the stop at ${oClock(c.stop[day]!)}`);
  });
  if (r.each === 0) return out;
  const lastQ = qualDay(plan);
  const fitted = new Set(r.fitDays.map((d) => d.firstMatchAt.slice(0, 10)));
  r.days.forEach((d, day) => {
    if (d.matches > 0) return;
    const inUse = fitted.has(plan.days[day]!.date);
    const why =
      day > lastQ
        ? `alliance selection is on day ${lastQ + 1}`
        : inUse && r.matches < r.fitDays.length
          ? `there ${r.matches === 1 ? 'is 1 match' : `are ${r.matches} matches`} in all`
          : !inUse && day === lastQ && plan.selection
            ? 'selection, playoffs and awards need all of its time'
            : 'its times and blocks leave no room for one';
    say('amber', `Day ${day + 1} has no qualification matches: ${why}`);
  });
  r.days.forEach((d, day) => {
    if (d.ends !== null && d.roomMin < 0 && past[day]!.length === 0) say('amber', `Day ${day + 1} ends ${oClock(d.ends)}, after the stop at ${oClock(d.stop)}`);
  });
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
      if (d.ends !== null && d.roomMin >= 0 && d.roomMin < 5) say('amber', `Only ${lineNumber(d.roomMin, 'minute', 'minutes')} for delays on day ${day + 1}`);
    });
  for (const b of r.blocks) if (b.moved) say('amber', `${b.title}: that match is gone, so it goes after the last one`, true);
  return out;
}

/** What is said about a lunch that could not stay after its match. */
export const lunchMoved = (m: ReturnType<typeof lunchesOnTheirDays>['moved'][number]): DayProblem => ({ level: 'amber', moved: true, says: `${m.title} on day ${m.day + 1} is ${m.place.at === 'time' ? `at ${sayTime(m.place.time)}` : 'after selection'} now: match ${m.number} is not on that day` });

/** The plan worked out, with every lunch on its own day. Quick enough to run on every change: it deals no teams. The core runs the steps in slices instead. */
export function solveDay(plan: DayPlan, s: DaySeason, extraMin: readonly number[] = []): DayResult {
  return runSteps(solveDaySteps(plan, s, extraMin));
}

/** Works the plan out, stopping between tries so the caller can do other work: many blocks after a match can take seconds. */
export function* solveDaySteps(plan: DayPlan, s: DaySeason, extraMin: readonly number[] = []): Generator<void, DayResult> {
  let now = plan;
  const says: DayProblem[] = [];
  for (;;) {
    const r = yield* solvePlaced(now, s, extraMin);
    const on = r.each > 0 ? lunchesOnTheirDays(now, r.blocks) : { plan: now, moved: [] };
    now = on.plan;
    // Each round takes a lunch away from its match for good, so this ends.
    if (on.moved.length === 0) return { ...r, problems: [...says, ...r.problems], ...(now === plan ? {} : { settled: now }) };
    says.push(...on.moved.map(lunchMoved));
  }
}

function* solvePlaced(plan: DayPlan, s: DaySeason, extraMin: readonly number[]): Generator<void, DayResult> {
  const c = dayContext(plan, s, extraMin);
  if ('problem' in c) return { each: 0, matches: 0, surrogates: 0, starts: [], blocks: [], playoffs: [], days: plan.days.map(() => ({ ends: null, stop: NaN, matches: 0, roomMin: 0 })), finish: null, keepFreeMin: 0, problems: [{ level: 'red', says: c.problem }], fitDays: [] };
  // Ten minutes a day held back, when that costs nobody a match and no day its last one.
  let keep = plan.keepFreeMin ?? 10;
  let found = yield* solveKeeping(c, keep);
  if (plan.keepFreeMin === null) {
    const all = yield* solveKeeping(c, 0);
    const days = (l: Layout | null): number => new Set(l?.starts.map((t) => dayAt(c, t))).size;
    if (all.each > found.each || (all.each === found.each && days(all.layout) > days(found.layout))) [found, keep] = [all, 0];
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
    for (const b of layout.added) if (b.kind === 'lunch') putInside(c, around, plan.blocks.find((x) => x.id === b.id)!, b.start, b.day);
    for (let day = 0; day < qualDay(plan); day += 1) {
      const from = Math.max(c.first[day]!, ...layout.starts.filter((x) => dayAt(c, x) === day).map((x) => x + c.busyMs));
      around.push(...endBlocks(c, day, from, [...c.fixed[day]!, ...layout.added.filter((x) => x.day === day).map((x) => ({ from: x.start, to: x.end }))]));
    }
  }
  const starts = layout?.starts ?? [];
  const blocks = [...around, ...qualificationBlocks(c, starts, around)].sort(byTime);
  const days = layout ? dayEnds(c, starts, blocks) : c.stop.map((stop) => ({ ends: null, stop, matches: 0, roomMin: 0 }));
  const playoffs = layout?.after.playoffs ?? [];
  const r = { each, matches: starts.length, surrogates: layout?.surrogates ?? 0, starts, blocks, playoffs, days, finish: layout ? finishTimes(c, playoffs, days) : null, keepFreeMin: keep, fitDays: layout?.fitDays ?? [], ...(layout?.split ? { split: layout.split } : {}) };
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
  const solved = plan.blocks.some((b) => b.kind === 'lunch' && b.place.at === 'match') ? solveDay(plan, s).blocks : [];
  const dayOf = (b: DayBlock): number => ('day' in b.place && b.place.day !== undefined ? b.place.day : (solved.find((x) => x.id === b.id)?.day ?? qualDay(plan)));
  if (block.fun && plan.funInLunch) for (const l of plan.blocks.filter((b) => b.kind === 'lunch')) places.push([{ at: 'lunch', block: l.id }, `Lunch${dayWord(dayOf(l))}`]);
  if (block.kind !== 'lunch' && !block.fun) plan.days.forEach((_, day) => places.push([{ at: 'start', day }, `Before the first match${dayWord(day)}`]));
  const lunchDay = dayOf(block);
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
