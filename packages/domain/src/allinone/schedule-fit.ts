/**
 * Fits as many equal qualification matches as the event's days hold.
 *
 * 1. Each day is cut into open stretches between its breaks. A match holds its
 *    field for the match and the reset, and must be off the field before a
 *    break starts or the day ends.
 * 2. Start times are taken as early as they fit. Of any K + 1 matches in a row
 *    (K = the matches it takes to use up the team list) some team plays twice,
 *    so match m + K starts no sooner than match m plus the turnaround. In the
 *    same way, match m + F starts at least a cycle after match m on F fields.
 *    Dealing teams and fields in turn always meets both, so the count is the
 *    true maximum. Fields that start together reach it; fields that take turns
 *    (with two, a match every half cycle) may lose starts at each opening. So
 *    fields take turns unless starting together gives every team more matches.
 * 3. The number of start times gives the matches per team, counting surrogates.
 * 4. Over several days each day gets its share of the matches, by the start
 *    times it holds, and at least one when it holds one. Then each day is
 *    filled from its start.
 * 5. When the turnaround is so tight that the same teams would always play
 *    together, spare time becomes short waits where everyone is rested.
 */

import { formatAt } from '@openarena/event-log';
import { isValidTimeZone } from '../wizard.js';
import type { FitOneMore, FitSplit, FitStop, ScheduleBreakDefinition, ScheduleDay, ScheduleDraft, ScheduleFitDay, ScheduleFitFacts, ScheduleFitInput, ScheduleRequest, ScheduleSettings } from '../schedule.js';
import { runSteps, scheduleRequestProblems, scheduleSteps, type GenerateOptions, type ScheduleShape, type ScheduleTiming } from './schedule-gen.js';

export const MOST_MATCHES_PER_TEAM = 20;
/** With more than one field, the least time from the end of a team's match to its next, so it can move. */
export const FIELD_MOVE_SEC = 120;
/** A shorter cycle is only suggested when it leaves at least this long to reset the field. */
const LEAST_RESET_SEC = 60;
const MOST_DAYS = 14;
const DAY_MS = 24 * 3_600_000;
/** Allows for fractions of a millisecond when a cycle is shared across fields. */
const SLACK_MS = 0.5;

/** A stretch in which a match may start, first to last start. */
interface Stretch {
  day: number;
  from: number;
  to: number;
}

interface Span {
  from: number;
  to: number;
}

interface DayPlan {
  first: number;
  lastStartBy: number;
  endBy: number;
  breaks: Span[];
}

// ---------------------------------------------------------------------------
// Times
// ---------------------------------------------------------------------------

interface Zone {
  format: Intl.DateTimeFormat;
  /** Offsets asked before, by quarter of an hour: clocks change on one. A plan asks for the same times hundreds of times. */
  known: Map<number, number>;
  /** Times written before, for the same reason. */
  written: Map<number, string>;
}
const zones = new Map<string, Zone>();

/** Minutes a zone is ahead of UTC at an instant. */
function offsetIn(zone: Zone, ms: number): number {
  const quarter = Math.floor(ms / 900_000);
  const known = zone.known.get(quarter);
  if (known !== undefined) return known;
  if (zone.known.size > 5000) zone.known.clear();
  const offset = readOffset(zone.format, ms);
  zone.known.set(quarter, offset);
  return offset;
}

function readOffset(format: Intl.DateTimeFormat, ms: number): number {
  const p = Object.fromEntries(format.formatToParts(new Date(ms)).map((x) => [x.type, Number(x.value)]));
  const wall = Date.UTC(p.year!, p.month! - 1, p.day!, p.hour!, p.minute!, p.second!);
  return Math.round((wall - Math.floor(ms / 1000) * 1000) / 60_000);
}

function zoneOf(timeZone: string): Zone {
  let zone = zones.get(timeZone);
  if (!zone) zones.set(timeZone, (zone = { format: new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }), known: new Map(), written: new Map() }));
  return zone;
}

/** Reads and writes times in the event's zone (this computer's when none is set), across clock changes. */
export class Clock {
  readonly #zone: Zone;

  constructor(timeZone: string | undefined) {
    this.#zone = zoneOf(timeZone && isValidTimeZone(timeZone) ? timeZone : Intl.DateTimeFormat().resolvedOptions().timeZone);
  }

  write(ms: number): string {
    const whole = Math.round(ms);
    const { written } = this.#zone;
    const known = written.get(whole);
    if (known !== undefined) return known;
    if (written.size > 5000) written.clear();
    const text = formatAt(new Date(whole), offsetIn(this.#zone, whole));
    written.set(whole, text);
    return text;
  }

  /** "9:05 AM", in the event's zone. */
  say(ms: number): string {
    const [h, m] = this.write(ms).slice(11, 16).split(':').map(Number);
    return `${h! % 12 || 12}:${String(m).padStart(2, '0')} ${h! < 12 ? 'AM' : 'PM'}`;
  }

  /** The instant, or why there is none. A time without an offset is local to the event. */
  read(value: unknown, what: string): { ms: number } | { problem: string } {
    if (value === '') return { problem: `${what} is empty. Type it.` };
    const m = typeof value === 'string' ? /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}(?:\.\d{1,3})?))?(Z|[+-]\d{2}:\d{2})?$/.exec(value.trim()) : null;
    const wall = m ? Date.parse(`${m[1]}T${m[2]}:${m[3] ?? '00'}Z`) : NaN;
    // A day such as February 30 rolls over, so check that it comes back the same.
    if (!m || Number.isNaN(wall) || new Date(wall).toISOString().slice(0, 16) !== `${m[1]}T${m[2]}`) return { problem: `${what} is not a date and time.` };
    if (m[4]) {
      const ms = Date.parse(value as string);
      return Number.isNaN(ms) ? { problem: `${what} is not a date and time.` } : { ms };
    }
    // The offset the day before and the day after: when a clock change falls between, only the right one fits.
    for (const near of [wall - DAY_MS, wall + DAY_MS]) {
      const ms = wall - offsetIn(this.#zone, near) * 60_000;
      if (ms + offsetIn(this.#zone, ms) * 60_000 === wall) return { ms };
    }
    return { problem: `${what} does not exist that day, because the clocks change. Pick another time.` };
  }
}

// ---------------------------------------------------------------------------
// Checking the request
// ---------------------------------------------------------------------------

const isNumber = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);

function numberProblems(input: ScheduleFitInput): string[] {
  const problems: string[] = [];
  if (!isNumber(input.cycleTimeSec) || input.cycleTimeSec <= 0) problems.push('Minutes between starts on one field must be a number more than 0.');
  else if (input.cycleTimeSec < input.matchSec) problems.push(`Minutes between starts on one field must be at least ${Math.ceil(input.matchSec / 0.6 - 1e-9) / 100}, as long as a match runs.`);
  const gap = input.minGapMatches;
  if (gap !== undefined && (!Number.isInteger(gap) || gap < 0 || gap > 100)) problems.push('The turnaround in matches must be a whole number from 0 to 100.');
  const rest = input.turnaroundMin;
  if (rest !== undefined && (!isNumber(rest) || rest < 0 || rest > 600)) problems.push('Shortest team rest in minutes must be a number from 0 to 600.');
  const most = input.maxMatchesPerTeam;
  if (most !== undefined && (!Number.isInteger(most) || most < 1 || most > MOST_MATCHES_PER_TEAM)) problems.push(`The most matches per team must be a whole number from 1 to ${MOST_MATCHES_PER_TEAM}.`);
  const split = input.split;
  if (split !== undefined && !(split && Array.isArray(split.perDay) && split.perDay.length === input.days?.length && [...split.perDay, split.pauseEvery].every((n) => Number.isInteger(n) && n >= 0))) problems.push('The split needs a number of matches for each day.');
  if (input.takeTurns !== undefined && typeof input.takeTurns !== 'boolean') problems.push('Taking turns must be true or false.');
  if (new Set(input.fieldIds).size !== input.fieldIds.length) problems.push('A field is listed twice.');
  return problems;
}

function readBreak(clock: Clock, value: unknown, name: string): { span: Span; brk: ScheduleBreakDefinition } | { problem: string } {
  const b = (value && typeof value === 'object' ? value : {}) as Partial<ScheduleBreakDefinition>;
  const label = typeof b.label === 'string' && b.label.trim() ? b.label.trim().slice(0, 40) : 'Break';
  const from = clock.read(b.startsAt, `${name}: the start of the break "${label}"`);
  if ('problem' in from) return from;
  const to = clock.read(b.endsAt, `${name}: the end of the break "${label}"`);
  if ('problem' in to) return to;
  if (to.ms <= from.ms) return { problem: `${name}: the break "${label}" needs a start before its end.` };
  const kind = b.kind && ['break', 'lunch', 'endOfDay', 'allianceSelection', 'awards'].includes(b.kind) ? b.kind : 'break';
  return { span: { from: from.ms, to: to.ms }, brk: { kind, startsAt: clock.write(from.ms), endsAt: clock.write(to.ms), label } };
}

function readDay(clock: Clock, value: unknown, name: string): { plan: DayPlan; day: ScheduleDay } | { problems: string[] } {
  if (!value || typeof value !== 'object') return { problems: [`${name} needs a first match time and a stop time.`] };
  const d = value as Partial<ScheduleDay>;
  const problems: string[] = [];
  const read = (v: unknown, what: string): number => {
    const r = clock.read(v, `${name}: ${what}`);
    if ('ms' in r) return r.ms;
    problems.push(r.problem);
    return NaN;
  };
  const first = read(d.firstMatchAt, 'the first match time');
  if (!d.lastStartBy && !d.endBy) problems.push(`${name} needs a stop time: when the last match must start, or when it must end.`);
  const lastStartBy = d.lastStartBy ? read(d.lastStartBy, 'the time the last match must start by') : Infinity;
  const endBy = d.endBy ? read(d.endBy, 'the time the last match must end by') : Infinity;
  if (problems.length > 0) return { problems };
  const stop = Math.min(lastStartBy, endBy);
  if (stop < first) return { problems: [`${name} stops before its first match. Check the times.`] };
  if (stop - first > DAY_MS) return { problems: [`${name} is longer than 24 hours. Check the dates.`] };
  if (d.breaks !== undefined && !Array.isArray(d.breaks)) return { problems: [`${name}: the breaks must be a list.`] };
  const spans: Span[] = [];
  const breaks: ScheduleBreakDefinition[] = [];
  for (const b of d.breaks ?? []) {
    const r = readBreak(clock, b, name);
    if ('problem' in r) problems.push(r.problem);
    else if (r.span.to <= first || r.span.from >= stop) problems.push(`${name}: the break "${r.brk.label}" is outside the day's matches. Check its times, or leave it out.`);
    else {
      spans.push(r.span);
      breaks.push(r.brk);
    }
  }
  if (problems.length > 0) return { problems };
  spans.sort((a, b) => a.from - b.from);
  return {
    plan: { first, lastStartBy, endBy, breaks: spans },
    day: { firstMatchAt: clock.write(first), ...(d.lastStartBy ? { lastStartBy: clock.write(lastStartBy) } : {}), ...(d.endBy ? { endBy: clock.write(endBy) } : {}), breaks },
  };
}

function readDays(clock: Clock, days: unknown): { plans: DayPlan[]; days: ScheduleDay[] } | { problems: string[] } {
  if (!Array.isArray(days) || days.length === 0) return { problems: ['Add at least one day with a first match time and a stop time.'] };
  if (days.length > MOST_DAYS) return { problems: [`A schedule covers at most ${MOST_DAYS} days.`] };
  const problems: string[] = [];
  const read: Array<{ plan: DayPlan; day: ScheduleDay }> = [];
  days.forEach((d, i) => {
    const r = readDay(clock, d, `Day ${i + 1}`);
    if ('problems' in r) problems.push(...r.problems);
    else read.push(r);
  });
  if (problems.length > 0) return { problems };
  for (let i = 1; i < read.length; i += 1) {
    if (read[i]!.plan.first <= Math.min(read[i - 1]!.plan.lastStartBy, read[i - 1]!.plan.endBy)) problems.push(`Day ${i + 1} starts before day ${i} stops. Put the days in order.`);
  }
  return problems.length > 0 ? { problems } : { plans: read.map((r) => r.plan), days: read.map((r) => r.day) };
}

// ---------------------------------------------------------------------------
// Start times
// ---------------------------------------------------------------------------

/** What the start times depend on besides the days. */
interface Pace {
  busyMs: number;
  fields: number;
  cycleMs: number;
  /** Least time between any two starts: a share of the cycle when fields take turns, 0 when they may start together. */
  spacingMs: number;
  restMs: number;
  /** Matches in a row that can all have different teams. */
  inTurn: number;
}

function openStretches(plans: DayPlan[], busyMs: number): Stretch[] {
  return plans.flatMap((d, day) => {
    const out: Stretch[] = [];
    const lastStart = Math.min(d.lastStartBy, d.endBy - busyMs);
    let from = d.first;
    const add = (to: number) => {
      if (to >= from - SLACK_MS) out.push({ day, from, to });
    };
    for (const b of d.breaks) {
      if (b.to <= from) continue;
      add(Math.min(lastStart, b.from - busyMs));
      from = b.to;
    }
    add(lastStart);
    return out;
  });
}

interface Starts {
  at: number[];
  day: number[];
}

/** Start times as early as they fit, at most `most`. `pauseEvery`: every so many matches, wait until everyone is rested. `share`: the most for each day. */
function startTimes(stretches: Stretch[], pace: Pace, most: number, pauseEvery = 0, share?: readonly number[]): Starts {
  const at: number[] = [];
  const day: number[] = [];
  const left = share && [...share];
  let i = 0;
  while (at.length < most) {
    const m = at.length;
    let t = m === 0 ? -Infinity : at[m - 1]! + pace.spacingMs;
    if (m >= pace.fields) t = Math.max(t, at[m - pace.fields]! + pace.cycleMs);
    if (m >= pace.inTurn) t = Math.max(t, at[m - pace.inTurn]! + pace.restMs);
    if (pauseEvery > 0 && m > 0 && m % pauseEvery === 0) t = Math.max(t, at[m - 1]! + pace.restMs);
    while (i < stretches.length && (left?.[stretches[i]!.day] === 0 || Math.max(t, stretches[i]!.from) > stretches[i]!.to + SLACK_MS)) i += 1;
    if (i === stretches.length) break;
    at.push(Math.max(t, stretches[i]!.from));
    day.push(stretches[i]!.day);
    if (left) left[stretches[i]!.day]! -= 1;
  }
  return { at, day };
}

/** `matches` split over the days by the start times each one holds: at least one where one fits, as long as there are enough. */
function shareOut(holds: readonly number[], matches: number): number[] {
  const all = holds.reduce((sum, n) => sum + n, 0);
  const want = holds.map((n) => (n * matches) / Math.max(1, all));
  const out = want.map((w, i) => (holds[i]! > 0 ? Math.max(1, Math.floor(w)) : 0));
  let over = out.reduce((sum, n) => sum + n, 0) - matches;
  // The day furthest above its share gives one back, the later one of two alike. Or the day furthest below gets one, the earlier one.
  const least = matches < holds.filter((n) => n > 0).length ? 0 : 1;
  for (; over !== 0; over -= Math.sign(over)) {
    const off = (i: number): number => out[i]! - want[i]!;
    const may = holds.flatMap((n, i) => ((over > 0 ? out[i]! > least : out[i]! < n) ? [i] : []));
    const day = may.reduce((best, i) => ((over > 0 ? off(i) >= off(best) - 1e-9 : off(i) < off(best) - 1e-9) ? i : best));
    out[day]! -= Math.sign(over);
  }
  return out;
}

/** The same days with no stop on the last one, for asking how much more time is needed. */
function withoutLastStop(plans: DayPlan[]): DayPlan[] {
  return plans.map((d, i) => (i === plans.length - 1 ? { ...d, lastStartBy: Infinity, endBy: Infinity } : d));
}

/** Matches from which every team may play: nobody's last match is too close. */
function restedMatches(at: number[], restMs: number): Uint8Array {
  return Uint8Array.from(at, (t, m) => (m > 0 && t - at[m - 1]! >= restMs - SLACK_MS ? 1 : 0));
}

function nextAllowed(at: number[], restMs: number): Int32Array {
  let next = 0;
  return Int32Array.from(at, (t, m) => {
    next = Math.max(next, m + 1);
    while (next < at.length && at[next]! - t < restMs - SLACK_MS) next += 1;
    return next;
  });
}

// ---------------------------------------------------------------------------
// The plan
// ---------------------------------------------------------------------------

const count = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** "6 minutes", "4 minutes 30 seconds", "45 seconds". */
function minutes(sec: number): string {
  const whole = Math.round(sec);
  const m = Math.floor(whole / 60);
  const s = whole % 60;
  return [m > 0 ? count(m, 'minute', 'minutes') : '', s > 0 || m === 0 ? count(s, 'second', 'seconds') : ''].filter(Boolean).join(' ');
}

const hours = (min: number): string => (min < 60 ? count(min, 'minute', 'minutes') : [count(Math.floor(min / 60), 'hour', 'hours'), min % 60 > 0 ? count(min % 60, 'minute', 'minutes') : ''].filter(Boolean).join(' '));

function paceFor(input: ScheduleFitInput, cycleSec: number, inTurn: number, together: boolean, turnaround = true): Pace {
  const fields = input.fieldIds.length;
  const spacingSec = cycleSec / fields;
  // One field: back to back at best. More fields: also time to walk to the other one.
  let restSec = fields > 1 ? Math.max(cycleSec, input.matchSec + FIELD_MOVE_SEC) : cycleSec;
  if (turnaround) {
    if (input.minGapMatches !== undefined) restSec = Math.max(restSec, (input.minGapMatches + 1) * spacingSec);
    if (input.turnaroundMin !== undefined) restSec = Math.max(restSec, input.turnaroundMin * 60 + input.matchSec);
  }
  return { busyMs: Math.min(input.matchSec + input.resetSec, cycleSec) * 1000, fields, cycleMs: cycleSec * 1000, spacingMs: together ? 0 : spacingSec * 1000, restMs: restSec * 1000, inTurn };
}

/** The longest shorter cycle, in whole seconds, that holds `need` matches; null when none does. */
function cycleFor(input: ScheduleFitInput, plans: DayPlan[], inTurn: number, together: boolean, need: number): number | null {
  const fits = (sec: number) => {
    const pace = paceFor(input, sec, inTurn, together);
    return startTimes(openStretches(plans, pace.busyMs), pace, need).at.length === need;
  };
  let low = Math.ceil(input.matchSec + Math.min(input.resetSec, LEAST_RESET_SEC));
  let high = Math.ceil(input.cycleTimeSec) - 1;
  if (low > high || !fits(low)) return null;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (fits(mid)) low = mid;
    else high = mid - 1;
  }
  return low;
}

/** `pace` is the quickest the request allows, so the answer is the least that does it. */
function oneMoreMatch(input: ScheduleFitInput, plans: DayPlan[], pace: Pace, together: boolean, perMatch: number, matchesPerTeam: number): FitOneMore {
  const stretches = openStretches(plans, pace.busyMs);
  const matches = Math.ceil((input.teams.length * matchesPerTeam) / perMatch);
  const last = plans[plans.length - 1]!;
  const until = startTimes(openStretches(withoutLastStop(plans), pace.busyMs), pace, matches).at[matches - 1]!;
  const cycleTimeSec = cycleFor(input, plans, pace.inTurn, together, matches);
  const unlocked = { ...pace, spacingMs: 0 };
  return {
    matchesPerTeam,
    matches,
    startsShort: matches - startTimes(stretches, pace, matches).at.length,
    extraMinutes: Math.max(1, Math.ceil((until - Math.min(last.lastStartBy, last.endBy - pace.busyMs) - SLACK_MS) / 60_000)),
    cycleTimeSec,
    resetSec: cycleTimeSec === null ? null : cycleTimeSec - input.matchSec,
    fieldsTogether: startTimes(stretches, unlocked, matches).at.length === matches,
  };
}

function oneMoreWords(more: FitOneMore, stop: FitStop, resetSec: number): string {
  const ways = [`${hours(more.extraMinutes)} more on the last day`];
  if (more.cycleTimeSec !== null) {
    const short = more.resetSec! < resetSec ? `, which leaves ${minutes(more.resetSec!)} to reset the field instead of ${minutes(resetSec)}` : '';
    // In the unit of the box on the page, rounded down so that it works as typed.
    ways.push(`${Math.floor(more.cycleTimeSec / 0.6) / 100} minutes between starts on one field${short}`);
  }
  if (more.fieldsTogether) ways.push('fields that start their matches at the same time');
  if (stop === 'turnaround') ways.push('a shorter team rest');
  const why = stop === 'turnaround' ? 'The team rest stops it' : 'Time stops it';
  return `${why} there. ${count(more.matchesPerTeam, 'match', 'matches')} per team needs ${count(more.startsShort, 'more start time', 'more start times')}: ${ways.join(', or ')}.`;
}

/** Waits put in from spare time when the turnaround is so tight that the same teams would keep meeting. */
function mixTeams(stretches: Stretch[], pace: Pace, starts: Starts, share: readonly number[]): { starts: Starts; every: number; tight: boolean } {
  const matches = starts.at.length;
  const next = nextAllowed(starts.at, pace.restMs);
  const tight = pace.inTurn > 1 && next.some((to, m) => to - m === pace.inTurn && m + pace.inTurn < matches);
  if (!tight) return { starts, every: 0, tight };
  for (let every = pace.inTurn; every < matches; every += 1) {
    const paused = startTimes(stretches, pace, matches, every, share);
    if (paused.at.length === matches) return { starts: paused, every, tight };
  }
  return { starts, every: 0, tight };
}

function dayFacts(clock: Clock, plans: DayPlan[], starts: Starts, busyMs: number, holds: readonly number[]): ScheduleFitDay[] {
  return plans.map((_, day) => {
    const at = starts.at.filter((__, m) => starts.day[m] === day);
    if (at.length === 0) return { matches: 0, firstStart: null, lastStart: null, lastEnd: null, why: holds[day] === 0 ? 'time' : 'few' };
    const last = at[at.length - 1]!;
    return { matches: at.length, firstStart: clock.write(at[0]!), lastStart: clock.write(last), lastEnd: clock.write(last + busyMs) };
  });
}

export interface ScheduleFitPlan {
  request: ScheduleRequest;
  timing: ScheduleTiming;
  facts: ScheduleFitFacts;
  split: FitSplit;
}

export type FitPlanResult = { ok: true; plan: ScheduleFitPlan } | { ok: false; problems: string[] };

/** The longest time between starts that is offered for an event of several days. */
const LONGEST_OFFERED_CYCLE_SEC = 30 * 60;

/**
 * The time between starts to offer when nobody gave one: the season's own, or
 * over several days the longest whole minutes at which every team still gets
 * as many matches. So a low limit does not end each day in the morning.
 */
export function offeredCycleSec(input: ScheduleFitInput, shape: ScheduleShape): number {
  const own = planScheduleFit(input, shape);
  const read = readDays(new Clock(input.timeZone), input.days);
  if (!own.ok || 'problems' in read || read.plans.length < 2) return input.cycleTimeSec;
  const inTurn = Math.floor(input.teams.length / (shape.sideIds.length * shape.teamsPerSide));
  const longest = cycleFor({ ...input, cycleTimeSec: LONGEST_OFFERED_CYCLE_SEC + 1 }, read.plans, inTurn, own.plan.facts.fieldsTogether, own.plan.facts.matches) ?? 0;
  return Math.max(input.cycleTimeSec, Math.floor(longest / 60) * 60);
}

const NO_SPLIT = 'The matches do not fit in the days as they are split.';

/** Works out the start times and the matches per team. Quick: it deals no teams. */
export function planScheduleFit(input: ScheduleFitInput, shape: ScheduleShape): FitPlanResult {
  const clock = new Clock(input.timeZone);
  const read = readDays(clock, input.days);
  const perMatch = shape.sideIds.length * shape.teamsPerSide;
  const n = input.teams.length;
  const draft: ScheduleRequest = {
    level: input.level,
    teams: input.teams,
    matchesPerTeam: 1,
    fieldIds: input.fieldIds,
    cycleTimeSec: input.cycleTimeSec,
    startAt: 'days' in read ? read.days[0]!.firstMatchAt : '',
    breaks: 'days' in read ? read.days.flatMap((d) => d.breaks) : [],
    minGapMatches: 0,
    seed: input.seed,
  };
  const own = [...numberProblems(input), ...('problems' in read ? read.problems : [])];
  // The checks both ways of asking share: teams, sides, and fields.
  const shared = scheduleRequestProblems({ ...draft, cycleTimeSec: 1, startAt: '2000-01-01T00:00:00.000Z' }, shape);
  if (own.length + shared.length > 0 || 'problems' in read) return { ok: false, problems: [...shared, ...own] };

  const { plans, days } = read;
  const inTurn = Math.floor(n / perMatch);
  const limit = input.maxMatchesPerTeam ?? MOST_MATCHES_PER_TEAM;
  const perTeam = (s: Starts) => Math.min(limit, Math.floor((s.at.length * perMatch) / n));
  const mayStartTogether = input.fieldIds.length > 1 && input.takeTurns !== true;
  const turns = paceFor(input, input.cycleTimeSec, inTurn, false);
  const quickest = paceFor(input, input.cycleTimeSec, inTurn, mayStartTogether);
  const stretches = openStretches(plans, turns.busyMs);
  const inTurns = startTimes(stretches, turns, Infinity);
  const most = mayStartTogether ? startTimes(stretches, quickest, Infinity) : inTurns;
  const together = perTeam(most) > perTeam(inTurns);
  const pace = together ? quickest : turns;
  const all = together ? most : inTurns;
  const have = all.at.length;
  const matchesPerTeam = perTeam(all);
  const matches = Math.ceil((n * matchesPerTeam) / perMatch);

  let stoppedBy: FitStop = input.maxMatchesPerTeam !== undefined && limit < MOST_MATCHES_PER_TEAM ? 'limit' : 'most';
  let oneMore: FitOneMore | null = null;
  if (matchesPerTeam < limit) {
    oneMore = oneMoreMatch(input, plans, quickest, mayStartTogether, perMatch, matchesPerTeam + 1);
    const free = paceFor(input, input.cycleTimeSec, inTurn, mayStartTogether, false);
    stoppedBy = startTimes(stretches, free, oneMore.matches).at.length === oneMore.matches ? 'turnaround' : 'time';
  }
  if (matchesPerTeam === 0) {
    const needed = Math.ceil(n / perMatch);
    return { ok: false, problems: [`One match for each of ${n} teams takes ${count(needed, 'match', 'matches')}, and only ${most.at.length} fit in the time given. ${oneMoreWords(oneMore!, stoppedBy, input.resetSec)}`] };
  }

  const holds = plans.map((_, day) => all.day.filter((d) => d === day).length);
  const { upTo } = input;
  const parts: Array<[number[], number]> = upTo ? [[holds.slice(0, upTo.days), upTo.matches], [holds.slice(upTo.days), matches - upTo.matches]] : [[holds, matches]];
  if (parts.some(([hold, n]) => n < 0 || n > hold.reduce((sum, h) => sum + h, 0))) return { ok: false, problems: [NO_SPLIT] };
  const share = input.split?.perDay ?? parts.flatMap(([hold, n]) => shareOut(hold, n));
  const early = startTimes(stretches, pace, matches, input.split?.pauseEvery, share);
  if (early.at.length < matches) return { ok: false, problems: [NO_SPLIT] };
  const mixed = input.split ? { starts: early, every: input.split.pauseEvery, tight: false } : mixTeams(stretches, pace, early, share);
  const at = mixed.starts.at;
  const fieldBusySec = pace.busyMs / 1000;
  const restSec = pace.restMs / 1000;
  const facts: ScheduleFitFacts = {
    teams: n,
    matchesPerTeam,
    matches,
    surrogates: matches * perMatch - n * matchesPerTeam,
    startTimes: have,
    spareStarts: have - matches,
    fieldsTogether: together,
    mixingPauses: mixed.every > 0 ? Math.floor((matches - 1) / mixed.every) : 0,
    fieldBusySec,
    restSec,
    days: dayFacts(clock, plans, mixed.starts, pace.busyMs, holds),
    stoppedBy,
    oneMore,
    says: [],
  };
  facts.says = factWords(facts, clock, input, limit, mixed.tight, perTeam(inTurns));

  const asked = {
    ...(input.minGapMatches !== undefined ? { minGapMatches: input.minGapMatches } : {}),
    ...(input.turnaroundMin !== undefined ? { turnaroundMin: input.turnaroundMin } : {}),
    ...(input.maxMatchesPerTeam !== undefined ? { maxMatchesPerTeam: input.maxMatchesPerTeam } : {}),
    ...(input.takeTurns !== undefined ? { takeTurns: input.takeTurns } : {}),
    ...(input.cycleOffered ? { cycleOffered: input.cycleOffered } : {}),
    ...(input.turnaroundOffered ? { turnaroundOffered: input.turnaroundOffered } : {}),
    ...(input.limitOffered ? { limitOffered: input.limitOffered } : {}),
  };
  const request: ScheduleRequest = {
    ...draft,
    matchesPerTeam,
    startAt: clock.write(at[0]!),
    // Later changes to the schedule note a team's matches closer than this.
    minGapMatches: together ? pace.fields * Math.ceil(pace.restMs / pace.cycleMs - 1e-6) - 1 : Math.max(0, Math.ceil(pace.restMs / pace.spacingMs - 1e-6) - 1),
    fit: { days, matchSec: input.matchSec, fieldBusySec, restSec, ...asked },
  };
  return { ok: true, plan: { request, timing: { starts: at.map((t) => clock.write(t)), nextOk: nextAllowed(at, pace.restMs), rested: restedMatches(at, pace.restMs) }, facts, split: { perDay: share, pauseEvery: mixed.every } } };
}

function factWords(f: ScheduleFitFacts, clock: Clock, input: ScheduleFitInput, limit: number, tight: boolean, inTurns: number): string[] {
  const out = [`${count(f.matchesPerTeam, 'match', 'matches')} per team, ${count(f.matches, 'match', 'matches')} in all.`];
  if (f.surrogates > 0) out.push(`${count(f.surrogates, 'team plays', 'teams play')} one extra match as a surrogate, because the teams do not divide evenly.`);
  f.days.forEach((d, i) => {
    const name = f.days.length > 1 ? `Day ${i + 1}: ` : '';
    out.push(d.lastStart && d.lastEnd ? `${name}${count(d.matches, 'match', 'matches')}, the last at ${clock.say(Date.parse(d.lastStart))}, off the field by ${clock.say(Date.parse(d.lastEnd))}.` : `${name}no matches, ${d.why === 'time' ? 'because not one fits in its times' : `because there are only ${count(f.matches, 'match', 'matches')} in all`}.`);
  });
  out.push(`A match holds its field for ${minutes(f.fieldBusySec)} (the match and the reset), and is off it before a break or the end of the day.`);
  if (f.fieldsTogether) out.push(`Fields start their matches at the same time. Taking turns would give ${count(inTurns, 'match', 'matches')} per team.`);
  if (f.oneMore) out.push(oneMoreWords(f.oneMore, f.stoppedBy, input.resetSec));
  else out.push(f.stoppedBy === 'limit' ? `The limit of ${count(limit, 'match', 'matches')} per team stops it there.` : `OpenArena schedules at most ${MOST_MATCHES_PER_TEAM} matches per team.`);
  if (f.spareStarts > 0) out.push(`${count(f.spareStarts, 'start time is', 'start times are')} left over.`);
  if (f.mixingPauses > 0) out.push(`${count(f.mixingPauses, 'short wait is', 'short waits are')} added from the spare time, so the same teams do not always play together.`);
  else if (tight) out.push('The team rest leaves little room to mix teams, so partners may repeat. A shorter team rest or fewer matches per team helps.');
  return out;
}

/** More steps than this improve little and keep the desk waiting. */
const MOST_STEPS = 1_500_000;

export type FitResult = { ok: true; draft: ScheduleDraft } | { ok: false; problems: string[] };

/** Deals the teams for a plan, stopping between slices so the caller can do other work. */
export function* scheduleFitSteps(plan: ScheduleFitPlan, shape: ScheduleShape, options: GenerateOptions = {}): Generator<void, ScheduleDraft> {
  const steps = Math.min(options.iterations ?? MOST_STEPS, MOST_STEPS, 50_000 + plan.facts.matches * shape.sideIds.length * shape.teamsPerSide * 6_000);
  const draft = yield* scheduleSteps(plan.request, shape, { ...options, iterations: steps }, plan.timing);
  return { ...draft, fit: plan.facts };
}

/** Fits and generates in one go. The core runs the steps in slices instead. */
export function generateScheduleFit(input: ScheduleFitInput, shape: ScheduleShape, options: GenerateOptions = {}): FitResult {
  const r = planScheduleFit(input, shape);
  return r.ok ? { ok: true, draft: runSteps(scheduleFitSteps(r.plan, shape, options)) } : r;
}

/** The days a qualification draft was made for and leaves empty. Qualification is played on every day, so somebody must say yes to that. */
export const emptyDays = ({ request, fit }: Pick<ScheduleDraft, 'request' | 'fit'>): string[] =>
  request.level !== 'qualification' ? [] : (fit?.days ?? []).flatMap((d, i) => (d.matches > 0 ? [] : [differsWords.empty(request.fit?.days[i]?.firstMatchAt.slice(0, 10) ?? `day ${i + 1}`)]));

/** Where a draft goes another way than the event's settings, because somebody typed other numbers for it. */
export function draftDiffers(draft: Pick<ScheduleDraft, 'request' | 'fit' | 'quality'>, set: Pick<ScheduleSettings, 'matchesPerTeam' | 'restMin'>): string[] {
  const { matchesPerTeam: each, fit } = draft.request;
  const out = emptyDays(draft);
  // Fewer because the time ran out is no choice of anybody.
  if (each !== set.matchesPerTeam && !(each < set.matchesPerTeam && fit && draft.fit?.stoppedBy !== 'limit')) out.push(differsWords.matches(each, set.matchesPerTeam));
  const typed = fit?.turnaroundMin;
  const rest = typed ?? draft.quality.find((q) => q.rule === 'minTurnaround')?.worst;
  // With no minutes of rest typed, more rest than asked for is no difference.
  if (rest !== undefined && (typed !== undefined ? rest !== set.restMin : rest < set.restMin)) out.push(differsWords.rest(rest, set.restMin));
  return out;
}

export const differsWords = {
  empty: (date: string): string => `This schedule has no qualification match on ${date}.`,
  matches: (each: number, set: number): string => `This schedule has ${count(each, 'match', 'matches')} for each team. The Event page says ${set}.`,
  rest: (min: number, set: number): string => `This schedule gives teams ${count(min, 'minute', 'minutes')} of rest. The Event page says ${set}.`,
};
