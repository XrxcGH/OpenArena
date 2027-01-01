/**
 * The day plan commands. The page works out every plan with the same functions
 * (packages/domain/src/allinone/day-*.ts); this checks each change again,
 * writes it, and turns the plan into a schedule and into new times.
 */

import { canonicalize, formatAt, type AnyEnvelope, type EnvelopeInput } from '@openarena/event-log';
import { MOST_MATCHES_PER_TEAM, breakContentSec, dayFacts, daySeason, differsWords, followSettings, lateWays, matchDay, newTimes, planSettings, qualDay, readCrowd, readDayPlan, runDay, says, screenBreak, shapeFromProfile, solveDaySteps, stableRun, takeSettings, type DayFacts, type DayPlan, type DayResult, type DaySeason, type OpenArenaState, type ScreenBreak, type ScreenFun } from '@openarena/domain';
import { byOf, type Actor, type CommandResult, type Engine } from './engine.js';
import type { PlanParts } from '../auto-facts.js';
import { runInSlices } from './slices.js';

export interface DayDeps {
  append: (input: EnvelopeInput) => AnyEnvelope;
  state: () => OpenArenaState;
  now: () => Date;
}

type Input = Record<string, unknown>;
const refuse = (text: string, status = 409, problems?: string[]): CommandResult<never> => ({ ok: false, status, says: text, ...(problems ? { problems } : {}) });

/** What the planner needs of the open event, or null without one. */
export function seasonOf(e: Engine): DaySeason | null {
  const [settings, pack, profile] = [e.settings(), e.pack(), e.profile()];
  return settings && pack && profile ? daySeason(pack, shapeFromProfile(profile, settings.tables.map((t) => t.tableId)), settings, e.state) : null;
}

/** The saved plan with the alliances and the pick clock of the event settings. */
const planOf = (e: Engine, season: DaySeason | null): DayPlan | undefined => {
  const plan = e.state.schedule.day?.plan;
  return plan && season ? followSettings(plan, season) : plan;
};

/** The cycle and breaks the plan gives the bracket that is being played, or null without a plan for it. */
export function plannedPace(e: Engine): { cycleMs: number; breaksMs: Record<string, number> } | null {
  const season = seasonOf(e);
  const plan = planOf(e, season);
  if (!plan?.playoffs || !season || plan.playoffs.formatId !== e.state.playoffs?.bracket.format?.id) return null;
  const { breaks, cycleSec } = plan.playoffs;
  const ids = new Set([...Object.keys(breaks), ...plan.awards.flatMap((a) => a.before ?? []), ...plan.blocks.flatMap((b) => (b.place.at === 'playoff' ? b.place.before : []))]);
  return { cycleMs: cycleSec * 1000, breaksMs: Object.fromEntries([...ids].map((id) => [id, Math.max((breaks[id] ?? 0) * 60, breakContentSec(plan, id, season)) * 1000])) };
}

/** The earliest start the plan gives the first playoff match: after lunch, or the next morning. */
export function plannedPlayoffStart(e: Engine, seriesId: string, now: number): number {
  const season = seasonOf(e);
  const plan = planOf(e, season);
  if (!plan?.playoffs || !season || plan.playoffs.formatId !== e.state.playoffs?.bracket.format?.id) return -Infinity;
  const run = runDay(plan, season, dayFacts(e.state, now));
  const first = 'problem' in run ? undefined : run.playoffs[0];
  return first?.id === seriesId ? Math.ceil(first.start / 60_000 - 1e-6) * 60_000 : -Infinity;
}

/** How long a worked-out break holds while nothing happens at the event. */
const BREAK_LOOK_MS = 5000;
/** How long before its start the screens tell of a fun match. */
const FUN_SOON_MS = 60 * 60_000;
/** How long the screens say that a canceled fun match is not now. */
const NOT_NOW_MS = 10 * 60_000;

export class Day {
  /** The last break worked out for the screens. */
  #break: { state: OpenArenaState; lastSeq: number; at: number; on: ScreenBreak | null; parts: PlanParts | null } | null = null;

  constructor(
    private readonly d: DayDeps,
    private readonly e: Engine,
  ) {}

  /** The lunch or break of the saved plan that is on now, for the screens. Each screen's beat asks, so it is worked out once for all. */
  breakNow(): ScreenBreak | null {
    const now = this.d.now().getTime();
    const { on } = this.#look(now);
    return on && now < on.to ? on : null;
  }

  /** The fun match with robots that was just canceled, or that starts within the hour or is on, for the screens. A planned one only while a format is on. */
  funNow(): ScreenFun | null {
    const now = this.d.now().getTime();
    const off = this.d.state().matches.funCanceled;
    const from = Date.parse(off?.at ?? '');
    if (off && now < from + NOT_NOW_MS) return { title: off.title, from, to: from + NOT_NOW_MS, notNow: true };
    const next = this.#look(now).parts?.fun.find((f) => f.count > 0 && now >= f.from - FUN_SOON_MS && now < f.to);
    if (!next || !readCrowd(this.d.state().event.settings?.crowd).fun?.length) return null;
    return { title: next.title, from: next.from, to: next.to };
  }

  /** The parts of the day for the autopilot, from the same look. */
  parts(): PlanParts | null {
    return this.#look(this.d.now().getTime()).parts;
  }

  #look(now: number): { on: ScreenBreak | null; parts: PlanParts | null } {
    const state = this.d.state();
    const had = this.#break;
    const same = had && had.state === state && had.lastSeq === state.meta.lastSeq && now >= had.at && now - had.at < BREAK_LOOK_MS;
    if (!same) this.#break = { state, lastSeq: state.meta.lastSeq, at: now, ...this.#runNow(now) };
    return this.#break!;
  }

  #runNow(now: number): { on: ScreenBreak | null; parts: PlanParts | null } {
    const none = { on: null, parts: null };
    if (this.d.state().mode.fieldMode === 'linked') return none;
    const season = seasonOf(this.e);
    const plan = planOf(this.e, season);
    if (!plan || !season) return none;
    // No time of the plan is public before the schedule is.
    if (!this.#published()) return { on: null, parts: { matches: true, breaks: [], selectionAt: null, fun: [] } };
    const run = runDay(plan, season, this.#facts());
    if ('problem' in run) return none;
    const breaks = [...run.blocks.filter((b) => (b.kind === 'lunch' || b.kind === 'break') && !b.inside).map((b) => ({ from: b.start, to: b.end })), ...run.playoffs.flatMap((m) => (m.breakFrom === undefined ? [] : [{ from: m.breakFrom, to: m.start }]))];
    const counts = new Map(plan.blocks.flatMap((b) => (b.fun?.who === 'robots' ? [[b.id, b.fun.count] as const] : [])));
    const fun = run.blocks.flatMap((b) => (counts.has(b.id) && b.end > now ? [{ title: b.title, count: counts.get(b.id)!, from: b.start, to: b.end }] : []));
    return { on: screenBreak(run, now), parts: { matches: true, breaks, selectionAt: run.blocks.find((b) => b.kind === 'selection')?.start ?? null, fun } };
  }

  #write(type: 'desk.day.saved' | 'desk.day.times', data: object, by: string): AnyEnvelope {
    return this.d.append({ program: this.e.program(), eventKey: this.e.eventKey(), source: 'openarena', confidence: 'authoritative', visibility: type === 'desk.day.times' ? 'public' : 'private', type, data: data as Record<string, unknown>, by });
  }

  #season(): DaySeason | CommandResult<never> {
    if (this.d.state().mode.fieldMode === 'linked') return refuse(says('mode.linkedStandby'));
    return seasonOf(this.e) ?? refuse(says(this.e.settings() ? 'aio.packMissing' : 'aio.eventNotSetUp'));
  }

  #published(): boolean {
    return this.d.state().schedule.publishedLevels.includes('qualification');
  }

  #facts(): DayFacts {
    return dayFacts(this.d.state(), this.d.now().getTime());
  }

  /** A window that shows an older plan is refused, so two people never overwrite each other. */
  #old(rev: unknown): CommandResult<never> | null {
    const now = this.d.state().schedule.day?.rev ?? 0;
    return rev === now ? null : refuse('The plan was changed in another window. Look at it and make your change again.', 409);
  }

  save(actor: Actor, input: Input): CommandResult {
    const season = this.#season();
    if ('ok' in season) return season;
    const old = this.#old(input.rev);
    const r = readDayPlan(input.plan, season);
    // The same plan again, after a lost answer, is saved already.
    if (old) return r.ok && canonicalize(followSettings(r.plan, season)) === canonicalize(this.d.state().schedule.day?.plan ?? null) ? { ok: true, events: [] } : old;
    if (!r.ok) return refuse('The plan was not saved.', 422, r.problems);
    const plan = followSettings(r.plan, season);
    const before = planOf(this.e, season);
    if (before) {
      const problem = this.#lockProblem(before, plan, season);
      if (problem) return refuse(problem);
    }
    const byRole = byOf(actor, ['admin', 'desk']);
    const change = typeof input.change === 'string' ? input.change.trim().slice(0, 80) : '';
    return { ok: true, events: [this.#write('desk.day.saved', { rev: (this.d.state().schedule.day?.rev ?? 0) + 1, plan, change: change || 'Change', byRole }, byRole)] };
  }

  /** What may no longer change: the schedule's own numbers once it is published, selection once it runs, and what has begun. */
  #lockProblem(before: DayPlan, after: DayPlan, season: DaySeason): string | null {
    const same = (a: unknown, b: unknown): boolean => canonicalize(a) === canonicalize(b);
    if (this.#published()) {
      const fixed = (p: DayPlan) => [p.teams, p.cycleSec, p.restMin, p.mostEach, p.days.map((d) => [d.date, d.first]), p.selection?.day ?? null];
      if (!same(fixed(before), fixed(after))) return 'The schedule is published. Teams, days, first matches and times between matches stay.';
      const facts = this.#facts();
      const run = runDay(before, season, facts);
      if (!('problem' in run)) {
        const begun = new Set(run.blocks.filter((b) => b.start <= facts.live.now).map((b) => b.id));
        // The desk shows a lunch that left its match where it went, and sends it back like that.
        const shown = run.settled ?? before;
        for (const b of before.blocks) if (begun.has(b.id) && ![b, shown.blocks.find((x) => x.id === b.id)].some((x) => same(x, after.blocks.find((y) => y.id === b.id)))) return `${b.title} has started. It can no longer change.`;
        // The matches stay, so a lunch after one of another day would leave its own day without.
        for (const b of after.blocks) {
          if (b.kind !== 'lunch' || b.place.at !== 'match' || same(b.place, before.blocks.find((x) => x.id === b.id)?.place)) continue;
          const day = b.place.day ?? run.blocks.find((x) => x.id === b.id)?.day;
          if (day !== undefined && matchDay(before, season, facts, b.place.number) !== day) return `${b.title} stays on day ${day + 1}, and match ${b.place.number} is not on that day. Choose another match or a time.`;
        }
      }
    }
    const status = this.d.state().playoffs?.selection.status ?? 'none';
    if (status !== 'none' && !same([before.selection, before.playoffs?.formatId], [after.selection, after.playoffs?.formatId])) return 'Alliance selection has started. It can no longer change.';
    return null;
  }

  /**
   * A break of one press: START writes one into the plan from now on, MORE makes the one that is on longer, and END
   * ends it. A match that starts ends it too. No given time of a match moves with it. The clock of the screens follows the plan.
   */
  pressBreak(actor: Actor, input: Input): CommandResult {
    const season = this.#season();
    if ('ok' in season) return season;
    const saved = this.d.state().schedule.day;
    if (!saved || !this.#published()) return refuse('MAKE THE DAY PLAN AND PUBLISH THE SCHEDULE FIRST');
    const plan = followSettings(saved.plan, season);
    const facts = this.#facts();
    const run = runDay(plan, season, facts);
    if ('problem' in run) return refuse(run.problem);
    const { now } = facts.live;
    const on = screenBreak(run, now);
    const { action, min } = input;
    let blocks: DayPlan['blocks'];
    let change: string;
    if (action === 'start') {
      if (on) return refuse(`${on.title.toUpperCase()} IS ON ALREADY`);
      if (typeof min !== 'number' || !Number.isInteger(min) || min < 1 || min > 120) return refuse('A BREAK IS 1 TO 120 MINUTES', 400);
      if (Object.values(this.d.state().matches.byKey).some((r) => r.state === 'running')) return refuse('A MATCH IS RUNNING. START THE BREAK AFTER IT');
      const time = new Intl.DateTimeFormat('en-GB', { timeZone: season.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
      let n = 1;
      while (plan.blocks.some((b) => b.id === `break${n}`)) n += 1;
      blocks = [...plan.blocks, { id: `break${n}`, kind: 'break', title: 'Break', min, place: { at: 'time', day: run.today, time }, pressed: now }];
      change = 'Break started';
    } else if (action === 'more' || action === 'end') {
      if (!on) return refuse('NO BREAK IS ON');
      const block = run.blocks.find((b) => !b.inside && b.kind === on.kind && b.start === on.from);
      if (!block || !plan.blocks.some((b) => b.id === block.id)) return refuse('CHANGE A BREAK BETWEEN PLAYOFF MATCHES ON THE DAY PLAN PAGE');
      if (action === 'more' && min !== 2 && min !== 5) return refuse('CHOOSE +2 OR +5', 400);
      const length = action === 'more' ? Math.round((block.end - block.start) / 60_000) + (min as number) : Math.max(1, Math.floor((now - block.start) / 60_000));
      // The plan counts in whole minutes, so a break that ends in its first one goes.
      const gone = action === 'end' && block.kind === 'break' && now - block.start < 60_000;
      blocks = gone ? plan.blocks.filter((b) => b.id !== block.id) : plan.blocks.map((b) => (b.id === block.id ? { ...b, min: length } : b));
      change = action === 'more' ? `${on.title} ${min as number} minutes longer` : `${on.title} ended`;
    } else return refuse('Choose start, more, or end.', 400);
    const byRole = byOf(actor, ['admin', 'desk']);
    return { ok: true, events: [this.#write('desk.day.saved', { rev: saved.rev + 1, plan: { ...plan, blocks }, change, byRole }, byRole)] };
  }

  /** Called before settings are saved. The answer is called after, and gives the saved plan what changed: playoff breaks, matches for each team, rest, and dates. */
  watchSettings(): (actor: Actor) => void {
    const read = () => {
      const s = seasonOf(this.e);
      return { set: planSettings(s), zone: s?.timeZone, season: s };
    };
    const was = read();
    return (actor) => {
      const saved = this.d.state().schedule.day;
      if (!saved) return;
      const now = read();
      const open = !this.#published();
      const asked = open && (was.set.each !== now.set.each || was.set.rest !== now.set.rest);
      const taken = takeSettings(saved.plan, open ? was.set : { ...now.set, breaks: was.set.breaks }, now.set);
      const dated = now.season ? followSettings(saved.plan, now.season) : saved.plan;
      // A draft made for other dates or another clock is old.
      const moved = open && (dated.days !== saved.plan.days || (was.zone !== now.zone && saved.draftId !== undefined));
      if (taken === saved.plan && !moved) return;
      const plan: DayPlan = moved ? { ...taken, days: dated.days } : taken;
      const byRole = byOf(actor, ['admin', 'desk']);
      this.#write('desk.day.saved', { rev: saved.rev + 1, plan, change: asked || moved ? 'Event settings' : 'Playoff break', ...(saved.draftId && !asked && !moved ? { draftId: saved.draftId } : {}), byRole }, byRole);
    };
  }

  /** What of the plan goes another way than what the host set on the Event page. */
  #differs(plan: DayPlan, { each, days }: DayResult, season: DaySeason): string[] {
    const set = season.event;
    const most = plan.mostEach ?? MOST_MATCHES_PER_TEAM;
    return [
      // Fewer because the time ran out is no choice of anybody.
      ...(set?.matchesPerTeam != null && each !== set.matchesPerTeam && (each > set.matchesPerTeam || most < set.matchesPerTeam) ? [differsWords.matches(each, set.matchesPerTeam)] : []),
      ...(set?.restMin != null && plan.restMin !== set.restMin ? [differsWords.rest(plan.restMin, set.restMin)] : []),
      // A day without room for one is not in the draft at all. After selection there are none by design.
      ...plan.days.slice(0, qualDay(plan) + 1).flatMap((d, i) => (days[i]!.matches > 0 ? [] : [differsWords.empty(d.date)])),
    ];
  }

  /** Why a draft made from the plan is old: a setting or the plan moved its times since. Null when it is not, or was made another way. */
  async oldDraft(draftId: unknown): Promise<CommandResult<never> | null> {
    const { drafts, day: saved } = this.d.state().schedule;
    const draft = typeof draftId === 'string' ? drafts[draftId] : undefined;
    const season = this.#season();
    // A draft of an older version does not say it came from the plan, but the plan still names it.
    if (!draft || !saved || !(draft.dayPlan || saved.draftId === draftId) || this.#published() || 'ok' in season) return null;
    const { starts } = (await runInSlices(solveDaySteps(followSettings(saved.plan, season), season)))!;
    if (this.d.state().schedule.day !== saved || canonicalize(this.#season()) !== canonicalize(season)) return refuse('The plan or the event settings changed just now. Look at Day plan, then publish again.');
    const same = starts.length === draft.matches.length && draft.matches.every((m, i) => Date.parse(m.scheduledStart) === starts[i]);
    return same ? null : refuse('The day plan gives other match times now than when this schedule was made. Look at Day plan, then press "Make the schedule" again.');
  }

  async schedule(actor: Actor, gone: () => boolean): Promise<CommandResult> {
    const season = this.#season();
    if ('ok' in season) return season;
    const saved = this.d.state().schedule.day;
    if (!saved) return refuse('Make the day plan first.');
    if (this.#published()) return refuse('The schedule is already published.');
    const { rev } = saved;
    const asked = followSettings(saved.plan, season);
    const teams = this.d.state().teams.order.length;
    if (teams !== asked.teams) return refuse(`The plan is for ${asked.teams} teams and the team list has ${teams}. Set the plan to ${teams} teams first.`);
    const day = await runInSlices(solveDaySteps(asked, season), gone);
    if (!day) return refuse('The page closed before the schedule was made.');
    // The matches are made around the lunches where they stand now, so the plan keeps them there.
    const plan = day.settled ?? asked;
    if (day.each === 0) return refuse('Not one match each fits.', 422, day.problems.filter((p) => p.level === 'red').map((p) => p.says));
    const made = await this.e.fitSchedule(actor, { days: day.fitDays, fieldIds: season.fieldIds, cycleTimeSec: plan.cycleSec, turnaroundMin: plan.restMin, maxMatchesPerTeam: day.each }, gone, { differs: this.#differs(plan, day, season), ...(day.split ? { split: day.split } : {}) });
    if (!made.ok) return made;
    // Somebody may have changed the plan while the teams were dealt.
    if (this.d.state().schedule.day?.rev !== rev) return refuse('The plan changed while the schedule was made. Make it again.');
    const byRole = byOf(actor, ['admin']);
    const ev = this.#write('desk.day.saved', { rev, plan, change: saved.change, draftId: made.body!.draftId, byRole }, byRole);
    return { ok: true, events: [...made.events, ev], says: `The schedule is made: ${day.each} matches each.` };
  }

  async publish(actor: Actor, input: Input): Promise<CommandResult> {
    const saved = this.d.state().schedule.day;
    if (!saved) return refuse('Make the day plan first.');
    const old = this.#old(input.rev);
    if (old) return old;
    if (!saved.draftId) return refuse('The schedule is old. Make it again.');
    return (await this.oldDraft(saved.draftId)) ?? this.e.publishSchedule(actor, { draftId: saved.draftId, acceptFailedChecks: input.acceptFailedChecks });
  }

  /** Publishes the times of one way through a late day, or of the plan as it is now. */
  times(actor: Actor, input: Input): CommandResult {
    const season = this.#season();
    if ('ok' in season) return season;
    const saved = this.d.state().schedule.day;
    if (!saved || !this.#published()) return refuse('Publish the schedule first.');
    const old = this.#old(input.rev);
    if (old) return old;
    // Working out the ways takes up to a second, and Stop All must never wait for it.
    if (input.way !== 'plan' && Object.values(this.d.state().matches.byKey).some((r) => r.state === 'running')) return refuse('A match is running. Choose after it ends.');
    const facts = this.#facts();
    const plan = followSettings(saved.plan, season);
    const asNow = (r: ReturnType<typeof runDay>) => ('problem' in r ? r : stableRun(plan, season, facts, r));
    const way = input.way === 'plan' ? { plan, run: asNow(runDay(plan, season, facts)), title: '' } : lateWays(plan, season, facts).find((w) => w.id !== 'keep' && w.id === input.way);
    if (!way) return refuse('The day has changed. Look at the ways again.', 409);
    if ('problem' in way.run) return refuse(way.run.problem);
    const changes = newTimes(facts, way.run).map((c) => ({ matchKey: c.matchKey, scheduledStart: formatAt(new Date(c.start)) }));
    const byRole = byOf(actor, ['admin', 'desk']);
    const events: AnyEnvelope[] = [];
    // The number is printed on every sheet, so new times always get a new one.
    const rev = saved.rev + 1;
    if (input.way !== 'plan') {
      events.push(this.#write('desk.day.saved', { rev, plan: way.plan, change: way.title, byRole }, byRole));
    }
    if (changes.length > 0) events.push(this.#write('desk.day.times', { rev, changes }, byRole));
    if (events.length === 0) return refuse('No match gets a new time.');
    return { ok: true, events, says: changes.length > 0 ? `${changes.length} ${changes.length === 1 ? 'match has' : 'matches have'} new times.` : 'Saved. No match time changes.' };
  }
}
