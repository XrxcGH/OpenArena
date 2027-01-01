/**
 * Alliance selection step by step: skips, asking again, teams that are not here, a pick clock, and alliances of up
 * to four. Every press is one step in the log, and the screens are worked out from the steps. A selection started by
 * an earlier version has no `run` and keeps the rules of alliance-selection.ts.
 *
 * After each join or skip the skipped alliances are asked first, in the order they were skipped, and then the next
 * one gets its clock (FRC T605). An alliance that has a partner cannot be invited, neither its captain nor its partner.
 */

import type { SeasonPack } from '@openarena/schemas';
import type { OpenArenaState, PickClock, PlayoffsSlice, SelectionRun, SelectionSettings, SelectionStep } from '../state.js';
import { allianceCountChoices, defaultChoice, fewestPlayoffTeams, playoffTeamCount, selectionSeeds, selectionView, type AllianceCountChoice, type AllianceView, type SelectionView } from './alliance-selection.js';
import { officialAllianceCount, withByes } from './bracket-byes.js';
import { PLAYOFF_SAYS } from './playoff-says.js';

type Pack = Pick<SeasonPack, 'alliances' | 'playoffFormats'>;

// ------------------------------------------------------------------ settings

/** The season's own values. A season without selection rules (FTC) has no pick clock, and may invite a skipped captain. */
export function officialSelection(pack: Pack): SelectionSettings {
  const rules = pack.alliances?.selection;
  return {
    size: pack.alliances?.playing ?? pack.alliances?.size ?? 2,
    count: null,
    down: [true, false, true],
    skippedCaptains: rules?.skippedCaptains ?? true,
    clockOn: rules !== undefined,
    pickSec: rules?.pickSec ?? [45, 60, 60],
    breakBeforeSec: rules?.breakBeforeSec ?? 0,
    breakSec: rules?.breakSec ?? 0,
    warnSec: 5,
    sound: true,
    autoSec: null,
  };
}

/**
 * The values in use: the season's, with what this event changed on the Event page over them. The event settings are
 * the only place they are kept, so no page can show another one.
 */
export function selectionSettings(state: Pick<OpenArenaState, 'event'>, pack: Pack): SelectionSettings {
  const own = officialSelection(pack);
  const rules = state.event.rules ?? {};
  const num = (key: string, start: number): number => (typeof rules[`selection.${key}`] === 'number' ? (rules[`selection.${key}`] as number) : start);
  const yes = (key: string, start: boolean, on = 'on'): boolean => (rules[`selection.${key}`] === undefined ? start : rules[`selection.${key}`] === on);
  const auto = rules['selection.autoSec'];
  return {
    size: num('teamsPerAlliance', own.size),
    count: state.event.settings?.allianceCount ?? null,
    down: own.down.map((d, i) => yes(`order${i + 1}`, d, 'first')),
    skippedCaptains: yes('skippedCaptains', own.skippedCaptains),
    clockOn: yes('clock', own.clockOn),
    pickSec: own.pickSec.map((sec, i) => num(`pickSec${i + 1}`, sec)),
    breakBeforeSec: num('breakBeforeSec', own.breakBeforeSec),
    breakSec: num('breakSec', own.breakSec),
    warnSec: num('warnSec', own.warnSec),
    sound: yes('sound', own.sound),
    autoSec: typeof auto === 'number' ? auto : null,
  };
}

/** The same values as the list the event settings take (POST /api/event/rules). */
export function selectionChanges(set: Partial<SelectionSettings>): Array<{ key: string; value: number | string }> {
  const onOff = (v: boolean) => (v ? 'on' : 'off');
  const out: Record<string, number | string | undefined> = {
    teamsPerAlliance: set.size,
    allianceCount: set.count === null ? 'auto' : set.count,
    ...Object.fromEntries((set.down ?? []).map((d, i) => [`order${i + 1}`, d ? 'first' : 'last'])),
    skippedCaptains: set.skippedCaptains === undefined ? undefined : onOff(set.skippedCaptains),
    clock: set.clockOn === undefined ? undefined : onOff(set.clockOn),
    ...Object.fromEntries((set.pickSec ?? []).map((sec, i) => [`pickSec${i + 1}`, sec])),
    breakBeforeSec: set.breakBeforeSec,
    breakSec: set.breakSec,
    warnSec: set.warnSec,
    sound: set.sound === undefined ? undefined : onOff(set.sound),
    autoSec: set.autoSec === null ? 'hand' : set.autoSec,
  };
  return Object.entries(out).flatMap(([key, value]) => (value === undefined ? [] : [{ key: `selection.${key}`, value }]));
}

/** The ones of `set` that differ from `shown`, each with the value it had there. */
export function selectionChangesFrom(shown: SelectionSettings, set: Partial<SelectionSettings>): Array<{ key: string; value: number | string; from?: number | string }> {
  const was = new Map(selectionChanges(shown).map((c) => [c.key, c.value]));
  return selectionChanges(set).filter((c) => c.value !== was.get(c.key)).map((c) => ({ ...c, from: was.get(c.key) }));
}

/** G6: may an alliance invite a captain below it whose own time ran out? Not in FRC, unless this event says so. */
export function skippedCaptainsAllowed(state: Pick<OpenArenaState, 'event'>, pack: Pack): boolean {
  return selectionSettings(state, pack).skippedCaptains;
}

/** The pack with this event's alliance size, a bracket for every alliance count, and alliances that may play short. */
export function selectionPack<P extends Pack>(pack: P, settings: Pick<SelectionSettings, 'size'>): P {
  const full = withByes(pack);
  if (!full.alliances) return full;
  const bigger = settings.size > full.alliances.size;
  return { ...full, alliances: { ...full.alliances, size: settings.size, picksPerAlliance: settings.size - 1, incompleteAlliances: true, backups: full.alliances.backups && !bigger } };
}

// ------------------------------------------------------------------ the pick clock

/** What the clock shows at a moment: NEXT that starts by itself is running once its wait is over. */
export function clockNow(clock: PickClock, nowMs: number): { mode: PickClock['mode']; leftMs: number; ofMs: number; startsInMs: number | null } {
  const gone = Math.max(0, nowMs - Date.parse(clock.at));
  const auto = clock.mode === 'next' && clock.autoMs !== undefined ? clock.autoMs : null;
  if (auto !== null && gone < auto) return { mode: 'next', leftMs: clock.leftMs, ofMs: clock.ofMs, startsInMs: auto - gone };
  if (auto !== null) return { mode: 'run', leftMs: Math.max(0, clock.leftMs - (gone - auto)), ofMs: clock.ofMs, startsInMs: null };
  const moves = clock.mode === 'run' || clock.mode === 'break';
  return { mode: clock.mode, leftMs: moves ? Math.max(0, clock.leftMs - gone) : clock.leftMs, ofMs: clock.ofMs, startsInMs: null };
}

/** The clock as it stands at `at`, and no longer counting. */
export function clockStands(clock: PickClock, at: string): PickClock {
  const c = clockNow(clock, Date.parse(at));
  const mode = c.leftMs === 0 ? c.mode : c.mode === 'run' ? 'pause' : c.mode === 'break' ? 'hold' : c.mode;
  return { mode, leftMs: c.leftMs, ofMs: c.ofMs, at };
}

/** An emergency stops every selection clock once, at the time it was raised. Only a person starts one again. */
export function clocksStand(slice: PlayoffsSlice, at: string): PlayoffsSlice {
  const { rollCall, selection } = slice;
  const invite = selection.run?.invite;
  // The time at the invitation stays, for WRONG TAP. `at` says until when the invited team used it, for DOES NOT COUNT.
  const invited = invite?.clock.mode === 'run' ? { invite: { ...invite, clock: { ...invite.clock, mode: 'pause' as const, at } } } : {};
  return {
    ...slice,
    ...(rollCall?.clock ? { rollCall: { ...rollCall, clock: clockStands(rollCall.clock, at) } } : {}),
    ...(selection.run?.clock ? { selection: { ...selection, run: { ...selection.run, clock: clockStands(selection.run.clock, at), ...invited } } } : {}),
  };
}

const NO_CLOCK = (at: string): PickClock => ({ mode: 'off', leftMs: 0, ofMs: 0, at });
const pickMs = (s: SelectionSettings, round: number) => (s.pickSec[round - 1] ?? s.pickSec[s.pickSec.length - 1] ?? 45) * 1000;

/** The clock's start for the alliance that is next. */
export function nextClock(view: RunView, s: SelectionSettings, at: string, brk = view.brk): PickClock {
  if (view.done || view.none) return NO_CLOCK(at);
  if (brk && s.breakSec > 0) return { mode: 'break', leftMs: s.breakSec * 1000, ofMs: s.breakSec * 1000, at };
  if (!s.clockOn) return NO_CLOCK(at);
  if (view.asked) return { mode: 'ask', leftMs: 0, ofMs: 0, at };
  const ms = pickMs(s, view.round);
  return { mode: 'next', leftMs: ms, ofMs: ms, at, ...(s.autoSec !== null && !brk ? { autoMs: s.autoSec * 1000 } : {}) };
}

/** A full pick clock that runs, or no clock for an alliance that was asked again. */
export function runningClock(view: RunView, s: SelectionSettings, at: string): PickClock {
  if (!s.clockOn || view.asked) return NO_CLOCK(at);
  const ms = pickMs(s, view.round);
  return { mode: 'run', leftMs: ms, ofMs: ms, at };
}

// ------------------------------------------------------------------ the steps

export interface RunCaptain {
  alliance: number;
  team: string;
  rank: number;
  /** Why this captain cannot be invited: a partner, a no, a clock that ran out, or nobody left for the last place. Empty when it can. */
  st: '' | 'partner' | 'captain' | 'skipped' | 'nobody';
  /** Its own time ran out in this round. */
  was: boolean;
}

export interface RunTeam {
  team: string;
  rank: number;
  st: '' | 'gone' | 'no';
}

export interface RunView {
  size: number;
  count: number;
  down: boolean[];
  round: number;
  /** A round has just ended, so the break comes first. */
  brk: boolean;
  done: boolean;
  /** The alliance whose turn it is, 0 when all is picked. */
  now: number;
  /** It was skipped before and is asked again, with no clock. */
  asked: boolean;
  /** Every alliance left in this round was skipped. */
  everyone: boolean;
  /** The last pick of this round, and nobody waits. */
  lastOne: boolean;
  /** The alliance after this one, or 0 when a pick and NOT READY YET lead to different ones. */
  then: number;
  alliances: string[][];
  /** Skipped alliances, in the order they were skipped. */
  wait: number[];
  caps: RunCaptain[];
  /** Every team on no alliance, by rank. */
  list: RunTeam[];
  /** The teams that become captain next, when a captain below joins somebody. */
  heirs: string[];
  /** Teams the alliance may invite now. */
  left: number;
  /** An alliance is on the clock and nobody can be invited. */
  none: boolean;
  best: { team: string; rank: number } | null;
  /** The last step in words, as UNDO names it. */
  last: string;
  moved: Record<number, 'UP' | 'NEW'>;
  /** The alliances that NO TEAM LEFT closes, once pressed. */
  passed: number[];
  /** The captain whose turn it is can still be taken out: round 1 and no partner. */
  leave: boolean;
}

interface Seat {
  teams: string[];
}

/** Plays the steps from the seeds. An impossible step in a damaged log is left out, never a crash. */
class Machine {
  readonly #count: number;
  #absent: Set<string>;
  #declined = new Set<string>();
  #late = new Set<string>();
  #seats: Seat[];
  #round = 1;
  #todo: Seat[];
  #wait: Seat[] = [];
  /** Skipped alliances to ask before the next clock. */
  #pend: Seat[] = [];
  #passed: number[] = [];
  #brk = false;
  #last = '';
  #moved: Record<number, 'UP' | 'NEW'> = {};

  constructor(
    readonly seeds: readonly string[],
    readonly run: Pick<SelectionRun, 'size' | 'count' | 'down' | 'skippedCaptains' | 'absent'>,
  ) {
    this.#absent = new Set(run.absent);
    this.#seats = seeds.filter((t) => !this.#absent.has(t)).slice(0, run.count).map((t) => ({ teams: [t] }));
    this.#count = this.#seats.length;
    this.#todo = this.#order(1);
  }

  #order(round: number): Seat[] {
    return this.run.down[round - 1] === false ? [...this.#seats].reverse() : [...this.#seats];
  }
  get #actor(): Seat | undefined {
    return this.#pend[0] ?? this.#todo[0];
  }
  #num(s: Seat): number {
    return this.#seats.indexOf(s) + 1;
  }
  #rank(t: string): number {
    return this.seeds.indexOf(t) + 1;
  }
  #free(): string[] {
    const used = new Set(this.#seats.flatMap((s) => s.teams));
    return this.seeds.filter((t) => !used.has(t));
  }
  /** Who becomes captain next: the best free team here, also one that said no (FRC T606, FTC 13.7.1). A team that came late is last in line. */
  #heirs(): string[] {
    const f = this.#free().filter((t) => !this.#absent.has(t));
    return [...f.filter((t) => !this.#late.has(t)), ...f.filter((t) => this.#late.has(t))];
  }
  #caps(): RunCaptain[] {
    const me = this.#actor;
    if (!me || this.#round > 1) return [];
    const heirs = this.#heirs().length;
    return this.#seats
      .filter((x) => this.#num(x) > this.#num(me))
      .map((x) => {
        const was = this.#wait.includes(x);
        const team = x.teams[0]!;
        const st = x.teams.length > 1 ? 'partner' : this.#declined.has(team) ? 'captain' : was && !this.run.skippedCaptains && this.#wait.includes(me) ? 'skipped' : heirs ? '' : 'nobody';
        return { alliance: this.#num(x), team, rank: this.#rank(team), st, was };
      });
  }
  #open(): string[] {
    return this.#free().filter((t) => !this.#absent.has(t) && !this.#declined.has(t));
  }
  #left(): number {
    return this.#open().length + this.#caps().filter((c) => !c.st).length;
  }
  #turnOver(me: Seat): void {
    this.#todo = this.#todo.filter((x) => x !== me);
    this.#wait = this.#wait.filter((x) => x !== me);
    this.#pend = [...this.#wait];
    if (this.#todo.length || this.#wait.length || this.#round >= this.run.size - 1) return;
    this.#round += 1;
    this.#brk = true;
    this.#todo = this.#order(this.#round);
  }
  /** A captain leaves its place. The alliances below move up with their partners, and the next captain gets the last place and a turn. */
  #moveUp(cap: Seat): void {
    const at = this.#num(cap);
    const seat: Seat = { teams: [this.#heirs()[0]!] };
    const drop = (l: Seat[]) => l.filter((x) => x !== cap);
    this.#seats = [...drop(this.#seats), seat];
    this.#todo = this.run.down[0] === false ? [seat, ...drop(this.#todo)] : [...drop(this.#todo), seat];
    this.#wait = drop(this.#wait);
    this.#pend = drop(this.#pend);
    for (let i = at; i <= this.#count; i += 1) this.#moved[i] = i === this.#count ? 'NEW' : 'UP';
  }

  /** Why this team cannot be invited now, or null. */
  invite(team: string): string | null {
    const me = this.#actor;
    if (!me) return PLAYOFF_SAYS.complete;
    if (this.#absent.has(team)) return PLAYOFF_SAYS.outRefused(team);
    if (!this.seeds.includes(team)) return PLAYOFF_SAYS.notInRankings(team);
    const seat = this.#seats.find((x) => x.teams.includes(team));
    if (seat && (seat === me || seat.teams[0] !== team)) return PLAYOFF_SAYS.onAlliance(team, this.#num(seat));
    if (seat) {
      if (this.#round > 1) return PLAYOFF_SAYS.captainRound;
      if (this.#num(seat) < this.#num(me)) return PLAYOFF_SAYS.higherCaptain(team, this.#num(seat), this.#num(me));
      const st = this.#caps().find((c) => c.team === team)!.st;
      if (st === 'partner') return PLAYOFF_SAYS.hasPartner(team, this.#num(seat));
      if (st === 'skipped') return PLAYOFF_SAYS.skippedCaptain(team);
      if (st === 'nobody') return PLAYOFF_SAYS.noNextCaptain(team);
    }
    return this.#declined.has(team) ? PLAYOFF_SAYS.declinedBefore(team) : null;
  }

  problem(s: SelectionStep): string | null {
    const me = this.#actor;
    const team = s.team ?? '';
    if (s.kind === 'here') return this.#absent.has(team) ? null : PLAYOFF_SAYS.alreadyIn(team);
    if (!me) return PLAYOFF_SAYS.complete;
    switch (s.kind) {
      case 'join':
      case 'no': {
        if (s.alliance !== undefined && s.alliance !== this.#num(me)) return PLAYOFF_SAYS.notChoosing(s.alliance, this.#num(me));
        return this.invite(team);
      }
      case 'notHere': {
        if (!this.seeds.includes(team)) return PLAYOFF_SAYS.notInRankings(team);
        if (this.#absent.has(team)) return PLAYOFF_SAYS.alreadyOut(team);
        const seat = this.#seats.find((x) => x.teams.includes(team));
        if (!seat) return null;
        if (seat.teams[0] !== team) return PLAYOFF_SAYS.pickedAlready(team, this.#num(seat));
        if (seat.teams.length > 1 || this.#round > 1) return PLAYOFF_SAYS.captainChose(this.#num(seat));
        return this.#heirs().length > 0 ? null : PLAYOFF_SAYS.noLastCaptain;
      }
      case 'skip':
        if (this.#pend.length > 0) return PLAYOFF_SAYS.askedNotSkipped;
        return !this.#wait.length && this.#todo.length === 1 ? PLAYOFF_SAYS.lastNotSkipped : null;
      case 'notReady':
        return this.#pend.length > 0 && this.#todo.length > 0 ? null : PLAYOFF_SAYS.notReadyNow;
      case 'noTeam':
        return this.#left() > 0 ? PLAYOFF_SAYS.teamsLeft : null;
    }
  }

  apply(s: SelectionStep): void {
    if (this.problem(s)) return;
    const team = s.team ?? '';
    if (s.kind === 'here') {
      this.#absent.delete(team);
      this.#late.add(team);
      this.#last = `${team} IS HERE`;
      return;
    }
    const me = this.#actor!;
    const a = this.#num(me);
    const captain = this.#seats.find((x) => x.teams[0] === team);
    this.#brk = false;
    this.#moved = {};
    this.#passed = [];
    switch (s.kind) {
      case 'join':
        if (captain) this.#moveUp(captain);
        me.teams.push(team);
        this.#last = `${team} JOINS ${this.#num(me)}`;
        this.#turnOver(me);
        return;
      case 'no':
        this.#declined.add(team);
        this.#last = `${team} SAID NO`;
        return;
      case 'notHere':
        if (captain) this.#moveUp(captain);
        this.#absent.add(team);
        this.#last = `${team} NOT HERE`;
        return;
      case 'skip':
        this.#todo.shift();
        this.#pend = this.#todo.length ? [...this.#wait] : [...this.#wait, me];
        this.#wait.push(me);
        this.#last = `ALLIANCE ${a} SKIPPED`;
        return;
      case 'notReady':
        this.#pend.shift();
        this.#last = `ALLIANCE ${a} NOT READY`;
        return;
      case 'noTeam': {
        // One press for every alliance that has nobody to invite now, also in the next rounds.
        const passed = new Set<number>();
        while (this.#actor && !this.#left()) {
          passed.add(this.#num(this.#actor));
          this.#turnOver(this.#actor);
        }
        this.#passed = [...passed].sort((x, y) => x - y);
        this.#brk = false;
        this.#last = `NO TEAM FOR ${a}`;
      }
    }
  }

  view(): RunView {
    const me = this.#actor;
    const caps = this.#caps();
    const invitable = caps.filter((c) => !c.st);
    const list: RunTeam[] = this.#free().map((t) => ({ team: t, rank: this.#rank(t), st: this.#absent.has(t) ? 'gone' : this.#declined.has(t) ? 'no' : '' }));
    const left = this.#left();
    const next = this.#pend.length === 1 && this.#wait.length > 1 ? undefined : (this.#pend[1] ?? this.#todo[this.#pend.length ? 0 : 1]);
    const best = list.find((x) => !x.st) ?? invitable[0];
    return {
      size: this.run.size,
      count: this.#count,
      down: this.run.down.slice(0, this.run.size - 1),
      round: this.#round,
      brk: this.#brk && left > 0,
      done: !me,
      now: me ? this.#num(me) : 0,
      asked: this.#pend.length > 0,
      everyone: this.#pend.length > 0 && !this.#todo.length,
      lastOne: !this.#wait.length && this.#todo.length === 1,
      then: next ? this.#num(next) : 0,
      alliances: this.#seats.map((s) => [...s.teams]),
      wait: this.#wait.map((s) => this.#num(s)),
      caps,
      list,
      heirs: invitable.length > 0 ? this.#heirs().slice(0, 2) : [],
      left,
      none: Boolean(me) && left === 0,
      best: best ? { team: best.team, rank: best.rank } : null,
      last: this.#last,
      moved: { ...this.#moved },
      passed: this.#passed,
      leave: this.#round === 1 && me !== undefined && me.teams.length === 1,
    };
  }
}

function play(seeds: readonly string[], run: SelectionRun, more: readonly SelectionStep[] = []): Machine {
  const m = new Machine(seeds, run);
  for (const s of run.steps) m.apply(s);
  for (const s of more) m.apply(s);
  return m;
}

/** The selection after its steps, and after `more` for a look ahead. */
export const runView = (seeds: readonly string[], run: SelectionRun, more: readonly SelectionStep[] = []): RunView => play(seeds, run, more).view();
/** Why a step cannot be taken now, or null. */
export const stepProblem = (seeds: readonly string[], run: SelectionRun, step: SelectionStep): string | null => play(seeds, run).problem(step);
/** Why a team cannot be invited now, or null. */
export const inviteProblem = (seeds: readonly string[], run: SelectionRun, team: string): string | null => play(seeds, run).invite(team);

/** The press that always leads on: no team left, give the best one, not ready yet, or skip. Null when all is picked. */
export function forwardStep(v: RunView): SelectionStep | null {
  if (v.done) return null;
  if (v.none) return { kind: 'noTeam' };
  if (v.everyone || v.lastOne) return { kind: 'join', team: v.best!.team, given: true };
  return { kind: v.asked ? 'notReady' : 'skip' };
}

// ------------------------------------------------------------------ for the rest of the core

/** The teams of an alliance that play when nobody has set a lineup: the first ones to join. */
export const startingLineup = (members: readonly string[], playing: number): string[] => members.slice(0, playing);

/** The run as the older view that the bracket, the exports, and the screens read. */
export function runAsSelectionView(slice: PlayoffsSlice): SelectionView {
  const run = slice.selection.run!;
  const v = runView(slice.selection.seedOrder, run);
  const alliances: AllianceView[] = v.alliances.map((teams, i) => {
    const alliance = i + 1;
    const b = slice.backups.find((x) => x.alliance === alliance);
    const members = b ? [...teams, b.backup] : [...teams];
    const start = startingLineup(teams, run.playing);
    const lineup = slice.lineups?.[alliance] ?? (b ? start.map((t) => (t === b.replaced ? b.backup : t)) : start);
    return { alliance, captain: teams[0] ?? '', picks: teams.slice(1), backup: b?.backup ?? null, replaced: b?.replaced ?? null, lineup: [...lineup], members };
  });
  const used = new Set(slice.backups.map((b) => b.backup));
  const last = [...run.steps].reverse().find((s) => s.kind === 'join' || s.kind === 'no');
  return {
    alliances,
    available: v.list.filter((t) => t.st !== 'gone' && !used.has(t.team)).map((t) => t.team),
    declined: v.list.filter((t) => t.st === 'no').map((t) => t.team),
    out: v.list.filter((t) => t.st === 'gone').map((t) => t.team),
    onClock: v.done ? null : { alliance: v.now, round: v.round, pick: Math.min(v.count, v.alliances.filter((t) => t.length > v.round).length + 1), of: v.count },
    complete: v.done,
    stuck: v.none,
    last: last ? { eventId: last.eventId ?? '', alliance: last.alliance ?? 0, team: last.team ?? '', response: last.kind === 'join' ? 'accepted' : 'declined' } : null,
  };
}

/** Every team of an alliance, the ones that sit out too. They all carry its cards and its result. */
export const allianceMembers = (a: AllianceView): string[] => a.members ?? [a.captain, ...a.picks, ...(a.backup ? [a.backup] : [])].filter((t) => t !== '');

// ------------------------------------------------------------------ roll call

export interface RollCallView {
  teams: Array<{ team: string; rank: number; st: 'notAsked' | 'here' | 'left' }>;
  /** Teams still to answer. Selection starts when this is empty. */
  missing: string[];
  /** Missing teams the desk called to the field. */
  paged: string[];
}

/** Every ranked team, and who has not answered yet. Nobody starts as here. */
export function rollCallView(state: Pick<OpenArenaState, 'rankings' | 'schedule' | 'playoffs'>): RollCallView {
  const here = new Set(state.playoffs?.rollCall?.here ?? []);
  const left = new Set(state.playoffs?.notPlaying ?? []);
  const teams = selectionSeeds(state).map((team, i) => ({ team, rank: i + 1, st: left.has(team) ? ('left' as const) : here.has(team) ? ('here' as const) : ('notAsked' as const) }));
  const missing = teams.filter((t) => t.st === 'notAsked').map((t) => t.team);
  const paged = new Set(state.playoffs?.rollCall?.paged ?? []);
  return { teams, missing, paged: missing.filter((t) => paged.has(t)) };
}

/** A selection of this event's teams as it would start now, for the captains on the roll call screens. */
export function runBeforeStart(state: Pick<OpenArenaState, 'event' | 'matches' | 'scoring' | 'rankings' | 'schedule' | 'playoffs'>, pack: Pack, count: number): RunView {
  const s = selectionSettings(state, pack);
  const seeds = selectionSeeds(state);
  return new Machine(seeds, { size: s.size, count, down: s.down, skippedCaptains: s.skippedCaptains, absent: state.playoffs?.notPlaying ?? [] }).view();
}

export interface AllianceCountNow {
  /** The number of alliances that selection starts with. */
  count: number;
  /** The number the teams give while the event sets none. */
  auto: number;
  /** The event sets the number itself. Its alliances may then have fewer teams, and no other number starts. */
  set: boolean;
  formats: AllianceCountChoice['formats'];
  formatId: string | null;
  /** Why selection cannot start now, and what to do. */
  problem: [string, string] | null;
}

/** The one answer to how many alliances there will be: for the settings page, roll call, the audience screen, and the start. */
export function allianceCountNow(state: Pick<OpenArenaState, 'event' | 'matches' | 'scoring' | 'rankings' | 'schedule' | 'playoffs'>, season: Pack): AllianceCountNow {
  const { count: own, size } = selectionSettings(state, season);
  const pack = selectionPack(season, { size });
  const p = state.playoffs;
  const out = p?.selection.run ? selectionView(p)!.out : (p?.notPlaying ?? []);
  const played = playoffTeamCount(state);
  const present = Math.min(played, selectionSeeds(state).filter((t) => !out.includes(t)).length);
  const playoffFormat = state.event.settings?.playoffFormat ?? null;
  const auto = defaultChoice(pack, played, { allianceCount: null, playoffFormat }, present);
  const count = own ?? auto?.count ?? 2;
  const formats = own === null ? (allianceCountChoices(pack, played, present).find((c) => c.count === count)?.formats ?? []) : pack.playoffFormats.filter((f) => f.alliances === own).map((f) => ({ id: f.id, label: f.label }));
  let problem: AllianceCountNow['problem'] = null;
  if (own !== null && formats.length === 0) problem = [PLAYOFF_SAYS.noFormat(own), PLAYOFF_SAYS.changeCount];
  // Each alliance needs a captain. The rest is the desk's choice.
  else if (own !== null && present < own) problem = [PLAYOFF_SAYS.tooFew(present, own), PLAYOFF_SAYS.changeCount];
  else if (own === null && !auto) {
    const need = fewestPlayoffTeams(pack, played) ?? 0;
    problem = [PLAYOFF_SAYS.tooFewForAny(present, need), out.length > 0 && played >= need ? PLAYOFF_SAYS.tooFewMarkedTodo : PLAYOFF_SAYS.tooFewForAnyTodo];
  }
  return { count, auto: auto?.count ?? 2, set: own !== null, formats, formatId: (formats.find((f) => f.id === playoffFormat) ?? formats[0])?.id ?? null, problem };
}

/** The official number of alliances for the teams that played. */
export const officialCountNow = (state: Pick<OpenArenaState, 'matches' | 'rankings' | 'scoring'>, pack: Pack): number | null => officialAllianceCount(pack, playoffTeamCount(state));

// ------------------------------------------------------------------ what the desk and the audience screen draw

export interface SelectionScreen extends RunView {
  phase: 'rollCall' | 'pick' | 'final';
  clock: PickClock | null;
  invited: string | null;
  /** Seconds each pick has in this round. Null without a pick clock. */
  pickSec: number | null;
  warnSec: number;
  sound: boolean;
  backups: boolean;
  rollCall: RollCallView | null;
}

/** The selection screen's data, or null when the screens show something else. Team and alliance numbers only. */
export function selectionScreen(state: OpenArenaState, pack: Pack | null): SelectionScreen | null {
  const p = state.playoffs;
  if (!p || !pack?.alliances || p.bracket.published) return null;
  const s = selectionSettings(state, pack);
  const rest = { warnSec: s.warnSec, sound: s.sound, pickSec: null };
  if (p.selection.run) {
    const v = runView(p.selection.seedOrder, p.selection.run);
    return { ...v, ...rest, pickSec: s.clockOn ? (s.pickSec[v.round - 1] ?? null) : null, phase: p.selection.status === 'final' ? 'final' : 'pick', clock: p.selection.run.clock, invited: p.selection.run.invite?.team ?? null, backups: p.selection.backupsAllowed, rollCall: null };
  }
  if (p.selection.status !== 'none' || !p.rollCall || (!p.rollCall.clock && p.rollCall.paged.length === 0)) return null;
  const use = selectionPack(pack, s);
  return { ...runBeforeStart(state, pack, allianceCountNow(state, pack).count), ...rest, phase: 'rollCall', clock: p.rollCall.clock, invited: null, backups: use.alliances!.backups, rollCall: rollCallView(state) };
}
