/**
 * The day as it really goes. Once the schedule is published its matches stay:
 * this works out when each one will start now, and what a late day can give up.
 *
 * A late day never drops a qualification match. Fun matches go first. Then
 * breaks and awards get shorter, down to the host's own least times. Lunch
 * keeps its length. What is still missing is how much later the day ends.
 */

import { ulidTime } from '@openarena/event-log';
import type { OpenArenaState } from '../state.js';
import { emptyPlayoffs } from '../state.js';
import { blockSec, cutFun, dayFormat, lunchesOnTheirDays, playoffName, selectionSec, type DayBlock, type DayPlan, type DaySeason } from './day-plan.js';
import { byTime, dayAt, dayContext, dayEnds, endBlocks, finishTimes, lunchMoved, openingBlocks, putInside, qualDay, qualificationBlocks, runAfter, type AfterLive, type DayContext, type DayResult, type Span, type TimedBlock } from './day-solve.js';
import { bracketView } from './playoffs.js';

const MIN = 60_000;
/** Less than this is on time. */
export const LATE_FROM_MIN = 5;

/** A published qualification match, as the planner needs it. */
export interface DayMatch {
  key: string;
  number: number;
  fieldId: string;
  teams: string[];
  /** The start the teams were told. */
  given: number;
  /** When it really started, or null while it waits. */
  started: number | null;
  /** Its clock has ended. */
  over: boolean;
  /** On the field already: its time stays. */
  loaded: boolean;
}

export interface DayFacts {
  matches: DayMatch[];
  live: AfterLive;
  /** When a start ended a break of one press, by the id of its block. */
  over?: Record<string, number>;
}

/** What has happened so far, from the shared state. */
export function dayFacts(state: OpenArenaState, now: number): DayFacts {
  const waiting = new Set(['scheduled', 'loaded', 'replayPending']);
  const matches = state.matches.order.flatMap((key): DayMatch[] => {
    const r = state.matches.byKey[key]!;
    if (r.match.level !== 'qualification') return [];
    const started = r.startedAt && !waiting.has(r.state) ? Date.parse(r.startedAt) : null;
    return [{ key, number: r.match.number, fieldId: r.match.fieldId, teams: r.match.sides.flatMap((x) => x.teams), given: Date.parse(r.match.scheduledStart), started, over: started !== null && r.state !== 'running', loaded: r.state === 'loaded' }];
  });
  const playoffs = state.playoffs ?? emptyPlayoffs();
  const played: Record<string, number> = {};
  const given: Record<string, number> = {};
  for (const [key, series] of Object.entries(playoffs.bracket.matchSeries)) {
    const r = state.matches.byKey[key];
    const at = r?.startedAt;
    if (r && !at) given[series.seriesId] = Date.parse(r.match.scheduledStart);
    if (at) played[series.seriesId] = Math.max(played[series.seriesId] ?? 0, Date.parse(at));
  }
  const over = Object.fromEntries(Object.entries(state.schedule.day?.over ?? {}).map(([id, at]) => [id, Math.min(now, Date.parse(at))]));
  return { matches, over, live: { now, selection: playoffs.selection.status, ...(playoffs.selection.finalEventId ? { selectionEnd: ulidTime(playoffs.selection.finalEventId) } : {}), played, given, decided: bracketView(state)?.champion != null } };
}

/** The day of a published match by the time its teams were told, or null when there is no such match. */
export function matchDay(plan: DayPlan, s: DaySeason, facts: DayFacts, number: number): number | null {
  const c = dayContext(plan, s);
  const m = facts.matches.find((x) => x.number === number);
  return m && !('problem' in c) ? dayAt(c, m.given) : null;
}

export interface DayRun extends DayResult {
  /** When each match that waits will start, by match key. Never before the time its teams were told. */
  expected: Record<string, number>;
  /** How late play is now, in whole minutes. */
  lateMin: number;
  /** The day it is. */
  today: number;
}

/**
 * How much of a block must have been free of matches to count as held. A match
 * its teams were told for after the block shows that the event has moved on, so
 * a shorter pause is enough there than before a match that was due earlier.
 */
const HELD = { due: 0.75, next: 0.5 };

/** Another schedule than the plan's own can be published. A lunch after a match that is on another day there goes to its usual place. */
function publishedLunches(c: DayContext, facts: DayFacts): ReturnType<typeof lunchesOnTheirDays> {
  const { plan } = c;
  if (facts.matches.length === 0) return { plan, moved: [] };
  const falls = plan.blocks.flatMap(({ id, kind, place }) => {
    if (kind !== 'lunch') return [];
    if (place.at === 'match') {
      const m = facts.matches.find((x) => x.number === place.number);
      return [{ id, day: m ? dayAt(c, m.given) : qualDay(plan), moved: !m }];
    }
    const day = place.at === 'selection' ? plan.selection?.day : 'day' in place ? place.day : undefined;
    return day === undefined ? [] : [{ id, day }];
  });
  return lunchesOnTheirDays(plan, falls);
}

/** The published day from here on: played matches stay, the others start as soon as their given time, the field, the teams and the blocks allow. */
export function runDay(saved: DayPlan, s: DaySeason, facts: DayFacts): DayRun | { problem: string } {
  const over = facts.over ?? {};
  const asSaved = dayContext(saved, s, [], over);
  if ('problem' in asSaved) return asSaved;
  const { plan, moved } = publishedLunches(asSaved, facts);
  const c = plan === saved ? asSaved : dayContext(plan, s, [], over);
  if ('problem' in c) return c;
  const { now } = facts.live;
  const cycleMs = plan.cycleSec * 1000;
  const spacingMs = cycleMs / s.fieldIds.length;
  const restMs = (s.matchSec + plan.restMin * 60) * 1000;
  /** The blocks that hold matches back and are still to come, in the order they stand in. */
  const todo: Array<{ block: DayBlock; day: number; fixed: boolean } & Span> = c.fixed.flatMap((list, day) => list.filter((f) => f.block.pressed === undefined).map((f) => ({ ...f, day, fixed: true })));
  const afterMatch = plan.blocks.filter((b) => b.place.at === 'match').sort((a, b) => (a.place.at === 'match' && b.place.at === 'match' ? a.place.number - b.place.number : 0));
  /** The match a block really follows: fields that start together end together, so it is the last of those. */
  const follows = new Map(afterMatch.map((b) => {
    const number = b.place.at === 'match' ? b.place.number : 0;
    const given = facts.matches.find((m) => m.number === number)?.given;
    return [b, Math.max(number, ...facts.matches.filter((m) => m.given === given).map((m) => m.number))];
  }));
  const last = facts.matches[facts.matches.length - 1];
  const gone = afterMatch.filter((b) => b.place.at === 'match' && b.place.number >= (last?.number ?? 0));
  const around: TimedBlock[] = [];
  /** The last match of each field and of each team: when it starts, and the time it was given. */
  const onField = new Map<string, { t: number; given: number }>();
  const lastOf = new Map<string, { t: number; given: number }>();
  // A published gap can be shorter than the plan's own. A match that keeps it is on time.
  const free = (was: { t: number; given: number } | undefined, full: number, given: number): number => (was ? was.t + (given > was.given ? Math.min(full, given - was.given) : full) : -Infinity);
  const expected: Record<string, number> = {};
  const starts: number[] = Array.from({ length: facts.matches.length }, () => NaN);
  /** When the last field is clear and the last placed block is over, by day. */
  const clear = new Map<number, number>();
  /** The same for matches alone. */
  const played = new Map<number, number>();
  /** The end of the last block after a match, by day. */
  const behind = new Map<number, number>();
  /** Where the blocks went, by day. */
  const placed: Span[][] = plan.days.map(() => []);
  let prev: { start: number; given: number } | null = null;
  let late = 0;
  /** No waiting match seen yet. */
  let next = true;

  // A block waits for the match on the field and for the block before it, and keeps its length.
  // The evening before can run on past midnight.
  const startOf = (o: (typeof todo)[number]): number => Math.max(o.from, ...[...clear].map(([day, t]) => (day <= o.day ? t : -Infinity)));
  const place = (o: (typeof todo)[number], by = Infinity) => {
    const start = startOf(o);
    const end = Math.min(by, start + (o.to - o.from));
    around.push({ id: o.block.id, kind: o.block.kind, title: o.block.title, day: o.day, start, end, ...(o.fixed ? { fixed: true } : {}) });
    if (o.block.kind === 'lunch') putInside(c, around, o.block, start, o.day);
    todo.splice(todo.indexOf(o), 1);
    placed[o.day]!.push({ from: start, to: end });
    if (!o.fixed) behind.set(o.day, end);
    clear.set(o.day, end);
    return end;
  };
  /** A match really started: the blocks held before it are over. One that was hardly begun is still to come, at its full length. */
  const begun = (t: number, given: number) => {
    const day = dayAt(c, t);
    for (;;) {
      const o = todo[0];
      if (!o || o.day > day) break;
      const free = t - startOf(o);
      if (free <= 0 || free < (o.to - o.from) * (given < o.from ? HELD.due : HELD.next)) break;
      place(o, t);
    }
  };

  /** The breaks of one press. Each one stays where it was pressed and never waits for a field. */
  const pressed = c.fixed.flatMap((list, day) => list.filter((f) => f.block.pressed !== undefined).map((f) => ({ ...f, day }))).sort((a, b) => a.from - b.from);
  const waiting = [...pressed];
  const pressedBefore = (t: number) => {
    while (waiting[0] && waiting[0].from < t) {
      const { block, day, from, to } = waiting.shift()!;
      begun(from, from);
      around.push({ id: block.id, kind: block.kind, title: block.title, day, start: from, end: to, fixed: true, pressed: true });
      placed[day]!.push({ from, to, pressed: true });
      clear.set(day, Math.max(clear.get(day) ?? -Infinity, to));
    }
  };

  // What was played goes first, as it happened: a match that was left out still waits behind it.
  const all = [...facts.matches.entries()];
  const started = all.filter(([, m]) => m.started !== null).sort(([, a], [, b]) => a.started! - b.started!);
  const lastGiven = started[started.length - 1]?.[1].given ?? -Infinity;
  let told = false;
  for (const [i, m] of [...started, ...all.filter(([, x]) => x.started === null)]) {
    let t: number;
    if (m.started !== null) {
      t = m.started;
      pressedBefore(t);
      begun(t, m.given);
    } else {
      pressedBefore(Infinity);
      t = Math.max(m.given, now, free(onField.get(m.fieldId), cycleMs, m.given), ...m.teams.map((x) => free(lastOf.get(x), restMs, m.given)));
      if (prev) t = Math.max(t, prev.start + Math.min(spacingMs, Math.max(0, m.given - prev.given)));
      // Carried to another day, it waits for the first match time there, unless play runs on past midnight.
      if (dayAt(c, m.given) < dayAt(c, t) && !(prev && t - prev.start < 60 * MIN)) t = Math.max(t, c.first[dayAt(c, t)]!);
      for (;;) {
        for (const b of pressed) if (t + c.busyMs - 1 > b.from && t < b.to) t = b.to;
        const day = dayAt(c, t);
        const o = todo.find((x) => x.day < day || (x.day === day && x.from < t + c.busyMs - 1));
        if (!o) break;
        t = Math.max(t, place(o));
      }
      if (!told && m.given >= lastGiven) {
        late = t - m.given;
        told = true;
      }
      next = false;
      expected[m.key] = t;
    }
    if (m.started !== null) late = m.started - m.given;
    const day = dayAt(c, t);
    // A match that is over has left its field by now.
    const off = m.started !== null && !m.over ? Math.max(t + c.busyMs, now) : t + c.busyMs;
    clear.set(day, Math.max(clear.get(day) ?? -Infinity, off));
    played.set(day, Math.max(played.get(day) ?? -Infinity, off));
    onField.set(m.fieldId, { t, given: m.given });
    for (const team of m.teams) lastOf.set(team, { t, given: m.given });
    starts[i] = t;
    prev = { start: t, given: m.given };
    // Blocks that follow a match hold the next one. They go after a block at a clock time that is in the way, as in the plan.
    for (const b of afterMatch.filter((x) => follows.get(x) === m.number && !gone.includes(x))) {
      const ms = blockSec(plan, b, s) * 1000;
      let from = clear.get(day)!;
      for (const o of todo) if (o.day === day && from + ms > o.from && from < o.to) from = o.to;
      const before = todo.findIndex((o) => o.day > day || (o.day === day && o.from >= from));
      todo.splice(before < 0 ? todo.length : before, 0, { block: b, day, fixed: false, from, to: from + ms });
    }
  }
  // Matches carried to a later day, or a selection still to come there, take everything after them along. A selection that has begun is on its own day.
  const { live } = facts;
  const selecting = !plan.selection ? 0 : dayAt(c, live.selectionEnd ?? now);
  const qDay = Math.max(plan.selection && live.selection !== 'none' ? 0 : (plan.selection?.day ?? plan.days.length - 1), selecting, ...played.keys());
  const hasMatches = played.has(qDay);
  // Selection has begun: the blocks after a match are over, and one at a clock time is over once it was held.
  if (live.selection !== 'none') {
    const t = live.selectionEnd ?? now;
    pressedBefore(t);
    for (const o of todo.filter((x) => !x.fixed)) place(o, Math.max(startOf(o), t));
    begun(t, t);
    // A block that still runs, or is still to come, begins after it.
    clear.set(selecting, Math.max(clear.get(selecting) ?? -Infinity, t));
    const format = live.selection === 'open' && dayFormat(plan, s);
    if (format) clear.set(qDay, Math.max(clear.get(qDay) ?? -Infinity, now + selectionSec(format.alliances, plan.selection!.pickSec, s.event?.breakSec) * 1000));
  }
  // A playoff match can start in a block too.
  for (const t of Object.values(facts.live.played).sort((a, b) => a - b)) {
    pressedBefore(t);
    begun(t, t);
    const day = dayAt(c, t);
    clear.set(day, Math.max(clear.get(day) ?? -Infinity, t + c.busyMs));
  }
  pressedBefore(Infinity);
  while (todo.length > 0) place(todo[0]!);
  // A day whose matches ran on past its own end carries the rest with it.
  const from = Math.max(played.get(qDay) ?? Math.max(c.first[qDay]!, dayAt(c, now) >= qDay ? now : -Infinity), behind.get(qDay) ?? -Infinity);
  const evenings: TimedBlock[] = [];
  const inOrder = [...starts.map((t) => ({ from: t, to: t + c.busyMs, match: true })), ...placed.flat().map((b) => ({ ...b, match: false }))].sort((a, b) => a.from - b.from);
  for (let day = 0; day < qDay; day += 1) {
    let off = played.get(day) ?? c.first[day]!;
    // The end of a day waits for the matches that run on past midnight, also behind a block, and what comes after them waits for it.
    let until = off;
    if (played.has(day)) for (const o of inOrder) if (o.to > until && o.from - until < 60 * MIN) [until, off] = [o.to, o.match ? o.to : off];
    evenings.push(...endBlocks(c, day, off, placed.flat()));
  }
  // Selection that waits into a morning goes after its opening, not into it.
  const openings = openingBlocks(c);
  const opening = openings.filter((b) => b.day === qDay && b.kind !== 'doors').map((b) => ({ from: b.start, to: b.end }));
  const after = runAfter(c, from, hasMatches, placed.map((list, day) => (day === qDay ? [...opening, ...evenings.map((b) => ({ from: b.start, to: b.end })), ...list] : list)), gone, live, qDay);
  const today = dayAt(c, now);
  // With every qualification match played, the day's end against the same day on time says how late it is.
  if (next && last && today >= qDay) {
    const onTime = runAfter(c, last.given + c.busyMs, true, c.fixed, gone).ends.get(today);
    // On a day where nothing was to end, the last match says it.
    if (onTime !== undefined) late = (after.ends.get(today) ?? 0) - onTime;
  }
  // Selection can begin before a morning's first match time. The opening of that day is over then, as everything before selection is (runAfter).
  const picked = live.selection === 'none' ? undefined : after.blocks.find((b) => b.id === 'selection');
  if (picked) for (const b of openings) if (b.day === picked.day) [b.start, b.end] = [Math.min(b.start, picked.start), Math.min(b.end, picked.start)];
  around.push(...openings, ...evenings, ...after.blocks);
  const blocks = [...around, ...qualificationBlocks(c, starts, around)].sort(byTime);
  const days = dayEnds(c, starts, blocks);
  const each = facts.matches.length > 0 && plan.teams > 0 ? Math.floor((facts.matches.length * s.perMatch) / Math.max(1, new Set(facts.matches.flatMap((m) => m.teams)).size)) : 0;
  return { each, matches: starts.length, surrogates: 0, starts, blocks, playoffs: after.playoffs, days, finish: finishTimes(c, after.playoffs, days), keepFreeMin: 0, problems: moved.map(lunchMoved), fitDays: [], ...(plan === saved ? {} : { settled: plan }), expected, lateMin: Math.max(0, Math.floor(late / MIN)), today };
}

// ---------------------------------------------------------------------------
// What a late day can give up
// ---------------------------------------------------------------------------

export type DayWayId = 'keep' | 'fun' | 'shorter';

export interface DayWay {
  id: DayWayId;
  title: string;
  lines: string[];
  plan: DayPlan;
  run: DayRun;
  /** Minutes the day ends after its stop. 0: in time. */
  pastMin: number;
}

const lineNumber = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** Whole minutes past the stop, as people read both times. */
const past = (run: DayRun, day: number): number => Math.max(0, -(run.days[day]?.roomMin ?? 0));

interface Shorter {
  name: string;
  have: number;
  least: number;
  set: (plan: DayPlan, min: number) => DayPlan;
}

/** What may get shorter today, in the order it does: breaks, playoff breaks, then awards. Never lunch. */
function shorterToday(plan: DayPlan, s: DaySeason, run: DayRun, now: number): Shorter[] {
  const ahead = new Map(run.blocks.filter((b) => b.day === run.today && b.start > now).map((b) => [b.id, b]));
  const block = (b: DayBlock, least: number): Shorter => ({ name: b.title, have: b.min, least, set: (p, min) => ({ ...p, blocks: p.blocks.map((x) => (x.id === b.id ? { ...x, min } : x)) }) });
  const out: Shorter[] = plan.blocks.filter((b) => b.kind === 'break' && ahead.has(b.id)).map((b) => block(b, plan.least.breakMin));
  const { playoffs, selection } = plan;
  if (playoffs && playoffs.day === run.today) {
    if (selection && selection.day === playoffs.day && !plan.blocks.some((b) => b.place.at === 'selection') && ahead.has('playoffs')) out.push({ name: 'Break before the playoffs', have: selection.gapMin, least: plan.least.breakMin, set: (p, min) => ({ ...p, selection: { ...p.selection!, gapMin: min } }) });
    const format = dayFormat(plan, s)!;
    for (const m of run.playoffs) {
      const have = playoffs.breaks[m.id] ?? 0;
      if (have > 0 && (m.breakFrom ?? 0) > now) out.push({ name: `Break before ${playoffName(format, m.id).toLowerCase()}`, have, least: plan.least.breakMin, set: (p, min) => ({ ...p, playoffs: { ...p.playoffs!, breaks: { ...p.playoffs!.breaks, [m.id]: min } } }) });
    }
  }
  const lastDay = playoffs?.day ?? plan.selection?.day ?? plan.days.length - 1;
  if (lastDay === run.today && plan.awards.length > 0 && (ahead.has('awards') || !run.blocks.some((b) => b.id === 'awards'))) {
    out.push({ name: 'Each award', have: Math.max(...plan.awards.map((a) => a.min)), least: plan.least.awardMin, set: (p, min) => ({ ...p, awards: p.awards.map((a) => ({ ...a, min: Math.min(a.min, min) })) }) });
  }
  return out.filter((x) => x.have > x.least);
}

/**
 * Up to three complete ways to go on, the one that changes nothing first. The
 * order is fixed: fun matches are cut before any break gets shorter, only as
 * many as help, and no way ever takes a qualification match out.
 */
export function lateWays(saved: DayPlan, s: DaySeason, facts: DayFacts): DayWay[] {
  const run = (p: DayPlan): DayRun => {
    const r = runDay(p, s, facts);
    if ('problem' in r) throw new Error(r.problem);
    return r;
  };
  const base = run(saved);
  const plan = base.settled ?? saved;
  const today = base.today;
  const { now } = facts.live;
  const ends = (r: DayRun): number => r.days[today]?.ends ?? 0;
  const ways: DayWay[] = [{ id: 'keep', title: 'Keep going', lines: ['Teams keep the times they have', 'The day can still catch up'], plan, run: base, pastMin: past(base, today) }];
  if (past(base, today) === 0) return ways;

  // Fun matches first. Take out the one that helps the most, until the day fits.
  let best = { plan, run: base };
  const cut: Array<{ id: string; title: string }> = [];
  for (;;) {
    if (past(best.run, today) === 0) break;
    const ahead = new Set(best.run.blocks.filter((b) => b.day === today && b.start > now).map((b) => b.id));
    const options = best.plan.blocks.filter((b) => b.fun && ahead.has(b.id)).map((b) => ({ b, plan: cutFun(best.plan, b.id) })).map((o) => ({ ...o, run: run(o.plan) }));
    if (options.length === 0) break;
    const pick = options.reduce((a, o) => (ends(o.run) <= ends(a.run) ? o : a));
    cut.push({ id: pick.b.id, title: pick.b.title });
    best = { plan: pick.plan, run: pick.run };
  }
  // Give back every one that did not help.
  for (const { id } of [...cut].reverse()) {
    const was = plan.blocks.find((b) => b.id === id)!;
    const now2 = best.plan.blocks.find((b) => b.id === id);
    const count = (now2?.fun?.count ?? 0) + 1;
    const back = { ...was, fun: { ...was.fun!, count } };
    const blocks = now2 ? best.plan.blocks.map((b) => (b.id === id ? back : b)) : plan.blocks.flatMap((b) => (b.id === id ? [back] : best.plan.blocks.filter((x) => x.id === b.id)));
    const p = { ...best.plan, blocks };
    const r = run(p);
    if (past(r, today) > past(best.run, today) || (past(best.run, today) > 0 && ends(r) - ends(best.run) >= MIN)) continue;
    best = { plan: p, run: r };
    cut.splice(cut.findIndex((x) => x.id === id), 1);
  }
  const funLines = (p: DayPlan): string[] =>
    plan.blocks.flatMap((b) => {
      const less = (b.fun?.count ?? 0) - (p.blocks.find((x) => x.id === b.id)?.fun?.count ?? 0);
      return less > 0 ? [`${less} fewer: ${b.title.toLowerCase()}`] : [];
    });
  if (cut.length > 0) ways.push({ id: 'fun', title: `${lineNumber(cut.length, 'fun match', 'fun matches')} less`, lines: [...funLines(best.plan), 'Breaks and awards stay'], plan: best.plan, run: best.run, pastMin: past(best.run, today) });

  // Then breaks and awards, each only as far as it helps.
  if (past(best.run, today) > 0) {
    const lines: string[] = [];
    for (const item of shorterToday(best.plan, s, best.run, now)) {
      if (past(best.run, today) === 0) break;
      const least = run(item.set(best.plan, item.least));
      if (ends(best.run) - ends(least) < MIN / 2) continue;
      let min = item.have - 1;
      let tried = { plan: item.set(best.plan, min), run: run(item.set(best.plan, min)) };
      while (min > item.least && past(tried.run, today) > 0 && ends(tried.run) - ends(least) >= MIN / 2) {
        min -= 1;
        const p = item.set(best.plan, min);
        tried = { plan: p, run: run(p) };
      }
      best = tried;
      lines.push(`${item.name}: ${min} min, was ${item.have}`);
    }
    if (lines.length > 0) ways.push({ id: 'shorter', title: funLines(best.plan).length > 0 ? 'Less fun, shorter breaks' : 'Shorter breaks', lines: [...funLines(best.plan), ...lines], plan: best.plan, run: best.run, pastMin: past(best.run, today) });
  }
  return ways.map((w) => {
    if (w.id === 'keep') return w;
    const settled = stableRun(w.plan, s, facts, w.run);
    return { ...w, run: settled, pastMin: past(settled, today) };
  });
}

/** How often a run is made again with its own times given. Two fields settle in two or three. */
const SETTLE_ROUNDS = 10;

/**
 * The run whose new times stay once published. Publishing changes the gaps between given times that runDay reads,
 * so without this a match can count as late again at once.
 */
export function stableRun(plan: DayPlan, s: DaySeason, facts: DayFacts, run: DayRun): DayRun {
  let given = facts;
  let last = run;
  for (let round = 0; round < SETTLE_ROUNDS; round += 1) {
    const moved = new Map(newTimes(given, last).map((c) => [c.matchKey, c.start]));
    if (moved.size === 0) break;
    given = { ...given, matches: given.matches.map((m) => ({ ...m, given: moved.get(m.key) ?? m.given })) };
    const next = runDay(plan, s, given);
    if ('problem' in next) break;
    last = next;
  }
  // How late it is now still counts from the times the teams have.
  return last === run ? run : { ...last, lateMin: run.lateMin };
}

export interface NewTime {
  matchKey: string;
  number: number;
  was: number;
  start: number;
}

/** The match times that change when a way or a changed plan is published: later ones only, in whole minutes. Less than a minute is no new time, and a match on the field keeps its own. */
export function newTimes(facts: DayFacts, run: DayRun): NewTime[] {
  return facts.matches.flatMap((m) => {
    const t = run.expected[m.key];
    if (t === undefined || m.loaded || t - m.given < MIN - 1) return [];
    return [{ matchKey: m.key, number: m.number, was: m.given, start: Math.ceil(t / MIN - 1e-6) * MIN }];
  });
}
