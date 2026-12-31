/**
 * How long results and PLAYED AGAIN stay on the screens. The core works it
 * out from the log and sends it to every screen, so all of them agree and a
 * screen that starts late shows the same. All times are in ms since 1970.
 */

import type { DayRun } from './allinone/day-late.js';
import { isPracticeMatch } from './match.js';
import type { MatchRecord, OpenArenaState } from './state.js';

/** Seconds a result stays on the big screens when the event set nothing. */
export const RESULT_SEC = 30;

/** The match shows its full result page from `from` until `until`. A match that covers it takes that time away, and the page comes back after it for what was left. */
export interface ResultTime {
  matchKey: string;
  /** Null while a match on the same field covers it. */
  from: number | null;
  until: number | null;
  /** While it is covered it stays readable as a strip until here. */
  strip?: number;
}

export interface ScreenTimes {
  resultSec: number;
  /** Seconds before its expected start that a loaded match takes the main screen. Null: as soon as it is loaded. */
  leadSec: number | null;
  /** Newest first: the last results of each field. */
  results: ResultTime[];
  /** The matches set to be played again, while the screens say so. */
  again: Array<{ matchKey: string; until: number }>;
  /** A result stays the picture between two matches until the next one. */
  untilNext?: true;
  /** Since when HOLD EVENT is on: the lead time stands still. */
  heldAt?: number;
}

/** How many results of a field a screen can still need. */
const KEPT = 3;
const NEEDS_SCREEN = new Set(['running', 'scoring', 'underReview', 'committed', 'aborted']);

/** When a result came out: the post, or for a practice match the save, so KEEP later starts no second time. */
function outAt(r: MatchRecord, committedAt: string | undefined): number {
  if (isPracticeMatch(r.match)) return Date.parse(r.savedAt ?? committedAt ?? r.postedAt ?? '');
  return r.state === 'posted' ? Date.parse(r.postedAt ?? '') : NaN;
}

export function screenTimes(state: Pick<OpenArenaState, 'matches' | 'scoring' | 'event' | 'hold'>): ScreenTimes {
  const { settings } = state.event;
  const resultSec = settings?.resultSec ?? RESULT_SEC;
  const hold = resultSec * 1000;
  const records = Object.values(state.matches.byKey);
  const out = records.flatMap((r) => {
    if (r.state !== 'posted' && !(r.state === 'committed' && isPracticeMatch(r.match))) return [];
    const result = state.scoring.results[r.match.matchKey];
    const at = result ? outAt(r, result.committedAt) : NaN;
    return Number.isFinite(at) ? [{ r, at }] : [];
  });
  // The log says which post is the newest, never the clock, which may be turned back.
  const posts = out.filter(({ r }) => !isPracticeMatch(r.match)).sort((a, b) => (b.r.postedSeq ?? 0) - (a.r.postedSeq ?? 0) || b.at - a.at);
  let newest = Infinity;
  const inOrder = posts.filter(({ at }) => {
    if (at > newest) return false;
    newest = at;
    return true;
  });
  const all = [...inOrder, ...out.filter(({ r }) => isPracticeMatch(r.match))].sort((a, b) => b.at - a.at);

  const seen = new Map<string, number>();
  const results: ResultTime[] = [];
  for (const { r, at } of all) {
    const { fieldId, matchKey } = r.match;
    const n = (seen.get(fieldId) ?? 0) + 1;
    seen.set(fieldId, n);
    if (n > KEPT) continue;
    let time: ResultTime = { matchKey, from: at, until: at + hold };
    // The first match that started on this field while the page was up.
    const cover = records.filter((c) => c !== r && c.match.fieldId === fieldId && c.startedAt !== null && Date.parse(c.startedAt) >= at && Date.parse(c.startedAt) < at + hold).sort((a, b) => Date.parse(a.startedAt!) - Date.parse(b.startedAt!))[0];
    if (cover) {
      const covered = Date.parse(cover.startedAt!);
      const gap = NEEDS_SCREEN.has(cover.state) ? NaN : Date.parse(cover.state === 'posted' ? (cover.postedAt ?? '') : (cover.since ?? ''));
      time = { matchKey, ...(Number.isFinite(gap) ? { from: gap, until: gap + hold - (covered - at) } : { from: null, until: null }), strip: covered + hold };
    }
    results.push(time);
  }

  const again = records.flatMap((r) => (r.state === 'replayPending' && r.since ? [{ matchKey: r.match.matchKey, until: Date.parse(r.since) + hold }] : []));
  return {
    resultSec,
    leadSec: settings?.screenLeadSec ?? null,
    results,
    // Only the newest few, so the list never grows with the event.
    again: again.sort((a, b) => b.until - a.until).slice(0, KEPT),
    ...(settings?.resultUntilNext === true ? { untilNext: true as const } : {}),
    ...(state.hold ? { heldAt: Date.parse(state.hold.from ?? state.hold.at) } : {}),
  };
}

/** A break of the saved day plan that is on now, as the screens need it: nothing else of the plan is public. */
export interface ScreenBreak {
  kind: 'lunch' | 'break';
  title: string;
  from: number;
  /** When play goes on, rounded up to a whole minute, so the time on the screens is never over already. A break of one press ends to the second. */
  to: number;
}

/** A fun match of the day plan that starts soon or is on, as the pit screen needs it: no teams. */
export interface ScreenFun {
  title: string;
  from: number;
  to: number;
  /** It was canceled before it started. */
  notNow?: true;
}

/** The lunch or break of the plan that is on at `nowMs`, by how the day really goes, or null. */
export function screenBreak(run: Pick<DayRun, 'blocks' | 'playoffs'>, nowMs: number): ScreenBreak | null {
  const breaks = [
    ...run.blocks.flatMap((b) => ((b.kind === 'lunch' || b.kind === 'break') && !b.inside ? [{ kind: b.kind, title: b.title, from: b.start, to: b.end, exact: b.pressed === true }] : [])),
    ...run.playoffs.flatMap((m) => (m.breakFrom === undefined ? [] : [{ kind: 'break' as const, title: 'Break', from: m.breakFrom, to: m.start, exact: false }])),
  ];
  const on = breaks.find((b) => nowMs >= b.from && nowMs < b.to);
  if (!on) return null;
  const { exact, ...shown } = on;
  return exact ? shown : { ...shown, to: Math.ceil(on.to / 60_000 - 1e-6) * 60_000 };
}
