/**
 * The autopilot: what a screen shows when no match, selection, ceremony, card
 * or choice of the desk needs it. Pure, so a whole day can be checked in a
 * second. The core gives it plain facts, all from posted results
 * (apps/core/src/autopilot.ts), and sends what it chose to the screens.
 *
 * Every item has an end. After each one the base picture of that part of the
 * day comes back.
 */

import type { CrowdId } from './crowd.js';

const MIN = 60_000;
/** The base picture stays at least this long between two items. */
export const BASE_MS = 14_000;
/** A page needs this much more room than its length before a loaded match takes the screen. */
export const SPARE_MS = 10_000;
/** The next match is close: the part between two matches, and not a long gap. */
const CLOSE_MS = 12 * MIN;
/** The end of a break has only its clock and Up next. */
const BREAK_END_MS = 5 * MIN;
/** The champions stand alone this long. */
const CHAMPION_MS = MIN;
/** Up next comes back this long after it left, where it is not the base picture: once a minute. */
const UP_NEXT_REST_MS = 46_000;
/** Later than this and the given time no longer stands. */
const LATE_MS = 5 * MIN;

export type DayPart = 'break' | 'noSchedule' | 'beforeFirst' | 'beforeSelection' | 'dayEnd' | 'morning' | 'over' | 'late' | 'playoffs' | 'between' | 'longGap';
/** `board`: the pit page with the next matches and the rankings. `first`: the first thing that comes, with its time. */
export type BaseId = 'upNext' | 'breakClock' | 'rankings' | 'bracket' | 'champion' | 'first' | 'event' | 'board' | 'teamsNext';

/** The first thing planned for a day. */
export interface FirstThing {
  what: 'match' | 'selection';
  at: number | null;
}

/** What the chooser knows about the event. Matches are counted ones: practice changes no part of the day. */
export interface AutoFacts {
  /** From midnight to midnight at the event. */
  day: { from: number; to: number };
  /** The planned break that is on. */
  break: { from: number; to: number } | null;
  /** A match is on a field and not posted yet, or its result still has its time. */
  playing: boolean;
  /** There is a schedule. */
  planned: boolean;
  /** There will be one: the day plan has qualification, and it is no practice day. */
  willPlan: boolean;
  /** A match has started, on any day. */
  started: boolean;
  /** The next match of this screen. `expected` may be in the past. `back`: when a delay card says that play goes on. */
  next: { key: string; given: number | null; expected: number | null; back: number | null; loaded: boolean } | null;
  /** Every qualification match is posted. */
  allPosted: boolean;
  /** `today`: it is planned for this day, or nobody planned another. */
  selection: { planned: boolean; today: boolean; opened: boolean; at: number | null };
  bracket: boolean;
  champion: boolean;
  today: FirstThing | null;
  later: FirstThing | null;
  /** Something planned for today has begun. */
  begun: boolean;
  /** Something planned for today is still to come. */
  left: boolean;
  /** Goes up with each posted result. */
  results: number;
}

export interface AutoNow {
  now: number;
  /** Seconds each feature takes, for those that are on and have something to show. */
  ready: Partial<Record<CrowdId, number>>;
  /** Since when the chooser runs: nothing is shown before it had its rest from here. */
  start: number;
  /** Something above the autopilot has this screen. */
  busy: boolean;
  /** Paused, held, or back to normal: the base picture and the rankings only. */
  quiet: boolean;
  /** How long before its start a loaded match takes the screen. */
  leadMs: number;
  /** When a loaded match takes the screen, as the screens count it. Null: nobody knows. Absent: counted from `leadMs`. */
  takesAt?: number | null;
  /** The newest start in the log. */
  starts: number;
}

export interface AutoItem {
  id: CrowdId;
  n: number;
  /** The newest start in the log when it was put up. A later one ends it on every screen. */
  starts: number;
  from: number;
  until: number;
  card?: string;
}

export interface AutoScreen {
  part: DayPart;
  base: BaseId;
  /** Since when the base picture is there to be seen. */
  since: number;
  item: AutoItem | null;
  /** When each feature was last up. */
  used: Partial<Record<CrowdId, number>>;
  /** The newest result when the rankings were last up. */
  seen: number;
  /** What comes next and when, while nothing changes. */
  then: { id: CrowdId; at: number } | null;
}

/** The part of the day. The first that is true wins. */
export function dayPart(f: AutoFacts, now: number): DayPart {
  const { next, selection } = f;
  const due = next?.expected ?? null;
  if (f.break && !f.playing) return 'break';
  if (!f.planned && !f.willPlan) return 'noSchedule';
  if (!f.started) return 'beforeFirst';
  if (f.allPosted && selection.planned && selection.today && !selection.opened) return 'beforeSelection';
  if (!f.left && f.later && !f.playing) return 'dayEnd';
  if (f.today && !f.begun) return 'morning';
  if (f.champion || (f.allPosted && !selection.planned && !selection.opened)) return 'over';
  if (due !== null && !next!.loaded && due < now) return 'late';
  if (f.bracket) return 'playoffs';
  return due !== null && due - now <= CLOSE_MS ? 'between' : 'longGap';
}

const BASE: Record<DayPart, BaseId> = { break: 'breakClock', noSchedule: 'upNext', beforeFirst: 'first', beforeSelection: 'rankings', dayEnd: 'first', morning: 'first', over: 'event', late: 'upNext', playoffs: 'bracket', between: 'upNext', longGap: 'upNext' };
/** What takes turns with the base picture on the main screen. */
const TURNS: Record<DayPart, readonly CrowdId[]> = {
  break: ['rankings', 'thanks', 'bestOfDay'],
  noSchedule: [],
  beforeFirst: ['thanks'],
  beforeSelection: ['thanks'],
  dayEnd: ['rankings', 'thanks'],
  morning: ['rankings', 'thanks'],
  over: ['thanks'],
  late: ['rankings', 'thanks', 'bestOfDay'],
  playoffs: ['upNext'],
  between: ['rankings', 'thanks', 'bestOfDay'],
  longGap: ['rankings', 'bestOfDay'],
};
/** Here the rankings come only with a new result. */
const NEW_ONLY = new Set<DayPart>(['late', 'playoffs', 'between']);
const REST: Partial<Record<CrowdId, number>> = { upNext: UP_NEXT_REST_MS, rankings: 180_000, bestOfDay: 900_000, thanks: 600_000, teamsNext: 120_000 };

/** The base picture. One whose feature is off gives way to Up next, then to the name of the event. */
export function basePicture(part: DayPart, f: AutoFacts, ready: AutoNow['ready']): BaseId {
  const want = part === 'over' && f.champion ? 'champion' : BASE[part];
  if (!['upNext', 'breakClock', 'rankings'].includes(want) || ready[want as CrowdId] !== undefined) return want;
  return ready.upNext !== undefined ? 'upNext' : 'event';
}

interface Turn {
  part: DayPart;
  base: BaseId;
  turns: readonly CrowdId[];
  newOnly: boolean;
  /** How long an item may be, from now. */
  roomMs: number;
}

function step(was: AutoScreen | null, t: Turn, s: AutoNow, results: number): AutoScreen {
  const { now } = s;
  const used = { ...was?.used };
  let seen = was?.seen ?? -1;
  // The next look is a second later.
  let since = s.busy ? now + 1000 : !was || was.part !== t.part || was.base !== t.base ? now : was.since;
  let item = was?.item ?? null;
  if (item) {
    const over = s.busy || now >= item.until || s.ready[item.id] === undefined || (s.quiet && !t.turns.includes(item.id));
    // An item stays over the change of the part of the day: nothing is cut short for it.
    if (over) {
      used[item.id] = Math.min(now, item.until);
      since = Math.max(since, now);
      item = null;
    }
  }
  const from = Math.max(since, item?.until ?? 0) + (t.base === 'champion' && !item ? CHAMPION_MS : BASE_MS);
  const waited = (id: CrowdId) => (id === item?.id ? item.until : (used[id] ?? s.start));
  const options = t.turns.flatMap((id) => {
    const sec = s.ready[id];
    if (sec === undefined || id === t.base || (id === 'rankings' && t.newOnly && results <= seen)) return [];
    // Up next never waits after a start: it is how people find their match.
    const at = Math.max(from, id === 'upNext' && used[id] === undefined ? from : waited(id) + (REST[id] ?? 0));
    return at - now + sec * 1000 + SPARE_MS > t.roomMs ? [] : [{ id, at, waited: waited(id), ms: sec * 1000 }];
  });
  // Of those that may come now, the one that waited longest. Else the first that may.
  const next = s.busy ? undefined : options.sort((a, b) => Math.max(a.at, now) - Math.max(b.at, now) || a.waited - b.waited)[0];
  if (next && !item && next.at <= now) {
    if (next.id === 'rankings') seen = results;
    const up = { id: next.id, n: now, starts: s.starts, from: now, until: now + next.ms };
    return { part: t.part, base: t.base, since, item: up, used, seen, then: null };
  }
  return { part: t.part, base: t.base, since, item, used, seen, then: next ? { id: next.id, at: next.at } : null };
}

/** What a main screen shows from now on. */
export function autoMain(was: AutoScreen | null, f: AutoFacts, s: AutoNow): AutoScreen {
  const part = dayPart(f, s.now);
  const ending = part === 'break' && f.break!.to - s.now <= BREAK_END_MS;
  const turns = ending ? (['upNext'] as const) : TURNS[part];
  // Only a loaded match needs room for a page: with none there it can go at any moment.
  const match = s.takesAt !== undefined ? (s.takesAt ?? Infinity) : f.next?.loaded && f.next.expected !== null ? f.next.expected - s.leadMs : Infinity;
  const selection = f.selection.today && !f.selection.opened && f.next?.loaded ? (f.selection.at ?? Infinity) : Infinity;
  return step(was, { part, base: basePicture(part, f, s.ready), turns: s.quiet ? turns.filter((id) => id === 'rankings') : turns, newOnly: NEW_ONLY.has(part), roomMs: Math.min(match, selection) - s.now }, s, f.results);
}

/** What a pit or lobby screen shows. Quiet pages turn there all day, also during a match. */
export function autoSide(was: AutoScreen | null, f: AutoFacts, s: AutoNow): AutoScreen {
  const part = dayPart(f, s.now);
  const base: BaseId = part === 'dayEnd' ? 'first' : part === 'morning' && s.ready.teamsNext !== undefined ? 'teamsNext' : 'board';
  const pages: CrowdId[] = s.quiet ? [] : ['teamsNext', 'thanks', ...(f.playing ? [] : (['bestOfDay'] as const))];
  const { bestOfDay, ...rest } = s.ready;
  const ready = f.playing || bestOfDay === undefined ? rest : s.ready;
  // The pit page has the next matches and the rankings side by side, so it stands for both.
  return step(was, { part, base, turns: base === 'board' ? pages : ['upNext', ...pages], newOnly: false, roomMs: Infinity }, { ...s, ready: { ...ready, upNext: 14 } }, f.results);
}

/** SKIP: the item goes. With none up, the one that would come next waits for its next turn. */
export function autoSkip(was: AutoScreen, now: number): AutoScreen {
  if (was.item) return { ...was, item: null, since: now, used: { ...was.used, [was.item.id]: now }, then: null };
  return was.then ? { ...was, used: { ...was.used, [was.then.id]: now }, then: null } : was;
}

/** The time to show for the next match in place of its given one. `at` null: TIMES WILL FOLLOW. */
export interface AboutTime {
  key: string;
  at: number | null;
}
export interface AboutState extends AboutTime {
  /** What the time comes from: a new one starts the count again. */
  of: string;
  moves: number;
}

const roundUp = (ms: number) => Math.ceil(ms / LATE_MS) * LATE_MS;

/** ABOUT, once a match is late: rounded up to five minutes and never in the past. It moves twice. After that nobody could trust a third. */
export function aboutTime(was: AboutState | null, next: AutoFacts['next'], now: number): AboutState | null {
  if (!next || next.loaded || next.expected === null) return null;
  const { key, given, expected } = next;
  if (expected >= now && given !== null && expected - given < LATE_MS) return null;
  const of = `${key} ${given} ${next.back}`;
  const at = roundUp(Math.max(expected, now));
  if (was?.of !== of) return { key, of, at, moves: 0 };
  if (was.at === null || was.at === at) return was;
  return was.moves >= 2 ? { ...was, at: null } : { ...was, at, moves: was.moves + 1 };
}

/** The words of the picture with the first thing that comes. */
export interface FirstView {
  what: 'match' | 'selection' | 'none';
  day: 'today' | 'tomorrow' | '';
  at: number | null;
  about: boolean;
}

export function firstView(part: DayPart, f: AutoFacts, about: AboutTime | null): FirstView {
  const first = part === 'dayEnd' ? f.later : (f.today ?? f.later);
  if (!first) return { what: f.planned ? 'match' : 'none', day: '', at: null, about: false };
  const late = first.what === 'match' && about !== null;
  const at = late ? about.at : first.at;
  const day = part === 'beforeFirst' || at === null ? '' : at < f.day.to ? 'today' : at - f.day.to < 24 * 60 * MIN ? 'tomorrow' : '';
  return { what: first.what, day, at, about: late && at !== null };
}

/** What the screens get. */
export interface AutoShow {
  part: DayPart;
  base: BaseId;
  since: number;
  item: AutoItem | null;
}
export interface CrowdAuto {
  /** By field: '' for the screens that follow every field. */
  main: Record<string, AutoShow>;
  side: AutoShow;
  time: AboutTime | null;
  first: FirstView;
  /** When selection starts, for the clock over the rankings. */
  selectionAt: number | null;
}
