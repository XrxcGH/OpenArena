/**
 * Runs the chooser (packages/domain/src/autopilot.ts) once a second and after
 * each event, away from the work of a match. What it chose is kept and sent
 * with each beat, so nobody ever waits for it. A chooser that fails is switched
 * off, and the screens turn by themselves. One that takes too long three times
 * is off too, and tries again by itself after a minute, never during a match or
 * while a robot is driven.
 * Its memory is gone after a restart: each rest then starts again.
 */

import { runInThisContext } from 'node:vm';
import { aboutTime, autoMain, autoSide, autoSkip, bestIsToday, dayPart, firstView, newestStart, type AboutState, type AutoFacts, type AutoNow, type AutoScreen, type AutoShow, type BestOfDay, type CrowdAuto, type CrowdId, type CrowdLive, type CrowdSettings, type MatchRecord, type OpenArenaState } from '@openarena/domain';
// @ts-ignore The screens are plain JavaScript; the core asks their own order.
import { screenOrder, waitingLoaded } from '../../../surfaces/shared/screen-order.js';
// @ts-ignore The pace of play, as on the screens.
import { cycleSeconds, upcomingMatches } from '../../../surfaces/shared/model.js';
// @ts-ignore
import { TEAMS_PAGE } from '../../../surfaces/shared/crowd.js';
import { autoFacts, type PlanParts, type ShownState } from './auto-facts.js';
import type { EventDay, Marks } from './auto-marks.js';

/** One look may take this long while a match runs or robot control is on. */
export const LOOK_MS = 100;
/** And this long when nothing can move, so that a slow computer keeps the autopilot. */
export const LOOK_FREE_MS = 500;
const LOOKS = 3;
/** After it stopped because looks took too long, it tries again after this long. */
export const AGAIN_MS = 60_000;
/** After BACK TO NORMAL the autopilot goes on after this long. */
export const NORMAL_MS = 5 * 60_000;
/** Between two starts, while the event has no pace yet. */
const SPACING_MS = 10 * 60_000;

export interface AutoDeps {
  state: () => OpenArenaState;
  shown: (live: CrowdLive) => object;
  settings: () => CrowdSettings;
  /** What the desk chose, without the autopilot. */
  chosen: () => CrowdLive;
  marks: () => Marks;
  day: () => EventDay;
  plan: () => PlanParts | null;
  now: () => number;
  /** The next thank-you card. */
  card: () => string | undefined;
  tell: () => void;
  /** `driving`: it may move with no match running. `on`: robot control is on, and Stop All must never wait long. */
  robot?: () => { on: boolean; driving: boolean };
  /** Another limit for one look, for tests on a busy computer. */
  lookMs?: number;
}

interface Shown extends ShownState {
  hold?: unknown;
  screens: ShownState['screens'] & { leadSec: number | null; crowd: { on: Record<CrowdId, boolean>; sec: Partial<Record<CrowdId, number>>; thanks: unknown[]; best?: BestOfDay | null } };
  rankings: OpenArenaState['rankings'];
}
type Order = (state: object, nowMs: number, opts: { fieldId: string | null }) => { kind: string; base: boolean };
type Waiting = (state: object, nowMs: number, fieldId: string | null) => Array<{ takesMs: number | null }>;

/** Runs `look` and ends it when it takes too long, also in a loop that never ends. */
function within(look: () => void, ms: number): void {
  const at = Symbol.for('openarena.autopilot');
  const here = globalThis as unknown as Record<symbol, unknown>;
  here[at] = look;
  try {
    runInThisContext("globalThis[Symbol.for('openarena.autopilot')]()", { timeout: ms });
  } finally {
    delete here[at];
  }
}

export class Autopilot {
  #main = new Map<string, AutoScreen>();
  #side: AutoScreen | null = null;
  #about: AboutState | null = null;
  #start = 0;
  #sent: CrowdAuto | null = null;
  #json = '';
  #facts: AutoFacts | null = null;
  #normal: { until: number; results: number; part: string } | null = null;
  #over = 0;
  /** When it stopped because looks took too long. Null for an error, which would only come again. */
  #slowAt: number | null = null;
  #cards = new Map<number, string | undefined>();
  failed = false;

  constructor(private readonly d: AutoDeps) {}

  /** What it chose last. Every item in it has an end. */
  chose = (): CrowdAuto | null => this.#sent;

  /** AUTOPILOT was pressed: a fresh start. */
  again(): void {
    this.failed = false;
    this.#slowAt = null;
    this.#over = 0;
    this.#stop();
  }

  tick = (): void => {
    if (this.failed && (this.#slowAt === null || Math.abs(this.d.now() - this.#slowAt) < AGAIN_MS)) return;
    try {
      if (this.d.state().mode.fieldMode === 'linked' || !(this.d.settings().autopilot || this.d.marks().held !== null)) return this.#stop();
      const robot = this.d.robot?.() ?? { on: false, driving: false };
      // One look that took too long is enough while a match runs or a robot is driven.
      const busy = robot.driving || Object.values(this.d.state().matches.byKey).some((r) => r.state === 'running');
      if (this.#over > 0 && busy) return;
      within(this.#look, this.d.lookMs ?? (busy || robot.on ? LOOK_MS : LOOK_FREE_MS));
      this.#over = 0;
      if (!this.failed) return;
      this.failed = false;
      this.#slowAt = null;
      console.error('The autopilot is back.');
      this.d.tell();
    } catch (err) {
      const slow = (err as { code?: string }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT';
      if (slow && (this.#over += 1) < LOOKS) return;
      const again = this.failed;
      this.#stop();
      this.failed = true;
      this.#slowAt = slow ? this.d.now() : null;
      if (again && slow) return;
      console.error(slow ? 'The autopilot stopped, because this computer is too slow now. It tries again by itself.' : 'The autopilot stopped. The screens turn by themselves.', err);
      this.d.tell();
    }
  };

  /** BACK TO NORMAL: quiet until a result is posted, the part of the event changes, or the time is over. */
  normal(): void {
    if (!this.#facts) return;
    const now = this.d.now();
    this.#normal = { until: now + NORMAL_MS, results: this.#facts.results, part: partOf(this.#facts) };
    this.#drop(now);
    this.tick();
  }

  /** SKIP. False when there is nothing to skip. */
  skip(): boolean {
    const now = this.d.now();
    let any = false;
    for (const [k, s] of this.#main) {
      const next = autoSkip(s, now);
      if (next !== s) any = true;
      this.#main.set(k, next);
    }
    if (any) this.tick();
    return any;
  }

  /** A thank-you card that goes off leaves at once. */
  cardOff(id: string): void {
    const has = (s: AutoScreen | null) => s?.item?.card === id;
    const now = this.d.now();
    for (const [k, s] of this.#main) if (has(s)) this.#main.set(k, autoSkip(s, now));
    if (has(this.#side)) this.#side = autoSkip(this.#side!, now);
    this.tick();
  }

  /** What the strip says about it. */
  says(now: number): { then: { id: CrowdId; at: number } | null; normalUntil: number | null; late: { key: string; min: number } | null } {
    const f = this.#facts;
    const due = f?.next?.expected ?? null;
    const late = this.#sent && f && due !== null && !f.break && !f.playing && f.next!.back === null && now - due > this.#spacing ? { key: f.next!.key, min: Math.floor((now - due) / 60_000) } : null;
    return { then: this.#sent ? (this.#main.get('')?.then ?? null) : null, normalUntil: this.#normal?.until ?? null, late };
  }
  #spacing = SPACING_MS;

  #drop(now: number): void {
    for (const [k, s] of this.#main) if (s.item) this.#main.set(k, autoSkip(s, now));
    if (this.#side?.item) this.#side = autoSkip(this.#side, now);
  }

  #stop(): void {
    if (!this.#sent && this.#main.size === 0) return;
    this.#main.clear();
    [this.#side, this.#about, this.#sent, this.#facts, this.#normal, this.#json] = [null, null, null, null, null, ''];
    this.d.tell();
  }

  #look = (): void => {
    const now = this.d.now();
    if (this.#main.size === 0) this.#start = now;
    const chosen = this.d.chosen();
    const shown = this.d.shown(chosen) as Shown;
    const { crowd } = shown.screens;
    const day = this.d.day();
    const plan = this.d.plan();
    const marks = this.d.marks();
    const fields = this.d.state().event.settings?.fields ?? [];
    const facts = autoFacts(shown, plan, day, now, null);
    this.#facts = facts;
    this.#spacing = ((cycleSeconds as (s: object, f: null) => number | null)(shown, null) ?? SPACING_MS / 1000) * 1000;

    const marked = marks.paused !== null || marks.held !== null || marks.ceremony !== null || Boolean(this.d.state().hold);
    const n = this.#normal;
    if (n && (marked || now >= n.until || facts.results > n.results || partOf(facts) !== n.part)) this.#normal = null;

    const coming = (upcomingMatches as (s: object, f: null) => MatchRecord[])(shown, null).length > 0;
    const has: Record<CrowdId, boolean> = { upNext: coming, rankings: (shown.rankings.standings?.rows.length ?? 0) > 0, teamsNext: coming, breakClock: facts.break !== null, thanks: crowd.thanks.length > 0, bestOfDay: bestIsToday(crowd.best, now) };
    const ready = Object.fromEntries((Object.keys(has) as CrowdId[]).filter((id) => has[id] && crowd.on[id]).map((id) => [id, crowd.sec[id] ?? 0])) as AutoNow['ready'];
    // Every page of every team's next match gets its time.
    if (ready.teamsNext !== undefined) {
      const teams = new Set([...this.d.state().teams.order, ...(upcomingMatches as (s: object, f: null) => MatchRecord[])(shown, null).flatMap((r) => r.match.sides.flatMap((s) => s.teams))]);
      ready.teamsNext *= Math.max(1, Math.ceil(teams.size / (TEAMS_PAGE as number)));
    }
    const leadMs = (shown.screens.leadSec ?? 0) * 1000;
    const with_ = (part: string) => ({ ...shown, screens: { ...shown.screens, crowd: { ...crowd, auto: { main: { '': { part, base: 'upNext', since: 0, item: null } } } } } });
    const urgent = this.d.state().alerts.emergency !== null;
    const quiet = marked || this.#normal !== null;
    const starts = newestStart(this.d.state().matches);

    const main: Record<string, AutoShow> = {};
    for (const fieldId of [null, ...(fields.length > 1 ? fields.map((f) => f.fieldId) : [])]) {
      const f = fieldId === null ? facts : autoFacts(shown, plan, day, now, fieldId);
      const view = with_(dayPart(f, now));
      const order = (screenOrder as Order)(view, now, { fieldId });
      const busy = urgent || !(order.kind === 'turns' || order.kind === 'break' || (order.kind === 'result' && order.base));
      const takes = (waitingLoaded as Waiting)(view, now, fieldId).flatMap((w) => (w.takesMs === null ? [] : [now + w.takesMs]));
      const next = this.#carded(autoMain(this.#main.get(fieldId ?? '') ?? null, f, { now, ready, start: this.#start, busy, quiet, leadMs, starts, takesAt: takes.length > 0 ? Math.min(...takes) : null }));
      this.#main.set(fieldId ?? '', next);
      main[fieldId ?? ''] = sent(next, busy);
    }
    this.#side = this.#carded(autoSide(this.#side, facts, { now, ready, start: this.#start, busy: urgent, quiet, leadMs, starts }));
    this.#about = aboutTime(this.#about, facts.next, now);
    const time = this.#about && { key: this.#about.key, at: this.#about.at };
    const auto: CrowdAuto = { main, side: sent(this.#side, urgent), time, first: firstView(dayPart(facts, now), facts, time), selectionAt: facts.selection.today && !facts.selection.opened ? facts.selection.at : null };
    const json = JSON.stringify(auto);
    if (json === this.#json) return;
    [this.#sent, this.#json] = [auto, json];
    this.d.tell();
  };

  /** Two screens that start the cards in the same second have the same one. */
  #carded(s: AutoScreen): AutoScreen {
    if (s.item?.id !== 'thanks' || s.item.card !== undefined) return s;
    if (!this.#cards.has(s.item.n)) this.#cards = new Map([[s.item.n, this.d.card()]]);
    const card = this.#cards.get(s.item.n);
    return card === undefined ? s : { ...s, item: { ...s.item, card } };
  }
}

/** While something else has the screen the base picture starts anew each second, which no screen needs to hear. */
const sent = (s: AutoScreen, busy: boolean): AutoShow => ({ part: s.part, base: s.base, since: busy ? 0 : s.since, item: s.item });

/** What ends BACK TO NORMAL when it changes. */
const partOf = (f: AutoFacts): string => JSON.stringify([f.break?.from ?? 0, f.selection.opened, f.day.from]);
