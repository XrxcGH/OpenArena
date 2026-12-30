/** A made-up event for the autopilot: the matches are put in by hand, and the clock goes on only when a test says so. */

import { crowdView, screenTimes, type CrowdSettings, type ScreenBreak } from '@openarena/domain';
import { Crowd } from '../src/crowd.js';
import type { PlanParts } from '../src/auto-facts.js';
// @ts-ignore The order of the screens is plain JavaScript.
import { screenOrder } from '../../../surfaces/shared/screen-order.js';

export const MIN = 60_000;
export const iso = (at: number) => new Date(at).toISOString();
export const EVERY_ON = { upNext: true, rankings: true, teamsNext: true, breakClock: true, thanks: true, bestOfDay: true };
export const BEST = { day: { from: 0, to: Number.MAX_SAFE_INTEGER }, high: { score: 90, playoff: false, sides: [], more: 0 }, climb: null };

export interface World {
  now: number;
  /** The clock that nobody sets. */
  steady: number;
  settings: CrowdSettings;
  pause: ScreenBreak | null;
  plan: PlanParts | null;
  leadSec: number | null;
  best: boolean;
  /** Runs inside each look of the autopilot. */
  inLook: (() => void) | null;
  robot: { on: boolean; driving: boolean };
}

export function autoWorld(start: number, more: { fields?: number; teams?: number; crowd?: CrowdSettings; leadSec?: number | null; lookMs?: number } = {}) {
  const w: World = { now: start, steady: 0, settings: more.crowd ?? { on: EVERY_ON, autopilot: true }, pause: null, plan: null, leadSec: more.leadSec === undefined ? 60 : more.leadSec, best: true, inLook: null, robot: { on: false, driving: false } };
  const fields = Array.from({ length: more.fields ?? 1 }, (_, i) => ({ fieldId: String(i + 1), label: `Field ${i + 1}` }));
  let seq = 1;
  let starts = 0;
  const events: any[] = [];
  const state: any = {
    meta: { get lastSeq() { return seq; } }, mode: { fieldMode: 'allInOne' }, alerts: { emergency: null, statusCard: null },
    teams: { order: ['99901'], byNumber: {} }, rankings: { standings: null }, scoring: { results: {}, disputes: [] }, playoffs: null,
    event: { settings: { name: 'Autopilot scrimmage', timeZone: 'America/Los_Angeles', fields } }, matches: { byKey: {}, order: [], onField: {} },
  };
  const shown = (live: any) => {
    w.inLook?.();
    const { selection, bracket } = state.playoffs ?? {};
    const crowd = { ...crowdView(w.settings, { teams: more.teams ?? 24, ranked: more.teams ?? 24 }), best: w.best ? BEST : null, ...live };
    return { ...state, results: state.scoring.results, playoffs: state.playoffs && { selection, bracket: bracket ?? null, ...(selection.status === 'open' ? { screen: {} } : {}) }, screens: { ...screenTimes(state), leadSec: w.leadSec, crowd: { ...crowd, on: { ...crowd.on, ...Object.fromEntries(live.off.map((id: string) => [id, false])) } }, ...(w.pause ? { break: w.pause } : {}) } };
  };
  const make = () => new Crowd({ state: () => state, shown, settings: () => w.settings, plannedBreak: () => w.pause, plan: () => w.plan, screens: () => [], recent: () => events, now: () => new Date(w.now), steady: () => w.steady, robot: () => w.robot, lookMs: more.lookMs ?? 10_000 });
  const box = { crowd: make() };
  const say = (type: string, data: object = {}) => {
    const ev = { type, seq: (seq += 1), at: iso(w.now), data };
    events.push(ev);
    box.crowd.onEvent(ev as any);
  };
  const add = (n: number, at: number, fieldId = '1', level = 'qualification') => {
    const matchKey = `${level[0]}${n}`;
    state.matches.byKey[matchKey] = { state: 'scheduled', startedAt: null, since: iso(w.now), match: { matchKey, level, number: n, fieldId, scheduledStart: iso(at), sides: [{ id: 'red', teams: [`99${n}01`] }, { id: 'blue', teams: [`99${n}02`] }] } };
    state.matches.order.push(matchKey);
    return matchKey;
  };
  const set = (key: string, to: string, extra: object = {}) => {
    const r = state.matches.byKey[key];
    state.matches.byKey[key] = { ...r, state: to, since: iso(w.now), ...extra };
    if (to === 'loaded') state.matches.onField[r.match.fieldId] = key;
    if (to === 'posted') state.scoring = { ...state.scoring, results: { ...state.scoring.results, [key]: { committedAt: iso(w.now) } } };
    if (to === 'posted') state.rankings = { standings: { rows: Array.from({ length: more.teams ?? 24 }, () => ({})) } };
    say(to === 'running' ? 'match.started' : `match.${to}`, { matchKey: key, fieldId: r.match.fieldId });
  };
  const step = (sec = 1) => {
    for (let i = 0; i < sec; i += 1) {
      w.now += 1000;
      w.steady += 1000;
      box.crowd.tick();
    }
  };
  return {
    w, state, add, say, step, box,
    get crowd() { return box.crowd; },
    load: (key: string) => set(key, 'loaded'),
    start: (key: string) => set(key, 'running', { startedAt: iso(w.now), startedSeq: (starts += 1) }),
    set,
    post: (key: string) => set(key, 'posted', { postedAt: iso(w.now), postedSeq: seq + 1 }),
    raise: () => {
      state.alerts = { ...state.alerts, emergency: { id: 'e', kind: 'medical', message: '' } };
      say('emergency.raised');
    },
    clear: () => {
      state.alerts = { ...state.alerts, emergency: null };
      say('emergency.cleared');
    },
    /** One press of a mark, saved at once. */
    mark: (change: Record<string, unknown>) => {
      const ctx = {};
      const why = box.crowd.mark(ctx, change);
      if (why) return why;
      w.settings = box.crowd.base();
      box.crowd.settled(ctx, 'saved');
      return null;
    },
    /** The core stops and starts again: only the log and the saved settings are left. */
    restart: () => {
      box.crowd = make();
      box.crowd.tick();
    },
    order: (fieldId: string | null = null, at = w.now) => screenOrder(shown(box.crowd.live()), at, { fieldId }) as { kind: string; record: any; item: any; auto: any; card: any; base: boolean },
  };
}
