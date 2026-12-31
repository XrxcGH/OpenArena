/**
 * The crowd features: one list that the desk pages, the core, the screens,
 * and the tests all read. What is on is saved with the event (event.json).
 * An event that saved nothing here shows the screens it always had.
 */

import { FUN_FORMATS, funFormat, type FunId } from './fun.js';
import type { CrowdAuto } from './autopilot.js';
import type { ScreenSeen } from './desk.js';
import type { ScreenBreak } from './screen-times.js';

export type CrowdId = 'upNext' | 'rankings' | 'teamsNext' | 'breakClock' | 'thanks' | 'bestOfDay';
export type CrowdGroup = 'matches' | 'messages' | 'teams';
export type CrowdPreset = 'offSeason' | 'scrimmage' | 'practice';
export type ScreenGroup = 'main' | 'pit' | 'lobby';

export interface CrowdFeature {
  id: CrowdId;
  group: CrowdGroup;
  name: string;
  /** What it does, in one line. */
  line: string;
  /** How much work it is for a person. */
  label: 'NO PRESSES';
  /** Other words people look for it by. */
  search: string;
  preset: Record<CrowdPreset, boolean>;
  /** On at an event that saved nothing: only what the screens showed before there were switches. */
  today: boolean;
  screens: readonly ScreenGroup[];
  /** What side screens do with it while a match is played, until its result had its time. */
  inMatch: 'stays' | 'leaves';
  /** How long it stays up, or one page of it. Null: until it is over. */
  lengthSec: number | null;
  /** How long before its next turn. */
  restSec: number;
  /** SHOW NOW puts it on the main screen. */
  show: boolean;
}

const ALL: readonly ScreenGroup[] = ['main', 'pit', 'lobby'];
const preset = (offSeason: boolean, scrimmage: boolean, practice: boolean) => ({ offSeason, scrimmage, practice });

export const CROWD_FEATURES: readonly CrowdFeature[] = [
  { id: 'upNext', group: 'matches', name: 'UP NEXT', line: 'The next matches and how late they are', label: 'NO PRESSES', search: 'late behind schedule queue minutes', preset: preset(true, true, true), today: true, screens: ALL, inMatch: 'stays', lengthSec: 14, restSec: 0, show: true },
  { id: 'rankings', group: 'matches', name: 'SCROLLING RANKINGS', line: 'The full list, the top 3 stay', label: 'NO PRESSES', search: 'standings ranks scores points list', preset: preset(true, true, false), today: true, screens: ALL, inMatch: 'stays', lengthSec: 45, restSec: 180, show: true },
  { id: 'teamsNext', group: 'matches', name: "EVERY TEAM'S NEXT MATCH", line: 'On the pit and lobby screens, 24 teams a page', label: 'NO PRESSES', search: 'schedule teams when where list pit', preset: preset(true, true, false), today: false, screens: ['pit', 'lobby'], inMatch: 'stays', lengthSec: 15, restSec: 120, show: false },
  { id: 'breakClock', group: 'matches', name: 'BREAK COUNTDOWN', line: 'Lunch and breaks', label: 'NO PRESSES', search: 'lunch pause clock timer food', preset: preset(true, true, true), today: true, screens: ALL, inMatch: 'stays', lengthSec: null, restSec: 0, show: true },
  { id: 'thanks', group: 'messages', name: 'THANK-YOU SLIDES', line: 'One card at a time', label: 'NO PRESSES', search: 'crew volunteers referees families host cards', preset: preset(true, false, false), today: false, screens: ALL, inMatch: 'stays', lengthSec: 12, restSec: 600, show: true },
  { id: 'bestOfDay', group: 'teams', name: 'BEST OF THE DAY', line: 'Highest score and biggest climb, from posted results', label: 'NO PRESSES', search: 'high score record climb rank top teams', preset: preset(true, true, false), today: false, screens: ALL, inMatch: 'leaves', lengthSec: 15, restSec: 900, show: true },
];

export const CROWD_GROUPS: ReadonlyArray<{ id: CrowdGroup; name: string }> = [
  { id: 'matches', name: 'MATCHES' },
  { id: 'messages', name: 'MESSAGES' },
  { id: 'teams', name: 'TEAMS' },
];

export const crowdFeature = (id: string): CrowdFeature | undefined => CROWD_FEATURES.find((f) => f.id === id);

/** One thank-you card. Crews and groups, never the name of a person. */
export interface ThanksCard {
  id: string;
  title: string;
  line: string;
  off?: boolean;
}

/** A screen the host gave a name: `id` is what the page keeps on its own device. */
export interface NamedScreen {
  id: string;
  name: string;
  group: ScreenGroup;
}

/** What the event saved. Anything absent is as it was before there were switches. */
export interface CrowdSettings {
  on?: Partial<Record<CrowdId, boolean>>;
  /** What TURN OFF ALL FEATURES turned off, for turning the same ones on again. */
  wasOn?: CrowdId[];
  /** Once a card was changed: all of them. */
  thanks?: ThanksCard[];
  /** False hides the minutes behind. */
  minutesLate?: boolean;
  /** False hides the times on the page of every team's next match. */
  teamTimes?: boolean;
  screens?: NamedScreen[];
  /** AUTOPILOT is on. Absent: the screens turn by themselves, as they did before there was one. */
  autopilot?: true;
  /** The fun matches that are on. Absent or empty: none. */
  fun?: FunId[];
  /** When each of these was pressed last, in ms. They end by themselves too (apps/core/src/autopilot.ts). */
  pausedAt?: number;
  resumedAt?: number;
  heldAt?: number;
  ceremonyAt?: number;
  /** The newest start in the log (`startedSeq`) when each was pressed. A later one ends it. */
  heldStarts?: number;
  ceremonyStarts?: number;
}

const PRESSED = ['pausedAt', 'resumedAt', 'heldAt', 'ceremonyAt', 'heldStarts', 'ceremonyStarts'] as const;

/** The number of the newest start in the log, also of a match that was discarded since. */
export const newestStart = (matches: { byKey: Record<string, { startedSeq?: number }>; starts?: Record<string, number> }): number => Math.max(0, ...Object.values(matches.starts ?? {}), ...Object.values(matches.byKey).map((r) => r.startedSeq ?? 0));

const TEAMS = '{TEAMS}';
export const READY_THANKS: readonly ThanksCard[] = [
  { id: 'crew', title: 'FIELD CREW', line: 'Thank you for every reset' },
  { id: 'referees', title: 'REFEREES', line: 'Thank you for every call' },
  { id: 'scorekeepers', title: 'SCOREKEEPERS', line: 'Thank you for every count' },
  { id: 'teams', title: 'ALL TEAMS', line: `${TEAMS} teams are here today` },
  { id: 'families', title: 'FAMILIES', line: 'Thank you for the rides' },
  { id: 'host', title: 'OUR HOST', line: 'Thank you for the hall' },
];

export const THANKS_MOST = 12;
export const THANKS_TITLE_MAX = 20;
export const THANKS_LINE_MAX = 40;
const SCREENS_MOST = 40;
/** A name such as "Lobby TV" or "Gym 2". */
export const SCREEN_NAME = /^[\p{L}\p{N} _-]{1,24}$/u;
export const SCREEN_ID = /^[a-z]{3,8}-[a-z0-9]{8}$/;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const oneLine = (v: unknown): string => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : '');
const list = (v: unknown): Record<string, unknown>[] => (Array.isArray(v) ? v.filter(isObject) : []);

/** The saved settings with anything that is not one of them left out, so a file changed by hand never stops a screen. */
export function readCrowd(v: unknown): CrowdSettings {
  if (!isObject(v)) return {};
  const on = isObject(v.on) ? Object.fromEntries(CROWD_FEATURES.flatMap((f) => (typeof (v.on as Record<string, unknown>)[f.id] === 'boolean' ? [[f.id, (v.on as Record<string, unknown>)[f.id]]] : []))) : {};
  const wasOn = Array.isArray(v.wasOn) ? CROWD_FEATURES.map((f) => f.id).filter((id) => (v.wasOn as unknown[]).includes(id)) : [];
  const thanks = list(v.thanks).flatMap((c): ThanksCard[] => (typeof c.id === 'string' && oneLine(c.title) ? [{ id: c.id, title: oneLine(c.title).slice(0, THANKS_TITLE_MAX), line: oneLine(c.line).slice(0, THANKS_LINE_MAX), ...(c.off === true ? { off: true } : {}) }] : []));
  const fun = Array.isArray(v.fun) ? FUN_FORMATS.map((f) => f.id).filter((id) => (v.fun as unknown[]).includes(id)) : [];
  const screens = list(v.screens).flatMap((s): NamedScreen[] => (typeof s.id === 'string' && SCREEN_ID.test(s.id) && typeof s.name === 'string' && SCREEN_NAME.test(s.name) && ALL.includes(s.group as ScreenGroup) ? [{ id: s.id, name: s.name, group: s.group as ScreenGroup }] : []));
  return {
    ...(Object.keys(on).length > 0 ? { on } : {}),
    ...(wasOn.length > 0 ? { wasOn } : {}),
    ...(Array.isArray(v.thanks) ? { thanks: thanks.slice(0, THANKS_MOST) } : {}),
    ...(v.minutesLate === false ? { minutesLate: false } : {}),
    ...(v.teamTimes === false ? { teamTimes: false } : {}),
    ...(screens.length > 0 ? { screens: screens.slice(0, SCREENS_MOST) } : {}),
    ...(v.autopilot === true ? { autopilot: true } : {}),
    ...(fun.length > 0 ? { fun } : {}),
    ...Object.fromEntries(PRESSED.flatMap((k) => (typeof v[k] === 'number' && Number.isFinite(v[k]) ? [[k, v[k]]] : []))),
  };
}

export const crowdOn = (s: CrowdSettings | undefined, id: CrowdId): boolean => s?.on?.[id] ?? crowdFeature(id)!.today;

/** The switches a new event starts with. */
export function startingCrowd(p: CrowdPreset): CrowdSettings {
  return { on: Object.fromEntries(CROWD_FEATURES.map((f) => [f.id, f.preset[p]])) };
}

/** The starting values that fit a host, until the presets have a page of their own. */
export const presetForHost = (hostKind: string): CrowdPreset => (hostKind === 'teamHostedPractice' ? 'practice' : hostKind === 'groundworkInHouse' ? 'scrimmage' : 'offSeason');

/** One pass of the rankings in seconds: longer with more teams, and never longer than its feature allows. A short list stands still. */
export function rankPassSec(teams: number): number {
  const most = crowdFeature('rankings')!.lengthSec!;
  return teams <= 9 ? 14 : Math.min(most, 8 + Math.ceil((teams - 9) * 1.2));
}

/** What the screens get. */
export interface CrowdView {
  on: Record<CrowdId, boolean>;
  /** The features somebody set a switch for. The others look as they did before there were switches. */
  set: CrowdId[];
  /** Seconds each stays up, and rests. */
  sec: Partial<Record<CrowdId, number>>;
  rest: Partial<Record<CrowdId, number>>;
  thanks: Array<{ id: string; title: string; line: string }>;
  minutesLate: boolean;
  teamTimes: boolean;
}

export function thanksCards(s: CrowdSettings, teams: number): Array<{ id: string; title: string; line: string }> {
  return (s.thanks ?? READY_THANKS).filter((c) => !c.off).map((c) => ({ id: c.id, title: c.title, line: c.line === `${TEAMS} teams are here today` && teams === 0 ? 'Thank you for being here' : c.line.replace(TEAMS, String(teams)) }));
}

export function crowdView(saved: unknown, counts: { teams: number; ranked: number }): CrowdView {
  const s = readCrowd(saved);
  const by = <T>(of: (f: CrowdFeature) => T) => Object.fromEntries(CROWD_FEATURES.map((f) => [f.id, of(f)])) as Record<CrowdId, T>;
  const some = (of: (f: CrowdFeature) => number | null) => Object.fromEntries(CROWD_FEATURES.flatMap((f) => (of(f) ? [[f.id, of(f)]] : [])));
  return {
    on: by((f) => crowdOn(s, f.id)),
    set: CROWD_FEATURES.filter((f) => s.on?.[f.id] !== undefined).map((f) => f.id),
    sec: { ...some((f) => f.lengthSec), rankings: rankPassSec(counts.ranked) },
    rest: some((f) => f.restSec),
    thanks: thanksCards(s, counts.teams),
    minutesLate: s.minutesLate !== false,
    teamTimes: s.teamTimes !== false,
  };
}

/** An item the desk put on the main screen. It is in the core's memory only, so a restart leaves none. */
export interface CrowdItem {
  id: CrowdId;
  /** Goes up with each item, so a screen can say which one it draws. */
  n: number;
  /** The newest start in the log when it was put up (`startedSeq`). A later one ends it, whatever the clock says. */
  starts: number;
  from: number;
  until: number;
  /** SHOW ANYWAY: it covers a loaded match, or one that will be played again. */
  any?: true;
  /** Only the screens of this field. Absent: every main screen. */
  fieldId?: string;
  /** The thank-you card. */
  card?: string;
  /** PIN: it stays until the desk is asked, and Up next until the day is over. */
  pin?: true;
}

/** What the desk chose for the screens and nobody has to save. */
export interface CrowdLive {
  item: CrowdItem | null;
  /** SHOW MATCH: this loaded match has the screen now. */
  match: string | null;
  /** Of two running matches, the one a shared screen follows. */
  running: string | null;
  /** Switched off this moment, also while that is still on its way to the disk. */
  off: CrowdId[];
  /** Since when the page of a ceremony is up. */
  ceremony?: { starts: number };
  /** What the autopilot chose. Absent: the screens turn by themselves. */
  auto?: CrowdAuto;
  /** The planned breaks, by their start: no screen names a match time inside one. Absent without any. */
  breaks?: Array<{ from: number; to: number }>;
}

/** One press on the CROWD page. */
export type CrowdChange =
  | { on: Partial<Record<CrowdId, boolean | null>> }
  | { allOff: true }
  | { backOn: true }
  | { minutesLate: boolean }
  | { teamTimes: boolean }
  /** A card changed or added (`id` absent), or taken out. */
  | { card: { id?: string; title?: string; line?: string; off?: boolean; remove?: true } }
  /** A name of null takes the name away. */
  | { screen: { id: string; name: string | null; group?: ScreenGroup } }
  | { autopilot: boolean }
  /** The fun matches the desk can load. */
  | { fun: Partial<Record<FunId, boolean>> }
  /** PAUSE SCREENS and RESUME. */
  | { pause: boolean }
  /** SCREENS HELD BY DESK and RELEASE. */
  | { hold: boolean }
  | { ceremony: boolean };

type Changed = { ok: true; next: CrowdSettings; off: CrowdId[] } | { ok: false; says: string };
const no = (says: string): Changed => ({ ok: false, says });

/** Whether a change is one of the marks that act before they are saved, features apart. */
export const isMark = (change: unknown): boolean => isObject(change) && ['autopilot', 'pause', 'hold', 'ceremony'].some((k) => typeof change[k] === 'boolean');

/** The settings after one press, or why not. Everything is checked here, whatever the page showed. */
export function changeCrowd(saved: unknown, change: unknown, now = Date.now(), starts = 0): Changed {
  const s = readCrowd(saved);
  if (!isObject(change)) return no('Send the change.');
  const yes = (next: CrowdSettings): Changed => ({ ok: true, next: readCrowd(next), off: CROWD_FEATURES.map((f) => f.id).filter((id) => crowdOn(s, id) && !crowdOn(readCrowd(next), id)) });

  if ('on' in change) {
    const wanted = isObject(change.on) ? Object.entries(change.on) : [];
    if (wanted.length === 0 || wanted.some(([id, v]) => !crowdFeature(id) || (typeof v !== 'boolean' && v !== null))) return no('OpenArena does not know that feature.');
    const on: Record<string, boolean> = { ...s.on };
    for (const [id, v] of wanted) {
      if (v === null) delete on[id];
      else on[id] = v as boolean;
    }
    return yes({ ...s, on, wasOn: (s.wasOn ?? []).filter((id) => !wanted.some(([k]) => k === id)) });
  }
  if (change.allOff === true) {
    // Up next stays: with it off too, nobody finds the next match.
    const stop = CROWD_FEATURES.filter((f) => f.id !== 'upNext' && crowdOn(s, f.id)).map((f) => f.id);
    return yes({ ...s, on: { ...s.on, ...Object.fromEntries(stop.map((id) => [id, false])) }, wasOn: [...(s.wasOn ?? []), ...stop] });
  }
  if (change.backOn === true) return s.wasOn ? yes({ ...s, on: { ...s.on, ...Object.fromEntries(s.wasOn.map((id) => [id, true])) }, wasOn: [] }) : no('NOTHING TO TURN BACK ON');
  if (typeof change.minutesLate === 'boolean') return yes({ ...s, minutesLate: change.minutesLate });
  if (typeof change.teamTimes === 'boolean') return yes({ ...s, teamTimes: change.teamTimes });
  if (typeof change.autopilot === 'boolean') return yes({ ...s, autopilot: change.autopilot || undefined } as CrowdSettings);
  if (isObject(change.fun)) {
    const wanted = Object.entries(change.fun);
    if (wanted.length === 0 || wanted.some(([id, v]) => !funFormat(id) || typeof v !== 'boolean')) return no('OpenArena does not know that fun match.');
    const next = new Set<string>(s.fun ?? []);
    for (const [id, v] of wanted) if (v) next.add(id); else next.delete(id);
    return yes({ ...s, fun: [...next] as FunId[] });
  }
  if (typeof change.pause === 'boolean') {
    const [mine, other] = change.pause ? (['pausedAt', 'resumedAt'] as const) : (['resumedAt', 'pausedAt'] as const);
    // One from before the clock was set back would lie ahead of every press until then.
    const last = (s[other] ?? 0) > now + 1000 ? undefined : s[other];
    return yes({ ...s, [other]: last, [mine]: Math.max(now, (last ?? 0) + (change.pause ? 1 : 0)) } as CrowdSettings);
  }
  if (typeof change.hold === 'boolean') return yes({ ...s, heldAt: change.hold ? now : undefined, heldStarts: change.hold ? starts : undefined } as CrowdSettings);
  if (typeof change.ceremony === 'boolean') return yes({ ...s, ceremonyAt: change.ceremony ? now : undefined, ceremonyStarts: change.ceremony ? starts : undefined } as CrowdSettings);

  if (isObject(change.card)) {
    const c = change.card;
    const cards = [...(s.thanks ?? READY_THANKS)];
    const at = cards.findIndex((x) => x.id === c.id);
    if (c.id !== undefined && at < 0 && c.title === undefined) return no('THAT CARD IS GONE');
    if (c.remove === true) return yes({ ...s, thanks: cards.filter((_, i) => i !== at) });
    const was = cards[at];
    const title = c.title === undefined ? (was?.title ?? '') : oneLine(c.title).toUpperCase();
    const line = c.line === undefined ? (was?.line ?? '') : oneLine(c.line);
    if (!title) return no('TYPE WHO YOU THANK');
    if (title.length > THANKS_TITLE_MAX) return no(`THE TITLE HAS ROOM FOR ${THANKS_TITLE_MAX} LETTERS`);
    if (line.length > THANKS_LINE_MAX) return no(`THE LINE HAS ROOM FOR ${THANKS_LINE_MAX} LETTERS`);
    if (at < 0 && cards.length >= THANKS_MOST) return no(`${THANKS_MOST} CARDS IS THE MOST. TAKE ONE OUT FIRST`);
    const off = typeof c.off === 'boolean' ? c.off : was?.off === true;
    let n = 1;
    while (cards.some((x) => x.id === `own${n}`)) n += 1;
    const card: ThanksCard = { id: was?.id ?? (typeof c.id === 'string' && /^[a-z0-9]{1,16}$/.test(c.id) ? c.id : `own${n}`), title, line, ...(off ? { off: true } : {}) };
    return yes({ ...s, thanks: at < 0 ? [...cards, card] : cards.map((x, i) => (i === at ? card : x)) });
  }

  if (isObject(change.screen)) {
    const { id, name, group } = change.screen;
    if (typeof id !== 'string' || !SCREEN_ID.test(id)) return no('That screen is too old to have a name here. Load its page again.');
    const others = (s.screens ?? []).filter((x) => x.id !== id);
    if (name === null) return yes({ ...s, screens: others });
    const typed = oneLine(name);
    if (!SCREEN_NAME.test(typed)) return no('USE 1 TO 24 LETTERS AND NUMBERS');
    if (others.some((x) => x.name.toLowerCase() === typed.toLowerCase())) return no(`ANOTHER SCREEN IS CALLED ${typed.toUpperCase()}`);
    if (others.length >= SCREENS_MOST) return no(`${SCREENS_MOST} SCREENS WITH A NAME IS THE MOST`);
    // An audience display is always a main screen, and a pit page never is.
    const main = id.startsWith('display-');
    const want = ALL.includes(group as ScreenGroup) ? (group as ScreenGroup) : (s.screens?.find((x) => x.id === id)?.group ?? (main ? 'main' : 'pit'));
    if ((want === 'main') !== main) return no(main ? 'THE AUDIENCE DISPLAY IS A MAIN SCREEN' : 'A PIT PAGE CAN BE A PIT OR A LOBBY SCREEN');
    return yes({ ...s, screens: [...others, { id, name: typed, group: want }] });
  }
  return no('OpenArena does not know that change.');
}

/** One kind of main screen: those opened for a field, or (null) those that follow every field. */
export interface CrowdScreenNow {
  fieldId: string | null;
  /** What has the screen (surfaces/shared/screen-order.js). */
  kind: string;
  base: boolean;
  /** The base picture of the autopilot, while that is there. */
  auto: string | null;
  /** The item that is there, of the desk or of the autopilot. */
  item: CrowdItem | null;
  match: { matchKey: string; name: string; fieldId: string } | null;
  /** Why SHOW NOW is refused. */
  locked: string | null;
  /** SHOW ANYWAY may cover what is there. */
  anyway: boolean;
  /** The loaded match that waits for this screen. No seconds while a hold or a delay leaves them open. */
  takes: { name: string; sec: number | null } | null;
  /** What is not over before that match takes the screen. SHOW NOW refuses it. */
  long: CrowdId[];
  /** How long until a match may need the screen. */
  freeSec: number | null;
}

/** The strip of the autopilot, which every desk page reads each second. */
export interface CrowdStrip {
  now: number;
  autopilot: boolean;
  /** The autopilot stopped by itself: the screens turn as they do without it. */
  failed: boolean;
  /** The clock of the computer jumped, so the autopilot waits. */
  clock: boolean;
  /** A match runs, stops, or waits for its score or its post: nothing is asked. */
  busy: boolean;
  /** What the main screen has. */
  on: { kind: string; id: CrowdId | null; base: string | null; match: string | null; until: number | null };
  then: { id: CrowdId; at: number } | null;
  /** Since when each of the marks is set. */
  paused: number | null;
  held: number | null;
  hold: boolean;
  ceremony: number | null;
  /** After BACK TO NORMAL: when the autopilot goes on at the latest. */
  normalUntil: number | null;
  /** A match that is loaded and does not have the screen. */
  waits: { matchKey: string; name: string; sec: number | null } | null;
  /** The next match, for the question before a ceremony. */
  next: { name: string; at: number } | null;
  /** The next match is long past its time, and no card says why. */
  late: { name: string; min: number } | null;
}

/** What the CROWD page reads each second. */
export interface CrowdNow {
  now: number;
  strip: CrowdStrip;
  /** The end of the log this is from: a press sends it along, so a late one is known. */
  seq: number;
  emergency: boolean;
  linked: boolean;
  hold: boolean;
  live: CrowdLive;
  settings: CrowdSettings;
  fields: Array<{ fieldId: string; label: string }>;
  break: ScreenBreak | null;
  /** The SHOW NOW tiles: seconds each takes, and why it cannot be shown. */
  ready: Partial<Record<CrowdId, { sec: number | null; why: string | null }>>;
  running: Array<{ matchKey: string; name: string; fieldId: string }>;
  loaded: Array<{ matchKey: string; name: string; fieldId: string; since: number | null }>;
  screens: CrowdScreenNow[];
  /** The audience and pit pages that are connected, with what each one says it draws. */
  seen: ScreenSeen[];
}
