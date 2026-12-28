/** What the CROWD page says and counts, apart from how it looks. */

import { CROWD_FEATURES, READY_THANKS, crowdFeature, crowdOn, type CrowdChange, type CrowdFeature, type CrowdGroup, type CrowdId, type CrowdNow, type CrowdScreenNow, type CrowdSettings, type ScreenSeen } from '@openarena/domain';

export const clock = (sec: number): string => `${Math.floor(Math.max(0, sec) / 60)}:${String(Math.max(0, Math.round(sec)) % 60).padStart(2, '0')}`;

/** What a screen draws, by the word it sent. */
const SHOWS: Record<string, string> = {
  emergency: 'EMERGENCY', camera: 'CAMERA', match: 'A MATCH', result: 'RESULT', loaded: 'LINEUP', again: 'PLAYED AGAIN', selection: 'ALLIANCE SELECTION', break: 'BREAK COUNTDOWN',
  card: 'DELAY CARD', alliances: 'ALLIANCES', bracket: 'PLAYOFFS', champion: 'CHAMPIONS', idle: 'EVENT NAME', pit: 'PIT', pits: 'PIT LIST', turns: 'BY ITS TURNS',
};
export const showsWords = (word: string | undefined): string => (word === undefined ? 'NO ANSWER' : (crowdFeature(word)?.name ?? SHOWS[word] ?? word.toUpperCase()));

/** What has a main screen now, for the desk. */
export function onNow(now: CrowdNow, screen: CrowdScreenNow): string {
  if (now.emergency) return 'EMERGENCY';
  const { item } = now.live;
  if (screen.kind === 'item' && item) return crowdFeature(item.id)!.name;
  if (screen.kind === 'result' && screen.match) return `RESULT OF ${screen.match.name}`;
  if (screen.kind === 'break') return (now.break?.title ?? 'Break').toUpperCase();
  if (screen.match) return screen.kind === 'again' ? `${screen.match.name} PLAYED AGAIN` : screen.match.name;
  const seen = mainScreens(now, screen.fieldId)[0]?.shows;
  return showsWords(screen.kind === 'turns' && seen && !crowdFeature(seen)?.show && !['bracket', 'champion', 'alliances', 'idle', 'teamsNext'].includes(seen) ? 'turns' : (seen ?? screen.kind));
}

/** The audience displays that show this picture. */
export const mainScreens = (now: CrowdNow, fieldId: string | null): ScreenSeen[] => now.seen.filter((s) => s.kind === 'display' && (now.fields.some((f) => f.fieldId === s.field) ? s.field : null) === fieldId);

/** "ON 2 OF 2": how many of them really draw the item. Null with no item there. */
export function itemOn(now: CrowdNow, screen: CrowdScreenNow): { on: number; of: number } | null {
  if (screen.kind !== 'item' || !now.live.item) return null;
  const all = mainScreens(now, screen.fieldId);
  return { on: all.filter((s) => s.item === now.live.item!.n).length, of: all.length };
}

export const KIND_NAME = (s: ScreenSeen): string => s.name?.toUpperCase() ?? (s.kind === 'display' ? 'MAIN SCREEN' : 'PIT SCREEN');

/** Each device once, as two tabs of one browser are one screen to the host. */
export function screenList(seen: readonly ScreenSeen[]): ScreenSeen[] {
  return [...new Map(seen.map((s, i) => [s.id ?? `${s.kind} ${i}`, s])).values()];
}

/** The screens that show a feature now. The pit page has the next matches and the rankings side by side. */
export function screensWith(now: CrowdNow, id: CrowdId): string[] {
  const has = (s: ScreenSeen) => s.shows === id || (id === 'breakClock' && s.shows === 'break') || (s.shows === 'pit' && (id === 'upNext' || (id === 'rankings' && now.ready.rankings?.why === null)));
  return crowdOn(now.settings, id) ? [...new Set(screenList(now.seen).filter(has).map(KIND_NAME))] : [];
}

export type ListPick = CrowdGroup | 'on' | 'needs' | 'changed';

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
  if ('allOff' in change) return { words: 'ALL OFF', change: { backOn: true } };
  if ('backOn' in change) return s.wasOn ? { words: `${s.wasOn.length} BACK ON`, change: { on: Object.fromEntries(s.wasOn.map((id) => [id, false])) } } : null;
  if ('minutesLate' in change) return { words: `MINUTES ${change.minutesLate ? 'SHOWN' : 'HIDDEN'}`, change: { minutesLate: !change.minutesLate } };
  if ('teamTimes' in change) return { words: `TIMES ${change.teamTimes ? 'SHOWN' : 'HIDDEN'}`, change: { teamTimes: !change.teamTimes } };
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
    // A loaded match takes the screen, so only what is over by then may go up. Without one the time is only a guess.
    const long = !anyway && sec !== null && screen.takes?.sec != null && sec > screen.takes.sec;
    return { id: f.id, name: f.name, says: why ?? (long ? `${clock(sec!)}, TOO LONG` : sec === null ? 'UNTIL IT IS OVER' : `${clock(sec)}, FITS`), open: !locked && why === null && !long };
  });
}

/** An item with no length of its own is asked about for its last 20 seconds. */
export function asksToKeep(now: CrowdNow, atMs: number): number | null {
  const { item } = now.live;
  if (!item || crowdFeature(item.id)!.lengthSec !== null) return null;
  const left = Math.ceil((item.until - atMs) / 1000);
  return left <= 20 && left > 0 ? left : null;
}
