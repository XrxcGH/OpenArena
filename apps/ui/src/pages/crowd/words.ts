/** What the CROWD page says and counts, apart from how it looks. */

import { CROWD_FEATURES, READY_THANKS, crowdFeature, crowdOn, funFormat, type CrowdChange, type CrowdFeature, type CrowdGroup, type CrowdId, type CrowdNow, type CrowdScreenNow, type CrowdSettings, type ScreenSeen } from '@openarena/domain';

export const clock = (sec: number): string => `${Math.floor(Math.max(0, sec) / 60)}:${String(Math.max(0, Math.round(sec)) % 60).padStart(2, '0')}`;

/** What a screen draws, by the word it sent. */
const SHOWS: Record<string, string> = {
  emergency: 'EMERGENCY', camera: 'CAMERA', match: 'A MATCH', result: 'RESULT', loaded: 'LINEUP', again: 'PLAYED AGAIN', selection: 'ALLIANCE SELECTION', break: 'BREAK COUNTDOWN',
  card: 'DELAY CARD', alliances: 'ALLIANCES', bracket: 'PLAYOFFS', champion: 'CHAMPIONS', idle: 'EVENT NAME', event: 'EVENT NAME', first: 'FIRST MATCH', ceremony: 'CEREMONY', pit: 'PIT', pits: 'PIT LIST',
};
/** A screen says every 4 seconds what it draws. */
const OLD_MS = 12_000;
export const answers = (now: CrowdNow, s: ScreenSeen): boolean => s.shows !== undefined && now.now - (s.showsAt ?? -Infinity) < OLD_MS;
export const showsWords = (now: CrowdNow, s: ScreenSeen): string => (answers(now, s) ? (crowdFeature(s.shows!)?.name ?? SHOWS[s.shows!] ?? s.shows!.toUpperCase()) : 'NO ANSWER');

/** What the main screens say they draw. The names of the match and the break come from the core. */
export function onNow(now: CrowdNow, screen: CrowdScreenNow): string {
  const all = mainScreens(now, screen.fieldId);
  if (all.length === 0) return 'NO SCREEN IS CONNECTED';
  const live = all.filter((s) => answers(now, s));
  if (live.length === 0) return 'THE SCREEN DOES NOT ANSWER';
  const words = (s: ScreenSeen) => {
    if (s.shows === 'break') return (now.break?.title ?? 'Break').toUpperCase();
    if (!screen.match || s.shows !== screen.kind) return showsWords(now, s);
    return screen.kind === 'result' ? `RESULT OF ${screen.match.name}` : screen.kind === 'again' ? `${screen.match.name} PLAYED AGAIN` : screen.match.name;
  };
  return [...new Set(live.map(words))].join(' AND ');
}

/** The panel of its rotation that the first main screen has up, for the small picture. */
export function followOf(now: CrowdNow, fieldId: string | null): { turn: string; from: number } | null {
  const s = mainScreens(now, fieldId).find((x) => answers(now, x));
  return s?.turn !== undefined && s.turnFrom !== undefined ? { turn: s.turn, from: s.turnFrom } : null;
}

/** The audience displays that show this picture. */
export const mainScreens = (now: CrowdNow, fieldId: string | null): ScreenSeen[] => now.seen.filter((s) => s.kind === 'display' && (now.fields.some((f) => f.fieldId === s.field) ? s.field : null) === fieldId);

/** "ON 2 OF 2": how many of them really draw the item. Null with no item there. */
export function itemOn(now: CrowdNow, screen: CrowdScreenNow): { on: number; of: number } | null {
  if (screen.kind !== 'item' || !screen.item) return null;
  const all = mainScreens(now, screen.fieldId);
  return { on: all.filter((s) => answers(now, s) && s.item === screen.item!.n).length, of: all.length };
}

export const KIND_NAME = (s: ScreenSeen): string => s.label ?? s.name?.toUpperCase() ?? (s.kind === 'display' ? 'MAIN SCREEN' : 'PIT SCREEN');

/** Each device once, as two tabs of one browser are one screen to the host. */
export function screenList(seen: readonly ScreenSeen[]): ScreenSeen[] {
  return [...new Map(seen.map((s, i) => [s.id ?? `${s.kind} ${i}`, s])).values()];
}

/** The screens that show a feature now. The pit page has the next matches and the rankings side by side. */
export function screensWith(now: CrowdNow, id: CrowdId): string[] {
  const has = (s: ScreenSeen) => answers(now, s) && (s.shows === id || (id === 'breakClock' && s.shows === 'break') || (s.shows === 'pit' && (id === 'upNext' || (id === 'rankings' && now.ready.rankings?.why === null))));
  return crowdOn(now.settings, id) ? [...new Set(screenList(now.seen).filter(has).map(KIND_NAME))] : [];
}

export type ListPick = CrowdGroup | 'fun' | 'on' | 'needs' | 'changed';

/** Switched on, with nothing it could show until the host does something. */
export const needsSetup = (now: CrowdNow, f: CrowdFeature): boolean => f.id === 'thanks' && crowdOn(now.settings, 'thanks') && now.settings.thanks !== undefined && now.settings.thanks.every((c) => c.off);
/** Not as it was before there were switches. */
export const isChanged = (s: CrowdSettings, f: CrowdFeature): boolean => crowdOn(s, f.id) !== f.today;

export function featureList(now: CrowdNow, pick: ListPick, typed = ''): CrowdFeature[] {
  const words = typed.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length > 0) return CROWD_FEATURES.filter((f) => words.every((w) => `${f.name} ${f.line} ${f.search}`.toLowerCase().includes(w)));
  return CROWD_FEATURES.filter((f) => (pick === 'on' ? crowdOn(now.settings, f.id) : pick === 'needs' ? needsSetup(now, f) : pick === 'changed' ? isChanged(now.settings, f) : f.group === pick));
}

export interface Undo {
  /** What was done. */
  words: string;
  change: CrowdChange;
}

const onOff = (on: boolean) => (on ? 'ON' : 'OFF');

/** What takes one change back, from the settings before it. Null where there is nothing to take back. */
export function undoOf(s: CrowdSettings, change: CrowdChange): Undo | null {
  if ('on' in change) {
    const ids = Object.keys(change.on) as CrowdId[];
    const to = change.on[ids[0]!];
    return { words: ids.length === 1 ? `${crowdFeature(ids[0]!)!.name} ${onOff(to ?? crowdFeature(ids[0]!)!.today)}` : `${ids.length} FEATURES`, change: { on: Object.fromEntries(ids.map((id) => [id, s.on?.[id] ?? null])) } };
  }
  if ('allOff' in change) {
    // Only what this press turned off: BACK ON would also bring back what an earlier ALL OFF did.
    const stopped = CROWD_FEATURES.filter((f) => f.id !== 'upNext' && crowdOn(s, f.id));
    return stopped.length > 0 ? { words: 'ALL OFF', change: { on: Object.fromEntries(stopped.map((f) => [f.id, s.on?.[f.id] ?? null])) } } : null;
  }
  if ('backOn' in change) return s.wasOn ? { words: `${s.wasOn.length} BACK ON`, change: { on: Object.fromEntries(s.wasOn.map((id) => [id, false])) } } : null;
  if ('minutesLate' in change) return { words: `MINUTES ${change.minutesLate ? 'SHOWN' : 'HIDDEN'}`, change: { minutesLate: !change.minutesLate } };
  if ('teamTimes' in change) return { words: `TIMES ${change.teamTimes ? 'SHOWN' : 'HIDDEN'}`, change: { teamTimes: !change.teamTimes } };
  if ('autopilot' in change) return { words: `AUTOPILOT ${onOff(change.autopilot)}`, change: { autopilot: !change.autopilot } };
  if ('fun' in change) {
    const [id, on] = Object.entries(change.fun)[0]!;
    return { words: `${funFormat(id)!.title.toUpperCase()} ${onOff(on)}`, change: { fun: { [id]: !on } } };
  }
  if ('pause' in change || 'hold' in change || 'ceremony' in change) return null;
  if ('card' in change) {
    const cards = s.thanks ?? READY_THANKS;
    const was = cards.find((c) => c.id === change.card.id);
    if (was) return { words: `${was.title} ${change.card.remove ? 'TAKEN OUT' : change.card.off === undefined ? 'CHANGED' : change.card.off ? 'HIDDEN' : 'SHOWN'}`, change: { card: { id: was.id, title: was.title, line: was.line, off: was.off === true } } };
    // A new card gets the first free number, as in the core.
    let n = 1;
    while (cards.some((c) => c.id === `own${n}`)) n += 1;
    return { words: 'NEW CARD', change: { card: { id: `own${n}`, remove: true } } };
  }
  const was = s.screens?.find((x) => x.id === change.screen.id);
  return { words: `${(change.screen.name ?? was?.name ?? 'SCREEN').toUpperCase()} ${was && change.screen.name === was.name ? (change.screen.group ?? was.group).toUpperCase() : 'NAMED'}`, change: { screen: was ? { ...was } : { id: change.screen.id, name: null } } };
}

export interface Tile {
  id: CrowdId;
  name: string;
  /** "0:14, FITS", "TOO LONG", "HOW LONG", or why not. */
  says: string;
  open: boolean;
}

/** The SHOW NOW buttons for one main screen. `anyway`: SHOW ANYWAY was pressed. */
export function showTiles(now: CrowdNow, screen: CrowdScreenNow, anyway = false): Tile[] {
  const locked = screen.locked !== null && !(anyway && screen.anyway);
  return CROWD_FEATURES.filter((f) => f.show).map((f) => {
    const { sec, why } = now.ready[f.id] ?? { sec: null, why: 'NOT READY' };
    const long = !anyway && screen.long.includes(f.id);
    return { id: f.id, name: f.name, says: why ?? (long ? `${clock(sec!)}, TOO LONG` : sec === null ? 'UNTIL IT IS OVER' : `${clock(sec)}, FITS`), open: !locked && why === null && !long };
  });
}

/** An item with no length of its own is asked about for its last 20 seconds. */
export function asksToKeep(now: CrowdNow, atMs: number): number | null {
  const { item } = now.live;
  if (!item || (!item.pin && crowdFeature(item.id)!.lengthSec !== null)) return null;
  const left = Math.ceil((item.until - atMs) / 1000);
  return left <= 20 && left > 0 ? left : null;
}
