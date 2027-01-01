/**
 * The desk's presses during roll call and alliance selection. Every press is checked here against the state in the
 * log, not only on the page, and carries the screen it was made on (`rev`), so two desks cannot answer twice.
 */

import type { AnyEnvelope } from '@openarena/event-log';
import {
  PLAYOFF_SAYS,
  allianceMembers,
  clockNow,
  clockStands,
  emptyPlayoffs,
  inviteProblem,
  nextClock,
  notSeededSays,
  rollCallView,
  runView,
  runningClock,
  selectionSeeds,
  selectionSettings,
  selectionView,
  stepProblem,
  type OpenArenaState,
  type PickClock,
  type PlayoffsSlice,
  type RunView,
  type SelectionRun,
  type SelectionSettings,
  type SelectionStep,
} from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';
import type { Actor, CommandResult } from './engine.js';

export interface SelectionDeskDeps {
  state: () => OpenArenaState;
  now: () => Date;
  pack: () => SeasonPack | null;
  gate: (actor: Actor) => CommandResult<never> | null;
  write: (actor: Actor, type: string, data: object) => AnyEnvelope;
  updated: (actor: Actor) => AnyEnvelope;
}

type Input = Record<string, unknown>;

const refuse = (text: string, status = 409): CommandResult<never> => ({ ok: false, status, says: text });
const teamOf = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
const MIN = 60_000;

export class SelectionDesk {
  constructor(private readonly d: SelectionDeskDeps) {}

  get #slice(): PlayoffsSlice {
    return this.d.state().playoffs ?? emptyPlayoffs();
  }
  #settings(): SelectionSettings {
    return selectionSettings(this.d.state(), this.d.pack()!);
  }

  // ---------------------------------------------------------------- roll call

  /** HERE, LEFT, or back to NOT ASKED for one team. LEFT needs its second press (`confirm`). */
  rollCall(actor: Actor, input: Input): CommandResult {
    const gate = this.d.gate(actor) ?? this.#beforeStart();
    if (gate) return gate;
    const team = teamOf(input.team);
    const st = input.state;
    if (!team || (st !== 'here' && st !== 'left' && st !== 'notAsked')) return refuse('Name a team, and HERE, LEFT, or NOT ASKED.', 422);
    if (!selectionSeeds(this.d.state()).includes(team)) return refuse(notSeededSays(this.d.state(), team));
    if (st === 'left') {
      if (input.confirm !== true) return refuse(PLAYOFF_SAYS.leftTwice(team));
      return { ok: true, events: [this.d.write(actor, 'alliances.rollCall', { notAsked: [team] }), this.d.write(actor, 'alliances.selection.takingPart', { team, takingPart: false })], says: PLAYOFF_SAYS.out(team) };
    }
    return { ok: true, events: [this.d.write(actor, 'alliances.rollCall', st === 'here' ? { here: [team] } : { notAsked: [team] })] };
  }

  /** Puts every team that has not answered on the screens, or takes them off again. */
  page(actor: Actor, input: Input): CommandResult {
    const gate = this.d.gate(actor) ?? this.#beforeStart();
    if (gate) return gate;
    const missing = input.on === false ? [] : rollCallView(this.d.state()).missing;
    if (input.on !== false && missing.length === 0) return refuse(PLAYOFF_SAYS.nobodyMissing);
    return { ok: true, events: [this.d.write(actor, 'alliances.rollCall', { paged: missing })], ...(missing.length > 0 ? { says: PLAYOFF_SAYS.paged(missing.length) } : {}) };
  }

  /** The break before selection: start, hold, go on, and more minutes. */
  breakBefore(actor: Actor, input: Input): CommandResult {
    const gate = this.d.gate(actor) ?? this.#beforeStart();
    if (gate) return gate;
    const was = this.#slice.rollCall?.clock ?? null;
    let clock: PickClock | null;
    if (input.action === 'start') {
      const ms = (this.#settings().breakBeforeSec || 480) * 1000;
      clock = was ? null : { mode: 'break', leftMs: ms, ofMs: ms, at: this.#at() };
    } else clock = was ? this.#breakPress(was, input) : null;
    if (!clock) return refuse(PLAYOFF_SAYS.noSuchClock);
    return { ok: true, events: [this.d.write(actor, 'alliances.rollCall', { clock })] };
  }

  #beforeStart(): CommandResult<never> | null {
    if (this.#slice.bracket.published) return refuse(PLAYOFF_SAYS.locked);
    return this.#slice.selection.status === 'none' ? null : refuse(PLAYOFF_SAYS.alreadyStarted);
  }

  // ---------------------------------------------------------------- selection

  #at(): string {
    return this.d.now().toISOString();
  }

  /** The running selection, or why this press does not count. */
  #open(actor: Actor, input: Input): { refused: CommandResult<never> } | { refused?: undefined; run: SelectionRun; seeds: string[]; view: RunView; s: SelectionSettings } {
    const gate = this.d.gate(actor);
    if (gate) return { refused: gate };
    const { selection, bracket } = this.#slice;
    if (bracket.published) return { refused: refuse(PLAYOFF_SAYS.locked) };
    if (selection.status === 'none') return { refused: refuse(PLAYOFF_SAYS.notStarted) };
    if (selection.status === 'final') return { refused: refuse(PLAYOFF_SAYS.reopenFirst) };
    if (!selection.run) return { refused: refuse(PLAYOFF_SAYS.stuckTodo) };
    if (input.rev !== undefined && input.rev !== selection.run.rev) return { refused: refuse(PLAYOFF_SAYS.oldPress) };
    return { run: selection.run, seeds: selection.seedOrder, view: runView(selection.seedOrder, selection.run), s: this.#settings() };
  }

  /** The clock as it stands now, written so it goes on from now. */
  #rebased(clock: PickClock): PickClock {
    const now = this.d.now().getTime();
    const c = clockNow(clock, now);
    if (c.mode === 'next' && c.startsInMs !== null) return clock;
    return { mode: c.mode, leftMs: c.leftMs, ofMs: c.ofMs, at: this.#at() };
  }

  /** What UNDO returns to: the same time, standing still. A clock at 0:00 stays TIME IS UP. */
  #standing(clock: PickClock): PickClock {
    const c = this.#rebased(clock);
    const { autoMs: _auto, ...still } = c;
    return still.mode === 'run' && still.leftMs > 0 ? { ...still, mode: 'pause' } : still;
  }

  /** A clock that would start by itself stands still while an emergency is up. A person starts it. */
  #calm(clock: PickClock): PickClock {
    return this.d.state().alerts.emergency ? clockStands(clock, this.#at()) : clock;
  }

  #breakPress(clock: PickClock, input: Input): PickClock | null {
    const c = this.#rebased(clock);
    if (c.mode !== 'break' && c.mode !== 'hold') return null;
    if (input.action === 'hold') return c.mode === 'break' && c.leftMs > 0 ? { ...c, mode: 'hold' } : null;
    if (input.action === 'go') return c.mode === 'hold' ? { ...c, mode: 'break' } : null;
    if (input.action === 'more' && (input.minutes === 2 || input.minutes === 5)) {
      const leftMs = c.leftMs + input.minutes * MIN;
      return { ...c, leftMs, ofMs: Math.max(c.ofMs, leftMs) };
    }
    return null;
  }

  clock(actor: Actor, input: Input): CommandResult {
    const o = this.#open(actor, input);
    if (o.refused) return o.refused;
    if (o.run.invite) return refuse(PLAYOFF_SAYS.answerFirst);
    const c = this.#rebased(o.run.clock);
    const at = this.#at();
    const pick = c.mode === 'run' || c.mode === 'pause';
    let next: PickClock | null = null;
    switch (input.action) {
      case 'start':
        if (c.mode === 'next') next = { mode: 'run', leftMs: c.leftMs, ofMs: c.ofMs, at };
        else if (c.mode === 'ask') next = { mode: 'off', leftMs: 0, ofMs: 0, at };
        break;
      case 'pause':
        if (c.mode === 'run' && c.leftMs > 0) next = { ...c, mode: 'pause' };
        break;
      case 'go':
        next = c.mode === 'pause' ? { ...c, mode: 'run' } : this.#breakPress(o.run.clock, input);
        break;
      case 'more15':
        if (pick) next = { ...c, leftMs: c.leftMs + 15_000, ofMs: Math.max(c.ofMs, c.leftMs + 15_000) };
        break;
      case 'full': {
        const full = runningClock(o.view, o.s, at);
        if (pick && full.mode === 'run') next = { ...full, mode: c.mode };
        break;
      }
      case 'endBreak':
        // Once the break is over the next alliance is asked and its clock starts at once.
        if (c.mode === 'hold' || c.mode === 'break') next = this.#calm(c.leftMs > 0 ? nextClock(o.view, o.s, at, false) : runningClock(o.view, o.s, at));
        break;
      default:
        next = this.#breakPress(o.run.clock, input);
    }
    if (!next) return refuse(PLAYOFF_SAYS.noSuchClock);
    return { ok: true, events: [this.d.write(actor, 'alliances.selection.clock', { clock: next })] };
  }

  /** A team is invited: the clock stops until it answers. */
  invite(actor: Actor, input: Input): CommandResult {
    const o = this.#open(actor, input);
    if (o.refused) return o.refused;
    if (o.run.invite) return refuse(PLAYOFF_SAYS.answerFirst);
    const c = this.#rebased(o.run.clock);
    if (c.mode !== 'run' && c.mode !== 'pause' && c.mode !== 'off') return refuse(PLAYOFF_SAYS.startClockFirst);
    const team = teamOf(input.team);
    const problem = inviteProblem(o.seeds, o.run, team);
    if (problem) return refuse(problem === PLAYOFF_SAYS.notInRankings(team) ? notSeededSays(this.d.state(), team) : problem);
    const at = this.#at();
    const invite = { team, alliance: o.view.now, at, clock: { ...c, at } };
    return { ok: true, events: [this.d.write(actor, 'alliances.selection.clock', { clock: { ...c, mode: c.mode === 'off' ? 'off' : 'stop', at }, invite })] };
  }

  /** The invited team's answer, or another way on for the alliance whose turn it is. */
  step(actor: Actor, input: Input): CommandResult {
    const o = this.#open(actor, input);
    if (o.refused) return o.refused;
    const { run, view } = o;
    const inv = run.invite;
    const at = this.#at();
    const action = input.action;
    if (action === 'wrongTap' || action === 'doesNotCount') {
      if (!inv) return refuse(PLAYOFF_SAYS.noInvite);
      return { ok: true, events: [this.d.write(actor, 'alliances.selection.clock', { clock: this.#timeBack(inv, action === 'doesNotCount') })] };
    }
    if (action === 'joins' || action === 'saysNo') {
      if (!inv) return refuse(PLAYOFF_SAYS.noInvite);
      return this.#take(actor, o, { kind: action === 'joins' ? 'join' : 'no', team: inv.team, alliance: view.now });
    }
    if (action === 'notHere') return inv ? this.#take(actor, o, { kind: 'notHere', team: inv.team }) : refuse(PLAYOFF_SAYS.noInvite);
    if (inv) return refuse(PLAYOFF_SAYS.answerFirst);
    if (action === 'isHere') return this.#take(actor, o, { kind: 'here', team: teamOf(input.team) });
    if (action === 'captainGone') return view.leave ? this.#take(actor, o, { kind: 'notHere', team: view.alliances[view.now - 1]![0]! }) : refuse(PLAYOFF_SAYS.captainChose(view.now));
    if (action === 'notReady') return this.#take(actor, o, { kind: 'notReady', alliance: view.now });
    if (action === 'noTeam') return this.#take(actor, o, { kind: 'noTeam', alliance: view.now });
    if (action === 'skip' || action === 'give') {
      const c = clockNow(run.clock, this.d.now().getTime());
      // With a clock, an alliance keeps its turn until its time is up.
      if (c.mode !== 'off' && !(c.mode === 'run' && c.leftMs === 0)) return refuse(c.mode === 'run' || c.mode === 'pause' ? PLAYOFF_SAYS.clockRuns : PLAYOFF_SAYS.startClockFirst);
      if (action === 'skip') return this.#take(actor, o, { kind: 'skip', alliance: view.now });
      if (view.none || !view.best || !(view.everyone || view.lastOne)) return refuse(PLAYOFF_SAYS.askedNotSkipped);
      return this.#take(actor, o, { kind: 'join', team: view.best.team, alliance: view.now, given: true });
    }
    return refuse('That press is not known.', 422);
  }

  #timeBack(inv: NonNullable<SelectionRun['invite']>, spent = false): PickClock {
    const until = inv.clock.mode === 'run' ? this.d.now().getTime() : Date.parse(inv.clock.at);
    const gone = spent ? until - Date.parse(inv.at) : 0;
    return { ...inv.clock, leftMs: Math.max(0, inv.clock.leftMs - gone), at: this.#at() };
  }

  /** Writes one step and the clock that follows it. */
  #take(actor: Actor, o: { run: SelectionRun; seeds: string[]; view: RunView; s: SelectionSettings }, step: SelectionStep): CommandResult {
    const { run, seeds, s } = o;
    const team = step.team ?? '';
    const problem = stepProblem(seeds, run, step);
    if (problem) return refuse(problem === PLAYOFF_SAYS.notInRankings(team) ? notSeededSays(this.d.state(), team) : problem);
    const after = runView(seeds, run, [step]);
    const at = this.#at();
    let clock: PickClock;
    if (step.kind === 'no' && !after.none) clock = runningClock(after, s, at);
    else if (step.kind === 'here' || (step.kind === 'notHere' && team !== o.view.alliances[o.view.now - 1]?.[0])) {
      // The turn stays where it is, so the clock does too.
      if (after.none || o.view.none) clock = nextClock(after, s, at, false);
      else clock = run.invite ? this.#timeBack(run.invite) : run.clock;
    } else clock = nextClock(after, s, at);
    clock = this.#calm(clock);
    const back = run.invite ? this.#standing({ ...run.invite.clock, at }) : this.#standing(run.clock);
    const events = [this.d.write(actor, 'alliances.selection.step', { ...step, back, clock }), this.d.updated(actor)];
    const text = step.kind === 'join' ? PLAYOFF_SAYS.accepted(team, runView(seeds, run).now) : step.kind === 'no' ? [PLAYOFF_SAYS.declined(team, o.view.now), PLAYOFF_SAYS.declinedNote(team)].join(' ') : step.kind === 'notHere' ? PLAYOFF_SAYS.out(team) : step.kind === 'here' ? PLAYOFF_SAYS.back(team) : '';
    // The page keeps which steps are its own, for its UNDO.
    return { ok: true, events, body: { stepId: events[0]!.id }, ...(text ? { says: text } : {}) };
  }

  /** An answer in one press, without the invitation before it. */
  answer(actor: Actor, a: { alliance: number; team: string; response: 'accepted' | 'declined' }): CommandResult {
    const o = this.#open(actor, {});
    if (o.refused) return o.refused;
    return this.#take(actor, o, { kind: a.response === 'accepted' ? 'join' : 'no', team: a.team, alliance: a.alliance });
  }

  takingPart(actor: Actor, team: string, takingPart: boolean): CommandResult {
    const o = this.#open(actor, {});
    if (o.refused) return o.refused;
    return this.#take(actor, o, { kind: takingPart ? 'here' : 'notHere', team });
  }

  undo(actor: Actor, input: Input): CommandResult {
    const o = this.#open(actor, input);
    if (o.refused) return o.refused;
    if (o.run.invite) return refuse(PLAYOFF_SAYS.answerFirst);
    const last = o.run.steps.at(-1);
    if (!last?.eventId) return refuse(PLAYOFF_SAYS.nothingToUndo);
    if (input.supersedes !== undefined && input.supersedes !== last.eventId) return refuse(PLAYOFF_SAYS.oldPress);
    const clock = this.#calm({ ...(last.back ?? { mode: 'off' as const, leftMs: 0, ofMs: 0 }), at: this.#at() });
    const events = [this.d.write(actor, 'alliances.selection.undone', { supersedes: last.eventId, clock }), this.d.updated(actor)];
    const says = last.kind === 'join' || last.kind === 'no' ? PLAYOFF_SAYS.undone({ team: last.team ?? '', alliance: last.alliance ?? 0, response: last.kind === 'join' ? 'accepted' : 'declined' }) : undefined;
    return { ok: true, events, ...(says ? { says } : {}) };
  }

  /** RESTART SELECTION: every pick is taken back, and roll call and settings are open again. */
  takeBack(actor: Actor, input: Input): CommandResult {
    const gate = this.d.gate(actor);
    if (gate) return gate;
    const { selection, bracket } = this.#slice;
    if (bracket.published) return refuse(PLAYOFF_SAYS.locked);
    if (!selection.run || !selection.startedEventId) return refuse(PLAYOFF_SAYS.notStarted);
    if (input.rev !== undefined && input.rev !== selection.run.rev) return refuse(PLAYOFF_SAYS.oldPress);
    const events: AnyEnvelope[] = [];
    if (selection.finalEventId) events.push(this.d.write(actor, 'alliances.selection.undone', { supersedes: selection.finalEventId }));
    events.push(this.d.write(actor, 'alliances.selection.undone', { supersedes: selection.startedEventId }));
    return { ok: true, events, says: PLAYOFF_SAYS.taken };
  }

  /** Why these teams cannot play the alliance's next match, or null. */
  lineupProblem(alliance: number, teams: readonly string[]): string | null {
    const { run } = this.#slice.selection;
    const a = selectionView(this.#slice)?.alliances.find((x) => x.alliance === alliance);
    if (!a || !run) return PLAYOFF_SAYS.notStarted;
    const members = allianceMembers(a);
    const need = Math.min(run.playing, members.length);
    if (teams.length !== need || new Set(teams).size !== need || teams.some((t) => !members.includes(t))) return PLAYOFF_SAYS.lineupTeams(alliance, need);
    // A backup plays the first match after it came in (FRC T609).
    if (a.backup && !teams.includes(a.backup)) {
      const matches = Object.values(this.d.state().matches.byKey).filter((r) => r.startedAt !== null && r.match.sides.some((s) => s.teams.includes(a.backup!)));
      if (!matches.some((r) => r.match.matchKey in this.#slice.bracket.matchSeries)) return PLAYOFF_SAYS.lineupBackup(a.backup);
    }
    return null;
  }
}
