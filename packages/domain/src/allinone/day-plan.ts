/**
 * The day plan: what the host answers about the event's days, the blocks
 * around the qualification matches, and how long each one takes. It is one
 * plain object, saved whole. day-solve.ts turns it into times.
 */

import { matchLengthSec, type SlotRef, type PlayoffFormat, type SeasonPack } from '@openarena/schemas';
import type { OpenArenaState } from '../state.js';
import { withByes } from './bracket-byes.js';
import { playoffBreaks } from './playoff-times.js';
import type { ScheduleShape } from './schedule-gen.js';
import { selectionSettings } from './selection-run.js';

export type FunWho = 'robots' | 'people';
export type DayBlockKind = 'ceremony' | 'fieldOpen' | 'practice' | 'lunch' | 'break' | 'fun' | 'packUp' | 'own';

export type DayPlace =
  /** Before the day's first match, in list order, ending when it starts. */
  | { at: 'start'; day: number }
  | { at: 'time'; day: number; time: string }
  /** After a qualification match. `day`: the day a lunch is for, because the match can move to another one. */
  | { at: 'match'; number: number; day?: number }
  /** Inside a lunch block. */
  | { at: 'lunch'; block: string }
  | { at: 'dayEnd'; day: number }
  | { at: 'qualEnd' }
  /** Between alliance selection and the playoffs. */
  | { at: 'selection' }
  /** In the break before a playoff match, by its bracket id. */
  | { at: 'playoff'; before: string }
  | { at: 'end' };

export interface DayBlock {
  id: string;
  kind: DayBlockKind;
  title: string;
  place: DayPlace;
  /** Minutes. A fun block works its own out. */
  min: number;
  fun?: { who: FunWho; count: number };
  /** A break of one press at the desk, and when that was, in ms: it begins then, also while a field is not clear yet. The next START of any match ends it for good. */
  pressed?: number;
}

export interface DayTimes {
  date: string;
  doors: string | null;
  first: string;
  stop: string;
  closes: string | null;
}

/** An award's place in the day. Never a winner: this plan is printed and saved. */
export interface DayAward {
  id: string;
  title: string;
  to: 'team' | 'alliance' | 'person';
  min: number;
  /** The playoff match it comes before, or null for the end of the day. */
  before: string | null;
}

export interface DayPlan {
  v: 1;
  /** How many teams the host expects, until the list is there. */
  teams: number;
  days: DayTimes[];
  /** Seconds from one start to the next on one field. */
  cycleSec: number;
  /** A team's least rest between qualification matches, in minutes. */
  restMin: number;
  /** Minutes a day held back for delays. Null: 10 when that costs no match. */
  keepFreeMin: number | null;
  mostEach: number | null;
  blocks: DayBlock[];
  /** `apart`: the days before the playoffs that the host chose, while there are fewer than that. */
  selection: { day: number; at: string | null; beforeMin: number; pickSec: number[]; gapMin: number; apart?: number } | null;
  playoffs: { day: number; at: string | null; formatId: string; cycleSec: number; breaks: Record<string, number> } | null;
  awards: DayAward[];
  /** The closing awards do not start before this. */
  awardsAt: string | null;
  /** Fun matches go inside lunch. */
  funInLunch: boolean;
  crewLunchMin: number;
  /** A late day never goes below these. */
  least: { breakMin: number; awardMin: number };
}

/** What the season and the event settings give the planner. */
export interface DaySeason {
  /** Two robots a side, as the profile says: shorter times between matches, and rest is counted from the end of a match. */
  small: boolean;
  matchSec: number;
  resetSec: number;
  shape: ScheduleShape;
  perMatch: number;
  playoffRestMin: number;
  formats: PlayoffFormat[];
  picks: number;
  countByTeams: Array<[number, number, number]>;
  fieldIds: string[];
  timeZone: string;
  /** What the event settings, or the selection that runs, say about alliance selection. The plan keeps no other answer. */
  event?: { alliances: number | null; formatId: string | null; pickSec: number[] | null; breakSec: number; /** What the host set for the matches. Null: nothing, so the plan's own answers count. */ matchesPerTeam: number | null; restMin: number | null; /** The first and last day of the event. Null once the schedule is published: its days stay. */ dates: [string, string] | null };
}

const ruled = (state: Pick<OpenArenaState, 'event'>, key: string): number | null => {
  const value = state.event.rules?.[key];
  return typeof value === 'number' ? value : null;
};

/** The rest a new plan starts with when the event settings have none of their own. */
export const PLAN_REST_MIN = 10;

export function daySeason(pack: SeasonPack, shape: ScheduleShape, event: { fields: Array<{ fieldId: string }>; timeZone: string }, state?: Pick<OpenArenaState, 'event' | 'playoffs' | 'schedule'>): DaySeason {
  const set = state?.event.settings;
  const now = state && pack.alliances ? selectionSettings(state, pack) : null;
  return {
    small: shape.teamsPerSide < 3,
    matchSec: matchLengthSec(pack),
    resetSec: pack.fieldResetSec,
    shape,
    perMatch: shape.sideIds.length * shape.teamsPerSide,
    playoffRestMin: pack.schedule.playoffMinTurnaroundMin ?? pack.schedule.minTurnaroundMin,
    formats: withByes(pack).playoffFormats,
    picks: pack.alliances?.picksPerAlliance ?? 0,
    countByTeams: pack.alliances?.allianceCountByTeams ?? [],
    fieldIds: event.fields.length > 0 ? event.fields.map((f) => f.fieldId) : ['1'],
    timeZone: event.timeZone,
    ...(now
      ? {
          event: {
            alliances: state!.playoffs?.bracket.format?.alliances ?? state!.playoffs?.selection.run?.count ?? now.count,
            formatId: state!.playoffs?.bracket.format?.id ?? state!.playoffs?.selection.formatId ?? state!.event.settings?.playoffFormat ?? null,
            // With no pick clock the plan's own seconds are only a guess of how long a pick takes.
            pickSec: now.clockOn ? now.pickSec : null,
            breakSec: now.breakSec,
            matchesPerTeam: ruled(state!, 'schedule.matchesPerTeam'),
            restMin: ruled(state!, 'schedule.restMin'),
            dates: set?.startDate && set.endDate && !state!.schedule.publishedLevels.includes('qualification') ? [set.startDate, set.endDate] : null,
          },
        }
      : {}),
  };
}

// ---------------------------------------------------------------------------
// Lengths, in seconds
// ---------------------------------------------------------------------------

/** How long fun matches take. The page, the plan and a late day all read this one table. */
export const FUN_TIMES = {
  robots: { set: 240, setEach: true, each: 253, close: 0, spare: 300 },
  robotsFtc: { set: 240, setEach: true, each: 248, close: 0, spare: 300 },
  people: { set: 600, setEach: false, each: 660, close: 300, spare: 300 },
} as const;

const FUN_PUBLISH_SEC = 180;

export function funSec(who: FunWho, count: number, small: boolean): number {
  const f = FUN_TIMES[who === 'people' ? 'people' : small ? 'robotsFtc' : 'robots'];
  return count <= 0 ? 0 : (f.setEach ? count * (f.set + f.each) : f.set + count * f.each) + f.close + f.spare;
}

/** Each round is alliances x (pick clock + 0:15), with a break between rounds. */
export function selectionSec(alliances: number, pickSec: readonly number[], breakSec = 120): number {
  return pickSec.reduce((sum, clock) => sum + alliances * (clock + 15), 0) + Math.max(0, pickSec.length - 1) * breakSec;
}

export function blockSec(plan: DayPlan, block: DayBlock, s: DaySeason): number {
  if (block.fun) {
    // The bracket is published after the selection the plan counts on, so robots that play next to it need more time.
    const wait = block.fun.who === 'robots' && block.fun.count > 0 && (block.place.at === 'selection' || block.place.at === 'playoff') ? FUN_PUBLISH_SEC : 0;
    return funSec(block.fun.who, block.fun.count, s.small) + wait;
  }
  if (block.kind !== 'lunch') return block.min * 60;
  const inside = funInLunchSec(plan, block.id, s);
  // The crew keeps its own break in one piece, so a lunch that is too short grows.
  return inside > 0 ? Math.max(block.min, Math.ceil(inside / 60 - 1e-6) + plan.crewLunchMin) * 60 : block.min * 60;
}

export function funInLunchSec(plan: DayPlan, lunchId: string, s: DaySeason): number {
  return plan.blocks.filter((b) => b.place.at === 'lunch' && b.place.block === lunchId).reduce((sum, b) => sum + blockSec(plan, b, s), 0);
}

// ---------------------------------------------------------------------------
// Playoffs
// ---------------------------------------------------------------------------

export function dayFormat(plan: DayPlan, s: DaySeason): PlayoffFormat | null {
  return (plan.playoffs && s.formats.find((f) => f.id === plan.playoffs!.formatId)) ?? null;
}

/** The bracket the event settings ask for, or the official one for this many teams. */
export function eventFormat(teams: number, s: DaySeason): PlayoffFormat | null {
  const own = s.event?.alliances ? s.formats.filter((f) => f.alliances === s.event!.alliances) : [];
  return own.find((f) => f.id === s.event!.formatId) ?? own[0] ?? formatForTeams(teams, s);
}

/** The plan on the event's dates, when one of its days is outside them. The days keep their distance. */
function onEventDates(plan: DayPlan, s: DaySeason): DayPlan {
  const [start, end] = s.event?.dates ?? [];
  const first = plan.days[0]!.date;
  if (!start || !end || first === start || plan.days.every((d) => d.date >= start && d.date <= end)) return plan;
  const by = Date.parse(start) - Date.parse(first);
  return { ...plan, days: plan.days.map((d) => ({ ...d, date: new Date(Date.parse(d.date) + by).toISOString().slice(0, 10) })) };
}

/** The plan with the dates, the alliances and the pick clock of the event settings, so the two never say different things. The same object when they agree. */
export function followSettings(saved: DayPlan, s: DaySeason): DayPlan {
  const plan = onEventDates(saved, s);
  if (!s.event || !plan.playoffs || !plan.selection) return plan;
  const format = eventFormat(plan.teams, s);
  const next = format && format.id !== plan.playoffs.formatId ? setPlayoffs(plan, s, format.id, plan.playoffs.day, plan.selection.day) : plan;
  const want = s.event.pickSec;
  const pickSec = want && Array.from({ length: s.picks }, (_, i) => want[i] ?? want[want.length - 1] ?? 45);
  return !pickSec || pickSec.join() === next.selection!.pickSec.join() ? next : { ...next, selection: { ...next.selection!, pickSec } };
}

/** The season's bracket for this many teams, or the largest it has below that. */
export function formatForTeams(teams: number, s: DaySeason): PlayoffFormat | null {
  const want = s.countByTeams.find(([min, max]) => teams >= min && teams <= max)?.[2] ?? 0;
  return [...s.formats].sort((a, b) => b.alliances - a.alliances).find((f) => f.alliances <= want) ?? null;
}

const feeds = (ref: SlotRef): string | null => ('winnerOf' in ref ? ref.winnerOf : 'loserOf' in ref ? ref.loserOf : null);

/** The bracket's matches as planned: the finals that may be played before overtime, and overtime apart. */
export function plannedPlayoffs(format: PlayoffFormat): { matches: PlayoffFormat['matches']; finals: string[]; overtime: number } {
  const last = format.matches[format.matches.length - 1]!;
  const same = JSON.stringify([last.red, last.blue]);
  const finals = format.matches.filter((m) => JSON.stringify([m.red, m.blue]) === same).map((m) => m.id);
  const planned = format.kind === 'singleElimination' ? 1 : format.finals?.endsWhen === 'secondLoss' ? 2 : 3;
  const extra = new Set(finals.slice(planned));
  return { matches: format.matches.filter((m) => !extra.has(m.id)), finals: finals.slice(0, planned), overtime: extra.size };
}

/** "FINAL 2" or "MATCH 13". */
export function playoffName(format: PlayoffFormat, id: string): string {
  const final = plannedPlayoffs(format).finals.indexOf(id);
  return final >= 0 ? `FINAL ${final + 1}` : `MATCH ${id.replace(/\D/g, '')}`;
}

/** The season's breaks before each match. Where it has none between finals, 15 minutes. */
export function officialBreaks(format: PlayoffFormat): Record<string, number> {
  const { finals, matches } = plannedPlayoffs(format);
  const out: Record<string, number> = {};
  for (const m of matches) if (m.breakBeforeMin) out[m.id] = m.breakBeforeMin;
  for (const id of finals.slice(1)) out[id] ??= 15;
  return out;
}

export interface PlayoffTime {
  id: string;
  start: number;
  /** When the field is clear (FRC) or the result is out (FTC). */
  over: number;
  /** When its break starts, if it has one. */
  breakFrom?: number;
  ifNeeded: boolean;
}

/** Minutes the matches before a break take beyond the clock: FRC until the field is clear, FTC until the result is out. */
const afterMatchSec = (s: DaySeason): number => (s.small ? 30 : s.resetSec);

/** Awards, then nothing: what stands in the break before a playoff match, in seconds. */
export function breakContentSec(plan: DayPlan, before: string, s: DaySeason): number {
  const fun = plan.blocks.filter((b) => b.place.at === 'playoff' && b.place.before === before).reduce((sum, b) => sum + blockSec(plan, b, s), 0);
  return fun + plan.awards.filter((a) => a.before === before).reduce((sum, a) => sum + a.min * 60, 0);
}

export interface PlayoffLive {
  now: number;
  /** When a bracket match really started, by id. */
  played: Readonly<Record<string, number>>;
  /** The start its teams were told, for a bracket match that waits. */
  given?: Readonly<Record<string, number>>;
  /** Decided: what is left is not played. */
  decided: boolean;
}

/**
 * When each playoff match starts: the latest of the pace, the end of the
 * break before it, and the rest of the alliances the bracket sends there.
 */
export function playoffTimes(plan: DayPlan, s: DaySeason, startMs: number, blocked: ReadonlyArray<{ from: number; to: number; pressed?: true }> = [], live?: PlayoffLive): PlayoffTime[] {
  const format = dayFormat(plan, s);
  if (!plan.playoffs || !format) return [];
  const { matches, finals } = plannedPlayoffs(format);
  const overMs = (s.matchSec + afterMatchSec(s)) * 1000;
  const restFromMs = s.small ? overMs : s.matchSec * 1000;
  const restMs = s.playoffRestMin * 60_000;
  const at = new Map<string, number>();
  const out: PlayoffTime[] = [];
  for (const m of matches) {
    const really = live?.played[m.id];
    const prev = out[out.length - 1];
    if (live?.decided && really === undefined) continue;
    let t = prev ? prev.start + plan.playoffs.cycleSec * 1000 : startMs;
    let breakFrom: number | undefined;
    const pause = Math.max((plan.playoffs.breaks[m.id] ?? 0) * 60, breakContentSec(plan, m.id, s));
    if (prev && pause > 0) {
      breakFrom = prev.over;
      t = Math.max(t, prev.over + pause * 1000);
    }
    const final = finals.indexOf(m.id);
    for (const from of [feeds(m.red), feeds(m.blue), final > 0 ? finals[final - 1]! : null]) if (from && at.has(from)) t = Math.max(t, at.get(from)! + restFromMs + restMs);
    for (const b of blocked) if (t + overMs > b.from && t < b.to) t = b.to;
    if (live) t = really ?? Math.max(t, live.now, live.given?.[m.id] ?? -Infinity);
    // One that waits already stays behind a break of one press too.
    if (really === undefined) for (const b of blocked) if (b.pressed && t + overMs > b.from && t < b.to) t = b.to;
    at.set(m.id, t);
    out.push({ id: m.id, start: t, over: t + overMs, ...(breakFrom !== undefined ? { breakFrom } : {}), ifNeeded: finals.length > 1 && final === finals.length - 1 });
  }
  return out;
}

/** How much longer the playoffs take when every overtime match and one replay are played. */
export function playoffsLongerSec(plan: DayPlan, s: DaySeason): number {
  const format = dayFormat(plan, s);
  if (!format) return 0;
  const over = s.matchSec + afterMatchSec(s);
  return plannedPlayoffs(format).overtime * (15 * 60 + over) + (s.small ? s.playoffRestMin * 60 : 600) + s.matchSec;
}

// ---------------------------------------------------------------------------
// A first plan, and changes to it
// ---------------------------------------------------------------------------

const DAY_MS = 86_400_000;
export const MOST_DAYS = 5;

const FIRST_AWARDS: Array<[string, DayAward['to']]> = [
  ['Team spirit', 'team'],
  ['Creative design', 'team'],
  ['Best autonomous', 'team'],
  ['Helping hand', 'person'],
  ['Heart of the event', 'team'],
  ['Finalists', 'alliance'],
  ['Winners', 'alliance'],
];

export const nextDate = (date: string): string => new Date(Date.parse(`${date}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);

const newId = (used: readonly { id: string }[], stem: string): string => {
  let n = 1;
  while (used.some((x) => x.id === `${stem}${n}`)) n += 1;
  return `${stem}${n}`;
};

/** A full plan from the event's dates and team count alone. Every answer can be changed. */
export function firstDayPlan(s: DaySeason, event: { startDate: string; endDate: string; teams: number }): DayPlan {
  const dates = [event.startDate];
  while (dates.length < MOST_DAYS && dates[dates.length - 1]! < event.endDate) dates.push(nextDate(dates[dates.length - 1]!));
  const teams = event.teams >= s.perMatch ? event.teams : 24;
  const format = formatForTeams(teams, s);
  const last = dates.length - 1;
  const plan: DayPlan = {
    v: 1,
    teams,
    days: dates.map((date) => ({ date, doors: '08:00', first: '09:00', stop: '17:00', closes: null })),
    cycleSec: Math.max(s.matchSec + 60, (s.small ? 360 : 420) * s.fieldIds.length),
    restMin: s.event?.restMin ?? PLAN_REST_MIN,
    keepFreeMin: null,
    mostEach: s.event?.matchesPerTeam ?? null,
    blocks: [],
    selection: null,
    playoffs: null,
    awards: FIRST_AWARDS.map(([title, to], i) => ({ id: `a${i + 1}`, title, to, min: 3, before: null })),
    awardsAt: null,
    funInLunch: true,
    crewLunchMin: 30,
    least: { breakMin: 5, awardMin: 2 },
  };
  const withPlayoffs = format ? setPlayoffs(plan, s, format.id, last, last) : plan;
  return withLunches(withPlayoffs, 60);
}

/** The event settings that a plan has its own copy of. */
export interface PlanSettings {
  each: number | null;
  rest: number | null;
  /** Minutes before each playoff match, by bracket. */
  breaks: Record<string, Record<string, number>>;
  /** Days from the first event date to the last. Null once the schedule is published. */
  days: number | null;
}

export function planSettings(s: DaySeason | null): PlanSettings {
  const [start, end] = s?.event?.dates ?? [];
  return {
    each: s?.event?.matchesPerTeam ?? null,
    rest: s?.event?.restMin ?? null,
    breaks: Object.fromEntries((s?.formats ?? []).map((f) => [f.id, Object.fromEntries(Object.entries(playoffBreaks([f], f.id)).map(([id, ms]) => [id, ms / 60_000]))])),
    days: start && end ? Math.min(MOST_DAYS, Math.round((Date.parse(end) - Date.parse(start)) / DAY_MS) + 1) : null,
  };
}

/** The plan with each setting that changed from `was` to `now`. Every other answer stays. The same object when nothing did. */
export function takeSettings(plan: DayPlan, was: PlanSettings, now: PlanSettings): DayPlan {
  const [before, after] = [was, now].map((x) => x.breaks[plan.playoffs?.formatId ?? ''] ?? {}) as [Record<string, number>, Record<string, number>];
  const breaks = [...new Set([...Object.keys(before), ...Object.keys(after)])].filter((id) => before[id] !== after[id]);
  if (was.each === now.each && was.rest === now.rest && breaks.length === 0) return plan;
  return {
    ...plan,
    ...(was.each === now.each ? {} : { mostEach: now.each }),
    ...(was.rest === now.rest ? {} : { restMin: now.rest ?? PLAN_REST_MIN }),
    ...(plan.playoffs && breaks.length > 0 ? { playoffs: { ...plan.playoffs, breaks: { ...plan.playoffs.breaks, ...Object.fromEntries(breaks.map((id) => [id, after[id] ?? 0])) } } } : {}),
  };
}

/** Answers given before the plan is saved, with every setting that changed since, the number of event days too. */
export function answersNow(plan: DayPlan, was: PlanSettings, now: PlanSettings): DayPlan {
  const next = takeSettings(plan, was, now);
  return now.days === null || now.days === was.days || now.days === next.days.length ? next : setDayCount(next, now.days);
}

/** The blocks of a worked out plan, which say on what day one after a match falls. */
type Solved = ReadonlyArray<{ id: string; day: number }>;

const lunchPlace = (plan: DayPlan, day: number): DayPlace => (plan.days.length > 1 && plan.selection?.day === day && plan.playoffs?.day === day ? { at: 'selection' } : { at: 'time', day, time: '12:00' });

/** One lunch a day: at noon, or after selection when that day has the playoffs too and is not the only one. */
export function withLunches(plan: DayPlan, min: number, solved: Solved = []): DayPlan {
  const blocks = [...plan.blocks];
  plan.days.forEach((_, day) => {
    if (lunchOf({ ...plan, blocks }, day, solved)) return;
    blocks.push({ id: newId(blocks, 'lunch'), kind: 'lunch', title: 'Lunch', min, place: lunchPlace(plan, day) });
  });
  return { ...plan, blocks };
}

export function lunchOf(plan: DayPlan, day: number, solved: Solved = []): DayBlock | undefined {
  return plan.blocks.find((b) => b.kind === 'lunch' && blockDay(plan, b, solved) === day);
}

/** The day of a block, or undefined for one after a match when the plan is not worked out. */
function blockDay(plan: DayPlan, b: DayBlock, solved: Solved): number | undefined {
  if ('day' in b.place && b.place.day !== undefined) return b.place.day;
  return b.place.at === 'selection' ? plan.selection?.day : solved.find((x) => x.id === b.id)?.day;
}

/**
 * A lunch after a match stays on its own day. When that match is gone, or is played on another day now, the lunch goes
 * to its usual place, and `moved` names it. `solved` is where the blocks of this plan fall.
 */
export function lunchesOnTheirDays(plan: DayPlan, solved: ReadonlyArray<{ id: string; day: number; moved?: boolean }>): { plan: DayPlan; moved: Array<{ title: string; day: number; number: number; place: DayPlace }> } {
  const at = (b: DayBlock) => solved.find((x) => x.id === b.id);
  const lunches = plan.blocks.filter((b) => b.kind === 'lunch');
  const own = (b: DayBlock): number | undefined => (b.place.at === 'match' ? b.place.day : at(b)?.day);
  const taken = new Set(lunches.map(own));
  const moved: ReturnType<typeof lunchesOnTheirDays>['moved'] = [];
  const places = new Map<string, DayPlace>();
  for (const b of lunches) {
    const now = at(b);
    if (b.place.at !== 'match' || !now) continue;
    let day = b.place.day;
    if (day === undefined) {
      // A plan of an older version does not say the day. Two lunches on one day show that this one came from a day without.
      const free = plan.days.map((_, i) => i).filter((i) => !taken.has(i));
      day = free.length === 0 || free.includes(now.day) ? now.day : free.reduce((best, i) => (Math.abs(i - now.day) < Math.abs(best - now.day) ? i : best));
      taken.add(day);
    }
    const stays = day === now.day && !now.moved;
    const place: DayPlace = stays ? { ...b.place, day } : lunchPlace(plan, day);
    if (!stays) moved.push({ title: b.title, day, number: b.place.number, place });
    if (!stays || b.place.day === undefined) places.set(b.id, place);
  }
  return places.size === 0 ? { plan, moved } : { plan: { ...plan, blocks: plan.blocks.map((b) => (places.has(b.id) ? { ...b, place: places.get(b.id)! } : b)) }, moved };
}

/** What a change of the days, the teams or the playoffs did to blocks that somebody placed, in plain sentences. Lunches are said by the plan itself. */
export function movedWords(before: DayPlan, after: DayPlan): string[] {
  return after.blocks.flatMap((b) => {
    const was = before.blocks.find((x) => x.id === b.id)?.place;
    const { place } = b;
    if (b.kind === 'lunch' || !was || JSON.stringify(was) === JSON.stringify(place)) return [];
    if (place.at === 'lunch') return [`${b.title} went to another lunch.`];
    if ('day' in place && place.day !== undefined) return [`${b.title} is on day ${place.day + 1} now.`];
    return place.at === 'end' ? [`${b.title} is at the end now.`] : [];
  });
}

/** Another day for the playoffs. Selection keeps its distance to them, as far as there are days before. */
export function movePlayoffs(plan: DayPlan, s: DaySeason, formatId: string, day: number): DayPlan {
  const apart = apartOf(plan);
  return withApart(moveSelection(plan, s, formatId, day, Math.max(0, day - apart)), apart);
}

/** How many days before the playoffs the host wants selection. */
const apartOf = (plan: DayPlan): number => (plan.playoffs && plan.selection ? (plan.selection.apart ?? plan.playoffs.day - plan.selection.day) : 0);

/** Remembers that distance while the playoffs come too early for it, so it is back once they move again. */
function withApart(plan: DayPlan, apart: number): DayPlan {
  if (!plan.playoffs || !plan.selection) return plan;
  const { apart: _was, ...selection } = plan.selection;
  return { ...plan, selection: { ...selection, ...(plan.playoffs.day - selection.day < apart ? { apart } : {}) } };
}

/** Selection and the playoffs on their days. A lunch after selection trades places with the lunch of the day that selection goes to. */
export function moveSelection(plan: DayPlan, s: DaySeason, formatId: string, playoffDay: number, day: number): DayPlan {
  const next = withApart(setPlayoffs(plan, s, formatId, playoffDay, day), 0);
  const from = plan.selection?.day;
  const old = plan.blocks.find((b) => b.kind === 'lunch' && b.place.at === 'selection');
  if (!old || from === undefined || from === day) return next;
  const there = playoffDay === day ? plan.blocks.find((b) => b.kind === 'lunch' && (b.place.at === 'time' || b.place.at === 'match') && b.place.day === day) : undefined;
  const time = there?.place.at === 'time' ? there.place.time : '12:00';
  return { ...next, blocks: next.blocks.map((b): DayBlock => (b.id === old.id ? { ...b, place: { at: 'time', day: from, time } } : b.id === there?.id ? { ...b, place: { at: 'selection' } } : b)) };
}

/** Puts the playoffs and alliance selection on their days, or takes both out. Blocks and awards in a break that is gone go to the end. */
export function setPlayoffs(plan: DayPlan, s: DaySeason, formatId: string | null, playoffDay: number, selectionDay: number): DayPlan {
  const format = s.formats.find((f) => f.id === formatId);
  if (!format) {
    const lost = (b: DayBlock): DayBlock => (b.place.at === 'playoff' ? { ...b, place: { at: 'end' } } : b.place.at === 'selection' ? { ...b, place: { at: 'time', day: plan.selection?.day ?? 0, time: '12:00' } } : b);
    return { ...plan, selection: null, playoffs: null, blocks: plan.blocks.map(lost), awards: plan.awards.map((a) => ({ ...a, before: null })) };
  }
  const known = new Set(plannedPlayoffs(format).matches.map((m) => m.id));
  const same = plan.playoffs?.formatId === format.id;
  return {
    ...plan,
    selection: { ...(plan.selection ?? { at: null, beforeMin: s.small ? 10 : 8, pickSec: Array.from({ length: s.picks }, (_, i) => (s.small ? 30 : i === 0 ? 45 : 90)), gapMin: 15 }), day: selectionDay },
    playoffs: { ...(plan.playoffs ?? { at: null, cycleSec: s.small ? 360 : 540 }), day: playoffDay, formatId: format.id, breaks: same ? plan.playoffs!.breaks : officialBreaks(format) },
    blocks: plan.blocks.map((b) => (b.place.at === 'playoff' && !known.has(b.place.before) ? { ...b, place: { at: 'end' } } : b)),
    awards: plan.awards.map((a) => (a.before && !known.has(a.before) ? { ...a, before: null } : a)),
  };
}

/** Another number of days. Everything on a day that is gone moves to the last one. */
export function setDayCount(was: DayPlan, count: number, solved: Solved = []): DayPlan {
  const { plan } = lunchesOnTheirDays(was, solved);
  const days = plan.days.slice(0, count);
  while (days.length < count) days.push({ ...days[days.length - 1]!, date: nextDate(days[days.length - 1]!.date) });
  const last = count - 1;
  const wasLast = plan.days.length - 1;
  const move = (day: number): number => (day === wasLast ? last : Math.min(day, last));
  const apart = apartOf(plan);
  const selectionDay = plan.selection && Math.max(0, move(plan.playoffs?.day ?? plan.selection.day) - apart);
  const lunchDay = (b: DayBlock): number => (b.place.at === 'selection' ? (selectionDay ?? last) : Math.min(blockDay(plan, b, solved) ?? last, last));
  const next: DayPlan = {
    ...plan,
    days,
    selection: plan.selection && { ...plan.selection, day: selectionDay! },
    playoffs: plan.playoffs && { ...plan.playoffs, day: move(plan.playoffs.day) },
    blocks: plan.blocks
      .map((b): DayBlock => ('day' in b.place && b.place.day !== undefined ? { ...b, place: { ...b.place, day: Math.min(b.place.day, last) } } : b))
      // One lunch a day.
      .filter((b, i, all) => b.kind !== 'lunch' || all.findIndex((x) => x.kind === 'lunch' && lunchDay(x) === lunchDay(b)) === i),
  };
  const kept = new Set(next.blocks.map((b) => b.id));
  const lunch = next.blocks.find((b) => b.kind === 'lunch');
  const blocks = next.blocks.map((b): DayBlock => (b.place.at === 'lunch' && !kept.has(b.place.block) ? { ...b, place: lunch ? { at: 'lunch', block: lunch.id } : { at: 'end' } } : b));
  return withLunches(withApart({ ...next, blocks }, apart), lunch?.min ?? 60, solved);
}

export function funCount(plan: DayPlan, who: FunWho): number {
  return plan.blocks.reduce((sum, b) => sum + (b.fun?.who === who ? b.fun.count : 0), 0);
}

const FUN_TITLES: Record<FunWho, string> = { robots: 'Mentor matches', people: 'Human player matches' };

/**
 * Sets how many fun matches there are. New ones go inside a lunch: the one
 * that has to grow the least. Without a lunch, or when the host wants lunch
 * left alone, they go to the end of the first day.
 */
export function setFunCount(plan: DayPlan, s: DaySeason, who: FunWho, count: number): DayPlan {
  let next = plan;
  for (let have = funCount(next, who); have > count; have -= 1) {
    const lastFun = [...next.blocks].reverse().find((b) => b.fun?.who === who)!;
    next = cutFun(next, lastFun.id);
  }
  for (let have = funCount(next, who); have < count; have += 1) next = addFun(next, s, who);
  return next;
}

/** One match less in a fun block. The last one takes the block with it. */
export function cutFun(plan: DayPlan, id: string): DayPlan {
  return { ...plan, blocks: plan.blocks.flatMap((b) => (b.id !== id || !b.fun ? [b] : b.fun.count > 1 ? [{ ...b, fun: { ...b.fun, count: b.fun.count - 1 } }] : [])) };
}

function addFun(plan: DayPlan, s: DaySeason, who: FunWho): DayPlan {
  const lunches = plan.funInLunch ? plan.blocks.filter((b) => b.kind === 'lunch') : [];
  const places: DayPlace[] = lunches.length > 0 ? lunches.map((l) => ({ at: 'lunch', block: l.id })) : [plan.days.length > 1 ? { at: 'dayEnd', day: 0 } : plan.playoffs ? { at: 'qualEnd' } : { at: 'end' }];
  const tries = places.map((place) => {
    const same = plan.blocks.find((b) => b.fun?.who === who && JSON.stringify(b.place) === JSON.stringify(place));
    const next: DayPlan = same
      ? { ...plan, blocks: plan.blocks.map((b) => (b === same ? { ...b, fun: { who, count: b.fun!.count + 1 } } : b)) }
      : { ...plan, blocks: [...plan.blocks, { id: newId(plan.blocks, 'fun'), kind: 'fun', title: FUN_TITLES[who], min: 0, place, fun: { who, count: 1 } }] };
    const lunchSec = lunches.reduce((sum, l) => sum + blockSec(next, l, s), 0);
    return { next, lunchSec };
  });
  return tries.reduce((best, t) => (t.lunchSec < best.lunchSec ? t : best)).next;
}

/** Takes every fun match out and places them again. */
export function placeFunAgain(plan: DayPlan, s: DaySeason): DayPlan {
  const counts: Array<[FunWho, number]> = [['people', funCount(plan, 'people')], ['robots', funCount(plan, 'robots')]];
  return counts.reduce((p, [who, n]) => setFunCount(p, s, who, n), { ...plan, blocks: plan.blocks.filter((b) => !b.fun) });
}

export type AwardPlaces = 'end' | 'breaks' | 'none';

export function awardPlaces(plan: DayPlan): AwardPlaces {
  return plan.awards.length === 0 ? 'none' : plan.awards.some((a) => a.before) ? 'breaks' : 'end';
}

/** All awards at the end, or two in each playoff break that has room and no fun match. Awards for an alliance stay at the end. */
export function placeAwards(plan: DayPlan, s: DaySeason, where: AwardPlaces): DayPlan {
  if (where === 'none') return { ...plan, awards: [] };
  const awards = plan.awards.length > 0 ? plan.awards : FIRST_AWARDS.map(([title, to], i): DayAward => ({ id: `a${i + 1}`, title, to, min: 3, before: null }));
  const atEnd = { ...plan, awards: awards.map((a) => ({ ...a, before: null })) };
  const format = dayFormat(plan, s);
  if (where === 'end' || !format || !plan.playoffs) return atEnd;
  const { matches, finals } = plannedPlayoffs(format);
  const lastFinal = finals.length > 1 ? finals[finals.length - 1] : null;
  const rooms = matches.filter((m) => (plan.playoffs!.breaks[m.id] ?? 0) >= 15 && m.id !== lastFinal && breakContentSec(atEnd, m.id, s) === 0).slice(-3).flatMap((m) => [m.id, m.id]);
  return { ...atEnd, awards: atEnd.awards.map((a) => (a.to === 'alliance' ? a : { ...a, before: rooms.shift() ?? null })) };
}

/** The blocks before the first match that most events have. */
export function withOpening(plan: DayPlan, s: DaySeason): DayPlan {
  if (plan.blocks.some((b) => b.place.at === 'start')) return plan;
  const make = (id: string, kind: DayBlockKind, title: string, min: number): DayBlock => ({ id, kind, title, min, place: { at: 'start', day: 0 } });
  return { ...plan, blocks: [...(s.small ? [] : [make('open1', 'fieldOpen', 'Field open for teams', 30)]), make('meeting1', 'ceremony', "Drivers' meeting", 15), make('opening1', 'ceremony', 'Opening', 10), ...plan.blocks] };
}

const NEW_BLOCKS: Record<Exclude<DayBlockKind, 'fun' | 'lunch'>, { title: string; min: number; place: (day: number) => DayPlace }> = {
  break: { title: 'Break', min: 15, place: (day) => ({ at: 'time', day, time: '15:00' }) },
  ceremony: { title: 'Ceremony', min: 10, place: (day) => ({ at: 'start', day }) },
  fieldOpen: { title: 'Field open for teams', min: 30, place: (day) => ({ at: 'start', day }) },
  practice: { title: 'Practice', min: 30, place: (day) => ({ at: 'start', day }) },
  own: { title: 'Own block', min: 15, place: (day) => ({ at: 'time', day, time: '10:30' }) },
  packUp: { title: 'Pack up', min: 45, place: () => ({ at: 'end' }) },
};

/** A new block at its usual place. */
export function addBlock(plan: DayPlan, kind: Exclude<DayBlockKind, 'fun'>, day: number, solved: Solved = []): { plan: DayPlan; id: string } {
  if (kind === 'lunch') {
    const next = withLunches(plan, 60, solved);
    return { plan: next, id: lunchOf(next, day, solved)?.id ?? '' };
  }
  const n = NEW_BLOCKS[kind];
  const id = newId(plan.blocks, kind);
  return { plan: { ...plan, blocks: [...plan.blocks, { id, kind, title: n.title, min: n.min, place: n.place(day) }] }, id };
}

/** Takes a block out. A lunch gives its fun matches to another place first. */
export function removeBlock(plan: DayPlan, s: DaySeason, id: string): DayPlan {
  const block = plan.blocks.find((b) => b.id === id);
  if (!block) return plan;
  const inside = plan.blocks.filter((b) => b.place.at === 'lunch' && b.place.block === id);
  const rest = { ...plan, blocks: plan.blocks.filter((b) => b !== block && !inside.includes(b)) };
  return inside.reduce((p, b) => setFunCount(p, s, b.fun!.who, funCount(p, b.fun!.who) + b.fun!.count), rest);
}

// ---------------------------------------------------------------------------
// Reading a plan somebody sent
// ---------------------------------------------------------------------------

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const ID = /^[A-Za-z0-9_-]{1,24}$/;
const KINDS: readonly DayBlockKind[] = ['ceremony', 'fieldOpen', 'practice', 'lunch', 'break', 'fun', 'packUp', 'own'];

type Raw = Record<string, unknown>;
const isObject = (v: unknown): v is Raw => typeof v === 'object' && v !== null && !Array.isArray(v);

class Reader {
  readonly problems: string[] = [];

  number(v: unknown, what: string, min: number, max: number): number {
    if (typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max) return v;
    this.problems.push(`${what} must be a whole number from ${min} to ${max}.`);
    return min;
  }

  time(v: unknown, what: string): string {
    if (typeof v === 'string' && TIME.test(v)) return v;
    this.problems.push(`${what} is not a time.`);
    return '12:00';
  }

  maybeTime(v: unknown, what: string): string | null {
    return v === null || v === undefined ? null : this.time(v, what);
  }

  text(v: unknown, what: string): string {
    const t = typeof v === 'string' ? v.trim() : '';
    if (t.length === 0 || t.length > 40) this.problems.push(`${what} needs a name of at most 40 letters.`);
    return t.slice(0, 40);
  }

  id(v: unknown): string {
    if (typeof v === 'string' && ID.test(v)) return v;
    this.problems.push('A block or award has no id.');
    return '';
  }

  list(v: unknown, what: string, most: number): Raw[] {
    if (Array.isArray(v) && v.length <= most && v.every(isObject)) return v;
    this.problems.push(`The ${what} must be a list of at most ${most}.`);
    return [];
  }
}

/** The plan as it may be saved, or every reason it may not. Unknown members are left out. */
export function readDayPlan(value: unknown, s: DaySeason): { ok: true; plan: DayPlan } | { ok: false; problems: string[] } {
  if (!isObject(value) || value.v !== 1) return { ok: false, problems: ['This is not a day plan.'] };
  const r = new Reader();
  const days = r.list(value.days, 'days', MOST_DAYS).map((d, i): DayTimes => {
    const n = `Day ${i + 1}`;
    if (typeof d.date !== 'string' || !DATE.test(d.date) || Number.isNaN(Date.parse(d.date))) r.problems.push(`${n} needs a date.`);
    const first = r.time(d.first, `${n}: the first match`);
    const stop = r.time(d.stop, `${n}: the time the last thing ends`);
    const doors = r.maybeTime(d.doors, `${n}: the doors`);
    if (stop <= first) r.problems.push(`${n} ends before its first match. Check the times.`);
    if (doors && doors > first) r.problems.push(`${n}: the doors open after the first match. Check the times.`);
    return { date: String(d.date), doors, first, stop, closes: r.maybeTime(d.closes, `${n}: the time the building closes`) };
  });
  if (days.length === 0) return { ok: false, problems: [...r.problems, 'A day plan needs at least one day.'] };
  for (let i = 1; i < days.length; i += 1) if (days[i]!.date <= days[i - 1]!.date) r.problems.push(`Day ${i + 1} must come after day ${i}.`);
  const day = (v: unknown, what: string): number => r.number(v, `The day of ${what}`, 0, days.length - 1);

  const po = isObject(value.playoffs) ? value.playoffs : null;
  const format = po ? s.formats.find((f) => f.id === po.formatId) : undefined;
  if (po && !format) r.problems.push('This season has no playoff bracket of that size.');
  const known = new Set(format ? plannedPlayoffs(format).matches.map((m) => m.id) : []);
  const rawBlocks = r.list(value.blocks, 'blocks', 60);
  const lunches = new Set(rawBlocks.filter((b) => b.kind === 'lunch').map((b) => b.id));
  const place = (v: unknown, name: string): DayPlace => {
    const p = isObject(v) ? v : {};
    switch (p.at) {
      case 'start':
      case 'dayEnd':
        return { at: p.at, day: day(p.day, name) };
      case 'time':
        return { at: 'time', day: day(p.day, name), time: r.time(p.time, `The start of ${name}`) };
      case 'match':
        return { at: 'match', number: r.number(p.number, `The match before ${name}`, 1, 999), ...(p.day === undefined ? {} : { day: day(p.day, name) }) };
      case 'lunch':
        if (!lunches.has(p.block)) r.problems.push(`${name} is in a lunch that is not in the plan.`);
        return { at: 'lunch', block: String(p.block) };
      case 'playoff':
        if (!known.has(String(p.before))) r.problems.push(`${name} is before a playoff match that is not in the bracket.`);
        return { at: 'playoff', before: String(p.before) };
      case 'selection':
        if (!isObject(value.selection)) r.problems.push(`${name} is after alliance selection, and there is none.`);
        return { at: 'selection' };
      case 'qualEnd':
      case 'end':
        return { at: p.at };
      default:
        r.problems.push(`${name} has no place.`);
        return { at: 'end' };
    }
  };
  const blocks = rawBlocks.map((b): DayBlock => {
    const title = r.text(b.title, 'A block');
    const kind = KINDS.find((k) => k === b.kind);
    if (!kind) r.problems.push(`${title} is not a kind of block.`);
    const at = place(b.place, title);
    const fun = isObject(b.fun) ? b.fun : null;
    if ((kind === 'fun') !== (fun !== null)) r.problems.push(`${title} needs a number of fun matches.`);
    if (at.at === 'lunch' && kind !== 'fun') r.problems.push(`Only fun matches go inside lunch, not ${title}.`);
    return {
      id: r.id(b.id),
      kind: kind ?? 'own',
      title,
      place: at,
      min: kind === 'fun' ? 0 : r.number(b.min, `The minutes of ${title}`, 1, 600),
      ...(fun ? { fun: { who: fun.who === 'people' ? ('people' as const) : ('robots' as const), count: r.number(fun.count, `The number of ${title}`, 1, 9) } } : {}),
      ...(typeof b.pressed === 'number' ? { pressed: b.pressed } : {}),
    };
  });
  const awards = r.list(value.awards, 'awards', 40).map((a): DayAward => {
    const title = r.text(a.title, 'An award');
    const before = typeof a.before === 'string' ? a.before : null;
    if (before && !known.has(before)) r.problems.push(`The award ${title} is before a playoff match that is not in the bracket.`);
    return { id: r.id(a.id), title, to: a.to === 'alliance' || a.to === 'person' ? a.to : 'team', min: r.number(a.min, `The minutes of ${title}`, 1, 60), before };
  });
  for (const list of [blocks, awards]) if (new Set(list.map((x) => x.id)).size !== list.length) r.problems.push('Two blocks or two awards share an id.');

  const sel = isObject(value.selection) ? value.selection : null;
  if (po && !sel) r.problems.push('The playoffs need alliance selection.');
  const selection = sel && {
    day: day(sel.day, 'alliance selection'),
    at: r.maybeTime(sel.at, 'The start of alliance selection'),
    beforeMin: r.number(sel.beforeMin, 'The minutes before selection', 0, 120),
    pickSec: (Array.isArray(sel.pickSec) && sel.pickSec.length <= 4 ? sel.pickSec : []).map((n) => r.number(n, 'The seconds for a pick', 5, 600)),
    gapMin: r.number(sel.gapMin, 'The minutes after selection', 0, 240),
    ...(sel.apart === undefined ? {} : { apart: r.number(sel.apart, 'The days between selection and the playoffs', 0, MOST_DAYS) }),
  };
  const breaks: Record<string, number> = {};
  for (const [id, min] of Object.entries(po && isObject(po.breaks) ? po.breaks : {})) if (known.has(id)) breaks[id] = r.number(min, 'The minutes of a playoff break', 0, 240);
  const playoffs = po && {
    day: day(po.day, 'the playoffs'),
    at: r.maybeTime(po.at, 'The start of the playoffs'),
    formatId: String(po.formatId),
    cycleSec: r.number(po.cycleSec, 'The seconds between playoff starts', s.matchSec, 3600),
    breaks,
  };
  if (selection && playoffs && playoffs.day < selection.day) r.problems.push('The playoffs come after alliance selection.');
  const least = isObject(value.least) ? value.least : {};
  const plan: DayPlan = {
    v: 1,
    teams: r.number(value.teams, 'The number of teams', 1, 200),
    days,
    cycleSec: r.number(value.cycleSec, 'The seconds between starts', s.matchSec, 7200),
    restMin: r.number(value.restMin, 'The rest between matches', 0, 600),
    keepFreeMin: value.keepFreeMin === null ? null : r.number(value.keepFreeMin, 'The minutes kept free', 0, 240),
    mostEach: value.mostEach === null ? null : r.number(value.mostEach, 'The most matches for each team', 1, 20),
    blocks,
    selection,
    playoffs,
    awards,
    awardsAt: r.maybeTime(value.awardsAt, 'The start of the awards'),
    funInLunch: value.funInLunch !== false,
    crewLunchMin: r.number(value.crewLunchMin, "The crew's lunch", 0, 120),
    least: { breakMin: r.number(least.breakMin, 'The shortest break', 0, 60), awardMin: r.number(least.awardMin, 'The shortest award', 1, 60) },
  };
  return r.problems.length > 0 ? { ok: false, problems: r.problems } : { ok: true, plan };
}
