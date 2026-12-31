/** What the autopilot must know, from the public state and the day plan. Nothing that waits for its post is in either. */

import { isPracticeMatch, type AutoFacts, type FirstThing, type MatchRecord, type OpenArenaState } from '@openarena/domain';
// @ts-ignore The screens are plain JavaScript; the core uses their times.
import { upcomingWithTimes } from '../../../surfaces/shared/model.js';

/** What a published day plan says about the parts of the day (allinone/day.ts). */
export interface PlanParts {
  /** It has qualification matches. True before they are published too. */
  matches: boolean;
  breaks: Array<{ from: number; to: number }>;
  selectionAt: number | null;
  /** The fun matches with robots that are still to come, for the desk. */
  fun: Array<{ title: string; count: number; from: number; to: number }>;
}

/** The public state, as far as this reads it. */
export interface ShownState {
  matches: OpenArenaState['matches'];
  alerts: OpenArenaState['alerts'];
  playoffs: { selection: { status: string }; bracket?: { champion?: number | null; format?: unknown } | null } | null;
  screens: { results: Array<{ until: number | null }>; break?: { from: number; to: number } };
}
type Times = (state: object, nowMs: number, fieldId: string | null) => Array<{ record: MatchRecord; atMs: number | null }>;

/** As aboutTime rounds (packages/domain/src/autopilot.ts). */
const LATE_MS = 5 * 60_000;

const PLAYING = new Set(['running', 'aborted', 'scoring', 'underReview', 'committed']);
const WAITING = new Set(['scheduled', 'loaded', 'replayPending']);
const ms = (iso: string | null | undefined): number | null => (Number.isFinite(Date.parse(iso ?? '')) ? Date.parse(iso!) : null);

export function autoFacts(shown: ShownState, plan: PlanParts | null, day: { from: number; to: number }, now: number, fieldId: string | null): AutoFacts {
  const records = Object.values(shown.matches.byKey).filter((r) => !isPracticeMatch(r.match));
  const quals = records.filter((r) => r.match.level === 'qualification');
  const pause = shown.screens.break ?? null;
  // The time 0: when the match is due, also when that is over.
  const up = (upcomingWithTimes as Times)(shown, 0, fieldId).find((u) => !isPracticeMatch(u.record.match));
  // Once it is late the autopilot says ABOUT, rounded up and never in the past. That time is never in a break either,
  // also just before one: else it moves with the clock until there is none.
  let soonest = up?.atMs ?? null;
  const told = ms(up?.record.match.scheduledStart);
  if (soonest !== null && told !== null && (soonest < now || soonest - told >= LATE_MS)) soonest = Math.ceil(Math.max(soonest, now) / LATE_MS) * LATE_MS;
  let expected = up?.atMs ?? null;
  for (const b of [...(plan?.breaks ?? [])].sort((a, b) => a.from - b.from)) if (soonest !== null && soonest >= b.from && soonest < b.to) expected = soonest = b.to;
  const allPosted = quals.length > 0 && quals.every((r) => r.state === 'posted');
  const status = shown.playoffs?.selection.status ?? 'none';
  const bracket = shown.playoffs?.bracket ?? null;
  const today = (at: number | null) => at !== null && at < day.to;
  const at = plan?.selectionAt ?? null;
  const selection = { planned: plan ? at !== null : bracket === null, today: at === null || today(at), opened: status !== 'none' || bracket !== null, at };

  const played = (r: MatchRecord) => !WAITING.has(r.state);
  // One left over from another day is of today, at a time nobody told yet.
  const given = records.map((r) => ({ r, at: ms(r.match.scheduledStart) }));
  const of = (list: typeof given): FirstThing | null => {
    const times = list.map((x) => x.at).filter((t): t is number => t !== null);
    return list.length === 0 ? null : { what: 'match', at: times.length > 0 ? Math.min(...times) : null };
  };
  const mine = (t: number | null) => t !== null && t >= day.from && t < day.to;
  const firstOf = (match: FirstThing | null, select: boolean): FirstThing | null => (select && at !== null && (match?.at ?? Infinity) > at ? { what: 'selection', at } : match);
  const old = given.some((x) => !played(x.r) && x.at !== null && x.at < day.from);
  return {
    day,
    break: pause && { from: pause.from, to: pause.to },
    playing: records.some((r) => PLAYING.has(r.state)) || shown.screens.results.some((t) => (t.until ?? 0) > now),
    planned: records.length > 0,
    willPlan: plan?.matches === true,
    started: records.some((r) => r.startedAt !== null && r.startedAt !== undefined),
    next: up ? { key: up.record.match.matchKey, given: ms(up.record.match.scheduledStart), expected, back: ms(shown.alerts.statusCard?.returnAt), loaded: up.record.state === 'loaded' } : null,
    allPosted,
    selection,
    bracket: bracket !== null,
    champion: typeof bracket?.champion === 'number',
    today: firstOf(old ? { what: 'match', at: null } : of(given.filter((x) => mine(x.at))), mine(at)),
    later: firstOf(of(given.filter((x) => !played(x.r) && x.at !== null && x.at >= day.to)), at !== null && at >= day.to && !selection.opened),
    begun: records.some((r) => mine(ms(r.startedAt))) || (mine(at) && selection.opened),
    left: given.some((x) => !played(x.r) && (x.at === null || x.at < day.to)) || (mine(at) && !selection.opened),
    results: Math.max(0, ...records.map((r) => r.postedSeq ?? 0)),
  };
}
