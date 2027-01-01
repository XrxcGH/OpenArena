/**
 * The all-in-one engine: every command that changes the event goes through
 * here, is checked against the match state machine and the event's settings,
 * and is written to the event log. State is only ever what the log says.
 *
 * Each command returns the events it wrote, or a plain sentence saying why it
 * was refused. Nothing here touches a surface or the network.
 */

import { canonicalize, formatAt, formatMatchKey, type AnyEnvelope, type EventType, type StoppedBy, type StopVia, type Confidence, type EnvelopeInput, type MatchOutcome, type Visibility } from '@openarena/event-log';
import {
  Clock,
  clockWords,
  matchDates,
  STATE_WORDS,
  buildCommit,
  checkScheduleQuality,
  commitBlockers,
  crewLimits,
  crewRefusal,
  computeStandings,
  draftDiffers,
  emptyDays,
  qualificationStandings,
  defaultStations,
  droppedUnseen,
  emptyBreakdown,
  emptyPits,
  entryProblems,
  flattenBreakdown,
  freePitOf,
  givePitBack,
  breakdownFromFlat,
  isInProgress,
  isPracticeMatch,
  lostPartWords,
  RESULT_SEC,
  driversMissing,
  funDone,
  funEndsAt,
  funLatest,
  funFormat,
  funLabel,
  funTeamProblems,
  FUN_SETUP_MS,
  isFunMatch,
  readCrowd,
  type FixedThing,
  type FunLabel,
  matchName,
  matchShort,
  mergeEntries,
  newerThanSeen,
  nextMatchState,
  noShowCommit,
  sidesPlayed,
  outcomeWords,
  overLimit,
  packWithRules,
  planScheduleEdit,
  offeredCycleSec,
  planScheduleFit,
  playoffOutcome,
  playoffWrites,
  waitsForEarlier,
  PLAYOFF_SAYS,
  says,
  scheduleFitSteps,
  scheduleRequestProblems,
  scheduleSteps,
  shapeFromProfile,
  SCHEDULE_EDIT_KINDS,
  teamNumberProblem,
  unpostedMatches,
  unpostedPlayoffMatches,
  wasStarted,
  withdrawnTeams,
  HEAD_REFEREE_STATION,
  HOLD_SAYS,
  allPaths,
  zeroedSides,
  FIELD_STATION_SIDE,
  type CrewRefusalCode,
  type EventSettings,
  type FitSplit,
  type OpenArenaState,
  type MatchAction,
  type MatchBreakdown,
  type MatchRecord,
  type MatchResult,
  type NoShowCount,
  type Role,
  type QualityCheck,
  type ScheduleDraft,
  type ScheduleEditKind,
  type ScheduleFitFacts,
  type ScheduleFitUsed,
  type ScheduleFitInput,
  type ScheduleRequest,
  type ScheduleSettings,
  type ScorerStationDefinition,
  type Side,
  type Standings,
  type MergedEntries,
} from '@openarena/domain';
import type { MatchLevel, ProgramProfile, SeasonPack } from '@openarena/schemas';
import { matchLengthSec, robotPhaseTimes } from '@openarena/schemas';
import { pieceCounter, piecesOf } from '../score-cards.js';
import type { LiveSides } from './live-score.js';
import type { StationPack } from '../state/slices/scoring.js';
import { seqKey } from '../state/slices/scoring.js';
import { runInSlices } from './slices.js';
import type { PackRegistry } from './packs.js';
import { stoppedHere } from '../robot.js';
import type { Crew } from './crew.js';

/** Why a scorer entry or heartbeat was refused, so the tablet knows to wait, hold, or sign in. `confirm`: a correction or a desk commit that may be sent again to confirm it. */
export type RefusalCode = 'stationTaken' | 'staleEntry' | 'notScoring' | 'entriesClosed' | 'earlierRun' | 'unknownStation' | 'unknownMatch' | 'badEntry' | 'confirm' | 'newerValue' | 'headSetIt' | 'pitsChanged' | CrewRefusalCode;

export type CommandResult<T = unknown> =
  | { ok: true; events: AnyEnvelope[]; body?: T; says?: string }
  | { ok: false; status: number; says: string; problems?: string[]; signIn?: Role; code?: RefusalCode; body?: unknown };

export interface EngineDeps {
  append: (input: EnvelopeInput) => AnyEnvelope;
  /** For the aborts of Stop All: in force before the log has them (core.ts). Absent (engine tests): `append`. */
  appendSafety?: (input: EnvelopeInput) => AnyEnvelope;
  state: () => OpenArenaState;
  /** Resolves once all that is logged is on the disk; rejects when the disk refused it (core.ts). Absent (engine tests): each append is. */
  saved?: () => Promise<void>;
  now: () => Date;
  /** When a match started by the clock as it is now, in ms (clock-set.ts). Absent: as its start was written. */
  startMs?: (startedAt: string) => number;
  packs: PackRegistry;
  /** Program and event key from the core's config, used until the event is saved. */
  program: string;
  eventKey: string;
  /** A made-up event of the simulator (simulation.ts). */
  simulation?: boolean;
  /** What to say to a correction to this match that changes who won a playoff match: a refusal, or a question to confirm. Null for any other. */
  resultGuard?: (matchKey: string, next: { result?: { winner: string | null; tie: boolean }; outcome?: MatchOutcome; dq: Record<string, string[]> }) => { refuse: string } | { confirm: string } | null;
  /** True once this event is closing for another one: nothing new may go on a field. */
  closing?: () => boolean;
  /** True while anything here can still move a robot, also one that waits for its STOP. */
  robotsActive?: () => boolean;
  /** STOP for a robot OpenArena drives, when a person or an emergency ends this match, or every match (null). Called before anything is logged. Never throws. */
  stopRobot?: (matchKey: string | null, byRole: string) => void;
  /** The matches still to play with their expected starts, as the screens show them. Null: nobody knows. */
  comingStarts?: () => ReadonlyArray<{ record: MatchRecord; atMs: number | null }>;
  /** When the day plan expects the alliance selection, or null. */
  selectionAt?: () => number | null;
  /** Why a start with this value came after a stop, or null (stop-count.ts). */
  late?: (value: unknown, matchKey: string) => string | null;
  /** Every running match was stopped, and there was none: a start on its way is still from before the stop. */
  stoppedNone?: () => void;
  /** Called once a commit is certain, before its first write: the live score catches up with the last entry. */
  beforeCommit?: (matchKey: string) => void;
  /** Remembers which device holds each scorer station across a restart. Absent: in memory only. */
  holders?: { load: () => Record<string, unknown>; save: (stations: Record<string, string>) => void };
}

/** Who is asking: the roles this session holds. */
export interface Actor {
  roles: readonly Role[];
  /** The device this session signed in on; claims bind to it. Absent: not bound (engine tests, desk loopback). */
  device?: string;
  /** The device's own cookie, also without a session: the desk's window can hold the head referee job too. */
  cookie?: string;
  /** The tablet of the crew this session is, at one event. */
  seat?: { event: string; seatId: string };
  /** This sign-in is from a join link, so nobody typed the admin code on it. */
  joined?: boolean;
  /** The fields whose head referee PIN was typed in this sign-in. */
  head?: { event: string; fieldIds: string[] };
  /** True on the OpenArena computer. */
  here?: boolean;
  /** True on the desk of a second computer. */
  second?: boolean;
}

const refuse = (says: string, status = 409, problems?: string[], code?: RefusalCode): CommandResult<never> => ({ ok: false, status, says, ...(problems ? { problems } : {}), ...(code ? { code } : {}) });

/** The same refusal, tagged with a code for the scorer tablet. */
const withCode = (r: CommandResult<never>, code: RefusalCode): CommandResult<never> => (r.ok ? r : { ...r, code });

/** A refusal of the crew (crew-says.ts). */
const crewNo = (code: CrewRefusalCode, fill: Record<string, string | number> = {}): CommandResult<never> => ({ ok: false, ...crewRefusal(code, fill) });

const NO_FUN_PENALTY = 'A fun match has no cards. Stop the match and talk to the team.';

/** A refusal only the Official may lift: the console offers the Official sign-in beside the sentence. */
const noDriver = (teams: string[]): string => `Every robot needs its own trained driver within reach of its stop. Not ticked yet: ${teams.join(', ')}.`;

const needOfficial = (says: string): CommandResult<never> => ({ ok: false, status: 403, says, signIn: 'official' });

/** Seconds a scorer station counts as signed in after its last heartbeat. */
export const PRESENCE_WINDOW_MS = 20_000;

/** A tablet that stays quiet this long loses its station, so a dead tablet frees it on its own. */
export const CLAIM_LIVE_MS = 30_000;

/** Kill switch for station claims: false lets any scorer tablet send for any station, as before. */
export const STATION_CLAIMS = true;

/** How many foul taps a match remembers, so one sent again because its answer was lost counts once. */
const TAPS_KEPT = 20;

function has(actor: Actor, ...roles: Role[]): boolean {
  return roles.some((r) => actor.roles.includes(r));
}

/** The opaque role reference written in `by`. */
export function byOf(actor: Actor, prefer: Role[]): string {
  return prefer.find((r) => actor.roles.includes(r)) ?? actor.roles[0] ?? 'unknown';
}

/** What the day plan says beside the request: how the matches go over the days, and where it leaves the event's settings. */
export interface DayAsk {
  split?: FitSplit;
  differs: string[];
}

export class Engine {
  /** The referee crew (core.ts sets it). An event that saved none works without it. */
  crew: Crew | null = null;
  /** Last heartbeat per scorer station, in ms. Presence is not logged. */
  readonly presence = new Map<string, number>();
  /** The device that holds each scorer station, and when it last sent. After a restart each holder has the usual 30 s to come back. */
  readonly claims = new Map<string, { device: string; seenAt: number }>();
  /** Stations that changed hands with an entry the disk does not have yet, oldest first, and who held each before. */
  #moved: Array<{ stationId: string; before: { device: string; seenAt: number } | undefined }> = [];
  /** The highest entry number each tablet was refused because another held the station. It never lands on its own later; Send again gives a new number. */
  readonly #refused = new Map<string, number>();
  /** The last time another device was refused a station, in ms. */
  readonly contested = new Map<string, number>();
  /** What each station's tablet last said it holds: entries waiting to send, and entries the desk refused. */
  readonly reports = new Map<string, { queued: number; held: number; at: number }>();

  /** The schedule being worked out now, or null. One at a time, so a second one does not slow the event down. */
  #making: { stopped: boolean } | null = null;

  /** The last pack made from the event's own values, so each is made once. */
  #made: { base: SeasonPack; rules: object; tier: string | undefined; pack: SeasonPack } | null = null;

  constructor(private readonly d: EngineDeps) {
    for (const [stationId, device] of Object.entries(d.holders?.load() ?? {})) if (typeof device === 'string') this.claims.set(stationId, { device, seenAt: this.d.now().getTime() });
  }

  // -------------------------------------------------------------------------
  // Context
  // -------------------------------------------------------------------------

  /** True for a made-up event of the simulator: every export but the team list says so. */
  get simulation(): boolean {
    return this.d.simulation === true;
  }

  get state(): OpenArenaState {
    return this.d.state();
  }

  settings(): EventSettings | null {
    return this.state.event.settings;
  }

  /** The season as this event plays it: the pack with the event's own values in it. */
  pack(): SeasonPack | null {
    const base = this.seasonPack();
    const { rules } = this.state.event;
    if (!base || !rules) return base;
    const tier = this.settings()?.eventTier;
    if (this.#made?.base !== base || this.#made.rules !== rules || this.#made.tier !== tier) this.#made = { base, rules, tier, pack: packWithRules(base, rules, tier) };
    return this.#made.pack;
  }

  /** The season pack as it was published. */
  seasonPack(): SeasonPack | null {
    return this.d.packs.pack(this.settings()?.seasonPackId);
  }

  profile(): ProgramProfile | null {
    return this.d.packs.profile(this.settings()?.programId ?? this.d.program);
  }

  eventKey(): string {
    return this.settings()?.eventKey ?? this.d.eventKey;
  }

  program(): string {
    return this.settings()?.programId ?? this.d.program;
  }

  /** Side ids for the event's play shape. */
  sideIds(): string[] {
    const profile = this.profile();
    if (!profile) return [];
    return shapeFromProfile(profile, (this.settings()?.tables ?? []).map((t) => t.tableId)).sideIds;
  }

  headToHead(): boolean {
    return this.profile()?.shape.kind === 'alliance';
  }

  /** The scorer stations, or with a match key the ones that score that match: at an event with a crew each field has its own. */
  stations(matchKey?: string): ScorerStationDefinition[] {
    const s = this.settings();
    const pack = this.pack();
    if (!s || !pack) return [];
    if (this.crew?.setup) {
      const record = matchKey === undefined ? null : this.#match(matchKey);
      if (!record) return this.crew.stations();
      if (this.crew.fieldOf(record)) return this.crew.stations(record.match.fieldId);
    }
    return s.scorerStations.length > 0 ? s.scorerStations : defaultStations(pack, this.sideIds());
  }

  #write(type: string, data: object, opts: { visibility: Visibility; by?: string; matchKey?: string | null; matchClock?: number | null; confidence?: Confidence; source?: string; at?: string; safety?: boolean }): AnyEnvelope {
    return (opts.safety ? (this.d.appendSafety ?? this.d.append) : this.d.append)({
      program: this.program(),
      eventKey: this.eventKey(),
      source: opts.source ?? 'openarena',
      confidence: opts.confidence ?? 'authoritative',
      visibility: opts.visibility,
      type,
      data: data as Record<string, unknown>,
      ...(opts.by ? { by: opts.by } : {}),
      ...(opts.matchKey !== undefined ? { matchKey: opts.matchKey } : {}),
      ...(opts.matchClock !== undefined ? { matchClock: opts.matchClock } : {}),
      ...(opts.at ? { at: opts.at } : {}),
    });
  }

  /** Writes a private desk record (backups, settings changes) with the event's program and key. */
  writeDesk(type: 'desk.backup.written' | 'desk.config.changed' | 'desk.backup.restored' | 'desk.event.opened' | 'desk.event.closed' | 'desk.event.deleted' | 'desk.practice.opened' | 'desk.hold.set' | 'desk.hold.ended', data: object, by?: string): AnyEnvelope {
    return this.#write(type, data, { visibility: 'private', ...(by ? { by } : {}) });
  }

  /** An emergency call from a tablet, or its answer. It acts before the log has it. */
  writeCall(type: 'desk.emergency.called' | 'desk.emergency.answered', data: object, by: string): AnyEnvelope {
    return this.#write(type, data, { visibility: 'private', by, safety: true });
  }

  /** Who a tablet is, for a call to the desk: the place in the crew, else the scorer station it says it is. */
  callerOf(actor: Actor, stationId: unknown): { id: string | null; label: string; fieldId: string | null } {
    const seat = this.crew?.placeOf(actor);
    if (seat) return seat;
    const station = this.stations().find((s) => s.stationId === stationId);
    const fields = this.settings()?.fields ?? [];
    const fieldId = fields.length === 1 ? fields[0]!.fieldId : null;
    return station ? { id: station.stationId, label: station.label.toUpperCase(), fieldId } : { id: null, label: 'A TABLET WITH NO PLACE', fieldId };
  }

  /** Writes one of the crew's events (crew.ts), private unless it is public by nature. */
  writeCrew(type: EventType, data: object, by: string, matchKey?: string, visibility: Visibility = 'private'): AnyEnvelope {
    return this.#write(type, data, { visibility, by, ...(matchKey !== undefined ? { matchKey } : {}) });
  }

  /** Refusal when the engine may not score: no event, no pack, or not all-in-one. */
  #scoringGate(): CommandResult<never> | null {
    if (!this.settings()) return refuse(says('aio.eventNotSetUp'));
    if (!this.pack()) return refuse(says('aio.packMissing'));
    if (this.state.mode.fieldMode !== 'allInOne') {
      return refuse(this.state.mode.fieldMode === 'linked' ? says('mode.linkedStandby') : says('aio.notAllInOne'));
    }
    return null;
  }

  #match(matchKey: unknown): MatchRecord | null {
    return typeof matchKey === 'string' ? (this.state.matches.byKey[matchKey] ?? null) : null;
  }

  #canMove(record: MatchRecord, action: MatchAction): string | null {
    const r = nextMatchState(record.state, action);
    return r.ok ? null : `${matchName(record.match)}: ${r.reason}`;
  }

  /** A station's label ("Red scorer"), or its id when it has none. */
  #stationLabel(stationId: string): string {
    return this.stations().find((s) => s.stationId === stationId)?.label ?? (stationId === HEAD_REFEREE_STATION ? 'Head referee' : stationId);
  }

  /** A side's word from the program profile ("Red"), or the id with a capital. */
  sideWord(id: string): string {
    const profile = this.profile();
    const labels = profile?.shape.kind === 'alliance' ? profile.shape.sides : [];
    return labels.find((x) => x.id === id)?.label ?? (id ? id[0]!.toUpperCase() + id.slice(1) : id);
  }

  // -------------------------------------------------------------------------
  // Event, mode, and teams
  // -------------------------------------------------------------------------

  /**
   * Problems the scoring engine sees in settings the setup pages are about to
   * save: the event tier, fields, and scorer stations against the pack and the
   * program's sides. Empty when there is no pack chosen yet.
   */
  settingsProblems(s: EventSettings): string[] {
    const problems: string[] = [];
    const profile = this.d.packs.profile(s.programId);
    const pack = this.d.packs.pack(s.seasonPackId);
    if (!profile || !pack) return problems;
    if (s.eventTier && !pack.eventTiers.includes(s.eventTier)) problems.push(`The event tier must be one of ${pack.eventTiers.join(', ')}.`);
    const fields = s.fields ?? [];
    if (fields.some((f) => typeof f?.fieldId !== 'string' || !/^[A-Za-z0-9-]{1,16}$/.test(f.fieldId) || typeof f.label !== 'string')) {
      problems.push('Each field needs a short id (letters, digits, dashes) and a label.');
    }
    if (new Set(fields.map((f) => f.fieldId)).size !== fields.length) problems.push('Two fields share an id.');
    const sideIds = shapeFromProfile(profile, (s.tables ?? []).map((t) => t.tableId)).sideIds;
    const stations = s.scorerStations ?? [];
    for (const st of stations) {
      if (typeof st?.stationId !== 'string' || !/^[A-Za-z0-9-]{1,16}$/.test(st.stationId) || st.stationId === HEAD_REFEREE_STATION) {
        problems.push('Each scorer station needs a short id (letters, digits, dashes).');
      } else if (st.side !== FIELD_STATION_SIDE && !sideIds.includes(st.side)) {
        problems.push(`Scorer station ${st.stationId} scores "${st.side}", which is not a side here. Use ${[...sideIds, FIELD_STATION_SIDE].join(', ')}.`);
      }
    }
    if (new Set(stations.map((x) => x.stationId)).size !== stations.length) problems.push('Two scorer stations share an id.');
    return problems;
  }

  /** Problems with a new team list: every team in a published match must stay on it. */
  teamListProblems(numbers: readonly string[]): string[] {
    const keep = new Set(numbers);
    const scheduled = new Set(
      this.state.matches.order
        .map((k) => this.state.matches.byKey[k]!.match)
        .filter((m) => !isPracticeMatch(m))
        .flatMap((m) => m.sides.flatMap((x) => x.teams)),
    );
    const dropped = [...scheduled].filter((t) => !keep.has(t));
    if (dropped.length === 1) return [`Team ${dropped[0]} is in the published schedule but not in this list. Keep it in the list. To take it out of its remaining matches, use Withdraw a team on Schedule.`];
    return dropped.length > 0 ? [`Teams ${dropped.join(', ')} are in the published schedule but not in this list. Keep them in the list. To take a team out of its remaining matches, use Withdraw a team on Schedule.`] : [];
  }

  // -------------------------------------------------------------------------
  // Schedule
  // -------------------------------------------------------------------------

  /** Why no draft can be made for this level now, or null. */
  #draftGate(actor: Actor, level: MatchLevel): CommandResult<never> | null {
    if (!has(actor, 'admin')) return refuse(says('auth.needRole'), 403);
    if (this.d.closing?.()) return refuse(says('events.closingNoSchedule'));
    const gate = this.#scoringGate();
    if (gate) return gate;
    if (!this.profile()!.matchLevels.includes(level)) return refuse(`This program has no ${level} level.`, 422);
    if (this.state.schedule.publishedLevels.includes(level)) return refuse(`A ${level} schedule is already published.`);
    return this.state.teams.order.length === 0 ? refuse(says('aio.noTeams')) : null;
  }

  #writeDraft(draft: ScheduleDraft): AnyEnvelope {
    const { request, matches, quality, fit, madeWith, differs, dayPlan } = draft;
    return this.#write(
      'schedule.generated',
      { level: request.level, method: draft.method, seed: draft.seed, matchesPerTeam: request.matchesPerTeam, draftId: draft.draftId, request, matches, quality, ...(fit ? { fit } : {}), ...(madeWith ? { madeWith } : {}), ...(differs?.length ? { differs } : {}), ...(dayPlan ? { dayPlan } : {}) },
      { visibility: 'private', by: 'admin' },
    );
  }

  /** The event settings that a schedule follows, as they are now. */
  #scheduleSettings(): ScheduleSettings {
    const pack = this.pack()!;
    return { matchesPerTeam: pack.schedule.matchesPerTeamDefault, restMin: pack.schedule.minTurnaroundMin, matchSec: matchLengthSec(pack), fields: this.settings()!.fields.map((f) => f.fieldId).sort(), timeZone: this.settings()!.timeZone };
  }

  /**
   * Runs a search to its end and writes the draft. It takes seconds, so it runs in short slices: Stop All, the match
   * clock, and every tablet keep their turn. It ends with no draft when the event closes or `gone` says nobody waits.
   */
  async #makeDraft(actor: Actor, level: MatchLevel, teams: string[], steps: Generator<void, ScheduleDraft>, gone: () => boolean, day?: DayAsk): Promise<CommandResult<ScheduleDraft>> {
    if (this.#making) return refuse('A schedule is already being generated. Wait for it to finish.');
    const making = (this.#making = { stopped: false });
    const madeWith = this.#scheduleSettings();
    let draft: ScheduleDraft | null;
    try {
      draft = await runInSlices(steps, () => making.stopped || gone());
    } finally {
      this.#making = null;
    }
    // Others kept working meanwhile.
    const late = this.#draftGate(actor, level);
    if (late) return late;
    if (!draft) return refuse(says('events.closingNoSchedule'));
    if (this.state.teams.order.join() !== teams.join()) return refuse('The team list changed while the schedule was being generated. Generate it again.');
    return { ok: true, events: [this.#writeDraft({ ...draft, madeWith, differs: day?.differs ?? draftDiffers(draft, madeWith), ...(day ? { dayPlan: true } : {}) })], body: draft };
  }

  /** Ends the schedule being worked out, if any, with no draft: this event is closing. */
  stopMakingSchedule(): void {
    if (this.#making) this.#making.stopped = true;
  }

  /**
   * Drafts as many equal matches as the days hold. A dry run answers with the
   * facts at once and writes nothing.
   */
  async fitSchedule(actor: Actor, input: Record<string, unknown>, gone: () => boolean = () => false, day?: DayAsk): Promise<CommandResult<{ dryRun: boolean; draftId: string | null; fit: ScheduleFitFacts; used: ScheduleFitUsed; quality: QualityCheck[] }>> {
    const level = (input.level ?? 'qualification') as MatchLevel;
    const gate = this.#draftGate(actor, level);
    if (gate) return gate;
    const s = this.settings()!;
    const pack = this.pack()!;
    const given = (v: unknown): boolean => v !== undefined && v !== null && v !== '';
    const fieldIds = Array.isArray(input.fieldIds) && input.fieldIds.length > 0 ? input.fieldIds.map(String) : s.fields.map((f) => f.fieldId);
    const unknownField = fieldIds.find((f) => !s.fields.some((x) => x.fieldId === f));
    if (unknownField) return refuse(`Field "${unknownField}" is not in the event settings.`, 422);
    const ownTurnaround = given(input.minGapMatches) || given(input.turnaroundMin);
    const teams = [...this.state.teams.order];
    // Values of the wrong type go through as they are: the plan answers each with a sentence.
    const req = {
      level,
      teams,
      days: input.days,
      fieldIds,
      cycleTimeSec: given(input.cycleTimeSec) ? input.cycleTimeSec : Math.max(matchLengthSec(pack) + pack.fieldResetSec, 300),
      matchSec: matchLengthSec(pack),
      resetSec: pack.fieldResetSec,
      ...(given(input.minGapMatches) ? { minGapMatches: input.minGapMatches } : {}),
      ...(given(input.turnaroundMin) ? { turnaroundMin: input.turnaroundMin } : ownTurnaround ? {} : { turnaroundMin: pack.schedule.minTurnaroundMin, turnaroundOffered: true }),
      // 'season': the box was not touched. An empty one means no limit.
      ...(given(input.maxMatchesPerTeam) ? { maxMatchesPerTeam: input.maxMatchesPerTeam === 'season' ? pack.schedule.matchesPerTeamDefault : input.maxMatchesPerTeam } : {}),
      ...(input.maxMatchesPerTeam === 'season' ? { limitOffered: true } : {}),
      ...(day?.split ? { split: day.split } : {}),
      ...(given(input.takeTurns) ? { takeTurns: input.takeTurns } : {}),
      timeZone: s.timeZone,
      seed: given(input.seed) ? String(input.seed).slice(0, 40) : this.d.now().getTime().toString(36),
    } as ScheduleFitInput;
    const shape = shapeFromProfile(this.profile()!, s.tables.map((t) => t.tableId));
    if (!given(input.cycleTimeSec)) {
      req.cycleTimeSec = offeredCycleSec(req, shape);
      req.cycleOffered = true;
    }
    const r = planScheduleFit(req, shape);
    const used: ScheduleFitUsed = { cycleTimeSec: req.cycleTimeSec, matchSec: req.matchSec, turnaroundMin: req.turnaroundMin ?? null, matchesPerTeam: pack.schedule.matchesPerTeamDefault };
    // The form shows the season's values in its empty boxes, also when nothing fits.
    if (!r.ok) return { ok: false, status: 422, says: 'No schedule fits this request.', problems: r.problems, body: { used } };
    const fit = r.plan.facts;
    if (input.dryRun === true) return { ok: true, events: [], body: { dryRun: true, draftId: null, fit, used, quality: [] }, says: fit.says.join(' ') };
    const steps = scheduleFitSteps(r.plan, shape, {
      surrogateMatchIndex: pack.schedule.surrogateMatchIndex,
      ...(typeof input.iterations === 'number' ? { iterations: input.iterations } : {}),
    });
    const made = await this.#makeDraft(actor, level, teams, steps, gone, day);
    if (!made.ok) return made;
    return { ok: true, events: made.events, body: { dryRun: false, draftId: made.body!.draftId, fit, used, quality: made.body!.quality }, says: fit.says.join(' ') };
  }

  async generateSchedule(actor: Actor, input: Partial<ScheduleRequest> & { iterations?: number }, gone: () => boolean = () => false): Promise<CommandResult<{ draftId: string }>> {
    const level = (input.level ?? 'qualification') as MatchLevel;
    const gate = this.#draftGate(actor, level);
    if (gate) return gate;
    const s = this.settings()!;
    const pack = this.pack()!;
    const profile = this.profile()!;
    const teams = this.state.teams.order;
    const startAt = typeof input.startAt === 'string' ? input.startAt.trim() : '';
    if (!startAt) return refuse('Set the date and time of the first match.', 422);
    const fieldIds = Array.isArray(input.fieldIds) && input.fieldIds.length > 0 ? input.fieldIds.map(String) : s.fields.map((f) => f.fieldId);
    const unknownField = fieldIds.find((f) => !s.fields.some((x) => x.fieldId === f));
    if (unknownField) return refuse(`Field "${unknownField}" is not in the event settings.`, 422);
    // A typed value that is not a number is refused, never replaced by the default. The words are the day fit's.
    const typed: unknown = input.cycleTimeSec;
    const given = typed !== undefined && typed !== '';
    const cycleTimeSec = given ? Number(typeof typed === 'number' ? typed : NaN) : Math.max(matchLengthSec(pack) + pack.fieldResetSec, 300);
    if (!Number.isFinite(cycleTimeSec) || cycleTimeSec <= 0) return refuse('The schedule was not generated.', 422, ['Minutes between starts on one field must be a number more than 0.']);
    if (given && cycleTimeSec < matchLengthSec(pack)) return refuse('The schedule was not generated.', 422, [`Minutes between starts on one field must be at least ${Math.ceil(matchLengthSec(pack) / 0.6 - 1e-9) / 100}, as long as a match runs.`]);
    const spacing = cycleTimeSec / fieldIds.length;
    const minGapMatches =
      typeof input.minGapMatches === 'number' ? input.minGapMatches : Math.max(1, Math.ceil((pack.schedule.minTurnaroundMin * 60 + matchLengthSec(pack)) / spacing) - 1);
    const req: ScheduleRequest = {
      level,
      teams: [...teams],
      matchesPerTeam: typeof input.matchesPerTeam === 'number' ? input.matchesPerTeam : pack.schedule.matchesPerTeamDefault,
      fieldIds,
      cycleTimeSec,
      startAt,
      breaks: Array.isArray(input.breaks) ? input.breaks : [],
      minGapMatches,
      seed: typeof input.seed === 'string' && input.seed ? input.seed.slice(0, 40) : this.d.now().getTime().toString(36),
    };
    const shape = shapeFromProfile(profile, s.tables.map((t) => t.tableId));
    const problems = scheduleRequestProblems(req, shape);
    if (problems.length > 0) return refuse('The schedule was not generated.', 422, problems);
    const steps = scheduleSteps(req, shape, {
      surrogateMatchIndex: pack.schedule.surrogateMatchIndex,
      ...(typeof input.iterations === 'number' ? { iterations: input.iterations } : {}),
    });
    const made = await this.#makeDraft(actor, level, req.teams, steps, gone);
    if (!made.ok) return made;
    return { ok: true, events: made.events, body: { draftId: made.body!.draftId } };
  }

  publishSchedule(actor: Actor, input: { draftId?: unknown; acceptFailedChecks?: unknown }): CommandResult {
    if (!has(actor, 'admin')) return refuse(says('auth.needRole'), 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const draft = typeof input.draftId === 'string' ? this.state.schedule.drafts[input.draftId] : undefined;
    if (!draft) return refuse('There is no draft with that id. Generate a schedule first.', 404);
    const level = draft.request.level;
    const { latestDraftId } = this.state.schedule;
    if (latestDraftId && latestDraftId !== input.draftId && this.state.schedule.drafts[latestDraftId]?.request.level === level) return refuse('Another desk made a newer draft. Look at it before you publish.');
    if (this.state.schedule.publishedLevels.includes(level)) return refuse(`A ${level} schedule is already published.`);
    // The Event page locks its values with this publish, so the schedule must be made with them. A number typed for this one schedule stays.
    const now = this.#scheduleSettings();
    const was = draft.madeWith;
    if (level === 'qualification' && was) {
      const changed = [
        was.matchesPerTeam === now.matchesPerTeam ? '' : `matches for each team from ${was.matchesPerTeam} to ${now.matchesPerTeam}`,
        was.restMin === now.restMin ? '' : `rest from ${was.restMin} to ${now.restMin} minutes`,
        was.matchSec === now.matchSec ? '' : `match length from ${clockWords(was.matchSec)} to ${clockWords(now.matchSec)}`,
        !was.fields || was.fields.join() === now.fields!.join() ? '' : 'the fields of the event',
        !was.timeZone || was.timeZone === now.timeZone ? '' : `the time zone from ${was.timeZone} to ${now.timeZone}`,
      ].filter(Boolean);
      if (changed.length > 0) return refuse(`The settings changed after this schedule was made: ${changed.join(', ')}. Make the schedule again.`);
    }
    const { startDate, endDate, timeZone } = this.settings()!;
    const clock = new Clock(timeZone);
    // A last match after midnight belongs to the day before. A fitted draft knows its days.
    const dates = draft.request.fit?.days.filter((_, i) => draft.fit?.days[i]?.matches !== 0).map((d) => clock.write(Date.parse(d.firstMatchAt)).slice(0, 10)) ?? matchDates(draft.matches.map((m) => Date.parse(m.scheduledStart)), clock);
    const outside = [...new Set(dates)].filter((d) => d < startDate || d > endDate).sort();
    if (outside.length > 0) {
      const { day } = this.state.schedule;
      const ofPlan = draft.dayPlan || day?.draftId === input.draftId;
      const more = ofPlan && day && day.plan.days.length > (Date.parse(endDate) - Date.parse(startDate)) / 86_400_000 + 1;
      return refuse(`This schedule has matches on ${outside.join(', ')}, and the event is ${startDate === endDate ? `on ${startDate}` : `from ${startDate} to ${endDate}`}. Check the dates on the Event page${more ? `, or the number of days in Questions on Day plan, which has ${day.plan.days.length}` : ''}, then make the schedule again.`);
    }
    const away = [...new Set(draft.matches.map((m) => m.fieldId))].filter((id) => !this.settings()!.fields.some((f) => f.fieldId === id));
    if (away.length > 0) return refuse(`Field ${away.join(', ')} is no longer part of the event. Make the schedule again.`);
    // Check again against the team list now, in case it changed since the draft.
    const shape = shapeFromProfile(this.profile()!, this.settings()!.tables.map((t) => t.tableId));
    const quality = checkScheduleQuality(draft.matches, { ...draft.request }, shape);
    const known = new Set(this.state.teams.order);
    const missing = [...new Set(draft.matches.flatMap((m) => m.sides.flatMap((s) => s.teams)))].filter((t) => !known.has(t));
    if (missing.length > 0) return refuse(`Teams ${missing.join(', ')} are no longer in the team list. Generate the schedule again.`);
    // The other way round there is nothing to accept: a team would have no match all day.
    const plays = new Set(draft.matches.flatMap((m) => m.sides.flatMap((s) => s.teams)));
    const gone = withdrawnTeams(this.state.schedule.edits ?? []);
    const left = level === 'qualification' ? this.state.teams.order.filter((t) => !plays.has(t) && !gone.includes(t)) : [];
    if (left.length > 0) {
      const named = left.length > 8 ? `${left.slice(0, 8).join(', ')} and ${left.length - 8} more` : left.join(', ');
      return refuse(`${left.length === 1 ? `Team ${named} is` : `Teams ${named} are`} on the team list but not in this schedule. ${draft.dayPlan || this.state.schedule.day?.draftId === input.draftId ? `Go to Questions on Day plan, press "Use the ${this.state.teams.order.length} in the team list", then press "Make the schedule".` : 'Press "Make the schedule" again, then publish the new one.'}`);
    }
    const failed = quality.filter((q) => !q.passed);
    // A draft of an older version did not note where it goes another way.
    const differs = [...new Set([...(draft.differs ?? (level === 'qualification' && !was ? draftDiffers(draft, now) : [])), ...emptyDays(draft)])];
    if (failed.length + differs.length > 0 && input.acceptFailedChecks !== true) {
      return refuse(failed.length > 0 ? 'Some quality checks did not pass. Read them, then publish anyway or generate again with a new seed.' : 'This schedule does not follow the Event page. Read why, then publish anyway or make it again.', 409, [...differs, ...failed.map((q) => q.says)]);
    }
    const ev = this.#write('schedule.published', { level, matches: draft.matches }, { visibility: 'public', by: 'admin' });
    return { ok: true, events: [ev] };
  }

  /**
   * Changes the published qualification schedule: a swap, a no-show, a
   * withdrawal, a withdrawn team put back, or a late team. Each changed match gets a public
   * match.scheduled with its new sides, which keeps the match's state; one
   * private record keeps the reason. A dry run writes nothing.
   */
  editSchedule(
    actor: Actor,
    input: { kind?: unknown; matchKey?: unknown; team?: unknown; replacement?: unknown; counts?: unknown; surrogate?: unknown; reason?: unknown; dryRun?: unknown; seen?: unknown },
  ): CommandResult<{ matchKeys: string[]; notes: string[]; dryRun: boolean; seen?: number }> {
    if (!has(actor, 'admin')) return refuse(says('auth.needRole'), 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const state = this.state;
    if (!state.schedule.publishedLevels.includes('qualification')) return refuse('Publish a qualification schedule first.');
    const kind = input.kind as ScheduleEditKind;
    // Captains come from the rankings once alliance selection starts, so the qualification schedule stays from then on.
    // A withdrawn team can still be put back until the bracket is published: no match changes, and selection starts over with it.
    const selecting = (state.playoffs?.selection.status ?? 'none') !== 'none';
    if (selecting && kind !== 'putBack') return refuse('Alliance selection has started, so the qualification schedule stays.');
    if (selecting && state.playoffs.bracket.published) return refuse(PLAYOFF_SAYS.locked);
    if (!SCHEDULE_EDIT_KINDS.includes(kind)) return refuse('Choose a change: swap, noShow, clearNoShow, withdraw, putBack, or lateTeam.', 422);
    const text = (v: unknown): string => (typeof v === 'string' || typeof v === 'number' ? String(v).trim() : '');
    const team = text(input.team);
    const replacement = text(input.replacement) || null;
    const reason = (typeof input.reason === 'string' ? input.reason.trim() : '').slice(0, 200);
    const dryRun = input.dryRun === true;
    // How many changes the schedule had at the preview. With more of them now, the preview showed something else.
    const seen = (state.schedule.edits ?? []).length;
    if (!dryRun && input.seen !== undefined && input.seen !== seen) return refuse('Another desk changed the schedule after this preview. Preview it again.');
    if (!dryRun && reason.length < 3) return refuse('Give a reason. It goes in the log with the change.', 422);
    const records = state.matches.order.map((k) => state.matches.byKey[k]!).filter((r) => r.match.level === 'qualification').map((r) => ({ ...r, match: { ...r.match, sides: sidesPlayed(r.match.sides, state.scoring.results[r.match.matchKey]) } }));
    const draft = state.schedule.latestDraftId ? state.schedule.drafts[state.schedule.latestDraftId] : undefined;
    const counted = new Map<string, number>();
    for (const r of records) {
      for (const s of r.match.sides) {
        for (const t of s.teams) if (!(s.surrogates ?? []).includes(t) && !(s.noShows ?? []).some((n) => n.team === t)) counted.set(t, (counted.get(t) ?? 0) + 1);
      }
    }
    const counts = input.counts === undefined || input.counts === null ? undefined : (input.counts as NoShowCount);
    const surrogate = input.surrogate === true && (kind === 'swap' || (kind === 'withdraw' && replacement !== null));
    const plan = planScheduleEdit(
      {
        records: selecting ? [] : records,
        edits: state.schedule.edits ?? [],
        teams: state.teams.order,
        teamsPerSide: this.practiceShape().teamsPerSide,
        minGapMatches: draft?.request.minGapMatches ?? 1,
        matchesPerTeam: draft?.request.matchesPerTeam ?? Math.max(0, ...counted.values()),
      },
      { kind, team, replacement, surrogate, ...(typeof input.matchKey === 'string' ? { matchKey: input.matchKey } : {}), ...(counts ? { counts } : {}) },
    );
    if (!plan.ok) return refuse(plan.says, plan.status, plan.problems);
    const matchKeys = plan.changes.map((c) => c.matchKey);
    if (selecting) {
      const plays = (state.rankings.standings?.rows ?? []).some((r) => r.team === team && r.matchesCounted > 0);
      plan.notes.push(plays ? 'Restart alliance selection so it can take part.' : 'It has no result that counts, so alliance selection still leaves it out.');
    }
    // The pits slice does the same with the record below.
    const pits = state.pits ?? emptyPits();
    const pit = kind === 'withdraw' ? freePitOf(pits, team).says : kind === 'putBack' || kind === 'lateTeam' ? givePitBack(pits, team).says : null;
    if (pit) plan.notes.push(pit);
    if (dryRun) {
      return { ok: true, events: [], body: { matchKeys, notes: plan.notes, dryRun: true, seen }, says: [plan.says, ...plan.notes, 'Nothing has changed yet. Apply makes the change.'].join(' ') };
    }
    const byRole = byOf(actor, ['admin']);
    const events: AnyEnvelope[] = [];
    for (const c of plan.changes) {
      const m = state.matches.byKey[c.matchKey]!.match;
      events.push(
        this.#write(
          'match.scheduled',
          { matchKey: m.matchKey, level: m.level, number: m.number, ...(m.set !== undefined ? { set: m.set } : {}), fieldId: m.fieldId, scheduledStart: m.scheduledStart, sides: c.after },
          { visibility: 'public', by: 'admin', matchKey: m.matchKey },
        ),
      );
    }
    const recorded = kind === 'noShow' ? (counts ?? 'zero') : kind === 'withdraw' && !replacement ? 'notCounted' : null;
    events.push(this.#write('desk.schedule.edited', { kind, team, replacement, counts: recorded, surrogate, matchKeys, changes: plan.changes, reason, byRole }, { visibility: 'private', by: byRole }));
    for (const k of matchKeys) events.push(...this.#crewChanged(k));
    return { ok: true, events, body: { matchKeys, notes: plan.notes, dryRun: false }, says: [plan.says, ...plan.notes].join(' ') };
  }

  // -------------------------------------------------------------------------
  // Match control
  // -------------------------------------------------------------------------

  #restoreGate(): CommandResult<never> | null {
    return this.state.ops.restoredAwaitingConfirm ? refuse(says('backup.restoredConfirm')) : null;
  }

  /** HOLD EVENT: nothing loads and nothing starts. A match that runs goes on. */
  #holdGate(): CommandResult<never> | null {
    return this.state.hold ? refuse(HOLD_SAYS.held) : null;
  }

  #fieldGate(): CommandResult<never> | null {
    return (this.d.closing?.() ? refuse(says('events.closingNoMatch')) : null) ?? this.#scoringGate() ?? this.#restoreGate() ?? this.#holdGate();
  }

  loadMatch(actor: Actor, input: { matchKey?: unknown; fieldId?: unknown; cancelFun?: unknown }): CommandResult {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const gate = this.#fieldGate();
    if (gate) return gate;
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'load');
    if (why) return refuse(why);
    const fieldId = typeof input.fieldId === 'string' ? input.fieldId : record.match.fieldId;
    if (!this.settings()!.fields.some((f) => f.fieldId === fieldId)) return refuse(`Field "${fieldId}" is not in the event settings.`, 422);
    const cancel = input.cancelFun === true;
    const busy = this.#fieldBusy(fieldId, record.match.matchKey);
    if (busy && !this.#leavingFun(fieldId, cancel)) return refuse(busy);
    // Loading shows both lineups, and with them who won the match this one follows.
    const waiting = [...unpostedMatches(this.state)].find((k) => unpostedPlayoffMatches(this.state, new Set([k])).has(record.match.matchKey));
    if (waiting) return refuse(PLAYOFF_SAYS.loadAfterPost(matchName(record.match), matchName(this.state.matches.byKey[waiting]!.match)));
    // A correction whose bracket writes failed leaves the old alliances here until the bracket is updated.
    if (record.match.level !== 'qualification' && playoffWrites(this.state).some((w) => w.kind !== 'advance' && w.matchKey === record.match.matchKey)) return refuse(PLAYOFF_SAYS.updateFirst(matchName(record.match)));
    // A match that ran before (aborted, then unloaded) is a replay too, so the first attempt's entries never merge in.
    const isReplay = record.state === 'replayPending' || wasStarted(record);
    // A move whose write failed after the last post: the referees stand at their new places before this match is loaded.
    const moved = [...this.#clearFun(actor, fieldId, cancel), ...(this.crew?.moveIfDue(fieldId) ?? [])];
    const ev = this.#write(
      'match.loaded',
      { matchKey: record.match.matchKey, fieldId, sides: record.match.sides, isReplay },
      { visibility: 'public', by: 'desk', matchKey: record.match.matchKey },
    );
    const name = matchName(record.match);
    const lent = Object.values(this.state.matches.onField).flatMap((k) => (k ? [this.#match(k)!] : [])).filter((r) => isFunMatch(r.match) && !funDone(r));
    const away = record.match.sides.flatMap((s) => s.teams).flatMap((t) => lent.filter((r) => r.match.sides.some((s) => s.teams.includes(t))).map((r) => ` Team ${t} is still in ${matchName(r.match)} on ${this.fieldLabel(r.match.fieldId)}.`));
    return { ok: true, events: [...moved, ev], says: `${name} is loaded on ${this.fieldLabel(fieldId)}.${isReplay ? ' It is a replay, so scorer entries start fresh.' : ''}${away.join('')}` };
  }

  unloadMatch(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    if (this.#practice(record)) return refuse('A practice match is not unloaded. Discard it instead.');
    const why = this.#canMove(record, 'unload');
    if (why) return refuse(why);
    if (record.state === 'aborted' && !has(actor, 'official') && !this.#deskDecidesReplays(record)) {
      return needOfficial('What happens to a stopped match is the Official\'s decision. Sign in as Official with the admin code.');
    }
    if (record.state === 'loaded') this.d.stopRobot?.(record.match.matchKey, byOf(actor, ['desk', 'official']));
    return {
      ok: true,
      events: [this.#write('match.unloaded', { matchKey: record.match.matchKey }, { visibility: 'public', by: byOf(actor, ['desk', 'official']), matchKey: record.match.matchKey })],
      says: `${matchName(record.match)} is unloaded and back in the schedule.`,
    };
  }

  /** Scorer and referee tablets heard from in the presence window. */
  tabletsHere(): number {
    const t = this.d.now().getTime();
    return new Set([...[...this.presence].filter(([, at]) => t - at <= PRESENCE_WINDOW_MS).map(([id]) => id), ...(this.crew?.heardSince(t - PRESENCE_WINDOW_MS) ?? [])]).size;
  }

  /** Scorer stations not seen in the presence window. */
  missingStations(matchKey?: string): string[] {
    const t = this.d.now().getTime();
    return this.stations(matchKey)
      .map((s) => s.stationId)
      .filter((id) => t - (this.presence.get(id) ?? 0) > PRESENCE_WINDOW_MS);
  }

  /**
   * What stands between a loaded match and its start: scorer tablets not
   * signed in, and anything else that refuses it. The match console and
   * startMatch read the same answer.
   */
  startCheck(matchKey: string): { missing: Array<{ stationId: string; label: string }>; blockers: string[] } {
    const blockers: string[] = [];
    for (const gate of [this.d.closing?.() ? refuse(says('events.closingNoMatch')) : null, this.#scoringGate(), this.#restoreGate(), this.#holdGate()]) if (gate && !gate.ok) blockers.push(gate.says);
    const record = this.#match(matchKey);
    if (!record) return { missing: [], blockers: [...blockers, says('aio.matchNotFound')] };
    const why = this.#canMove(record, 'start');
    if (why) blockers.push(why);
    else if (waitsForEarlier(this.state, matchKey)) blockers.push(PLAYOFF_SAYS.startsTooEarly(matchName(record.match)));
    const alone = driversMissing(record);
    if (alone.length > 0) blockers.push(noDriver(alone));
    // Practice starts with zero tablets; tablets that sign in can still score it.
    const missing = this.#practice(record) ? [] : this.crew?.fieldOf(record) ? this.crew.missing(record) : this.missingStations().map((stationId) => ({ stationId, label: this.#stationLabel(stationId) }));
    return { missing, blockers };
  }

  startMatch(actor: Actor, input: { matchKey?: unknown; override?: unknown; stops?: unknown }): CommandResult<{ startMs: number }> {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const gate = this.#fieldGate();
    if (gate) return gate;
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'start');
    if (why) return refuse(why);
    if (waitsForEarlier(this.state, record.match.matchKey)) return refuse(PLAYOFF_SAYS.startsTooEarly(matchName(record.match)));
    if (this.state.alerts.emergency) return refuse(says('emergency.blocksStart'));
    this.#askDriversAgain();
    const alone = driversMissing(this.#match(record.match.matchKey)!);
    if (alone.length > 0) return refuse(noDriver(alone));
    const no = isFunMatch(record.match) ? record.match.sides.flatMap((x) => x.teams).filter((t) => !this.state.teams.lends?.includes(t)) : [];
    if (no.length > 0) return refuse(`${no.length === 1 ? `Team ${no[0]} does` : `Teams ${no.join(', ')} do`} not lend ${no.length === 1 ? 'its robot' : 'their robots'} any more. Cancel the fun match, and load one without ${no.length === 1 ? 'it' : 'them'}.`);
    const tooLate = isFunMatch(record.match) ? this.#funTooLate(record.match.fieldId, 'start') : null;
    if (tooLate) return refuse(tooLate);
    const soon = isFunMatch(record.match) ? this.#playsSoon(record.match.matchKey) : new Map<string, string>();
    const needed = record.match.sides.flatMap((x) => x.teams).filter((t) => soon.has(t));
    if (needed.length > 0) return refuse(`${needed.map((t) => `Team ${t} ${soon.get(t)}.`).join(' ')} Cancel the fun match, and load one without ${needed.length === 1 ? 'it' : 'them'}.`);
    const late = this.d.late?.(input.stops, record.match.matchKey);
    if (late) return refuse(late);
    const missing = this.startCheck(record.match.matchKey).missing;
    const labels = missing.map((m) => m.label).join(', ');
    const name = matchName(record.match);
    const events: AnyEnvelope[] = [];
    if (missing.length > 0) {
      // EQ15: at a team-hosted practice the desk decides, so it may start without every tablet.
      const crew = this.crew?.fieldOf(record);
      const deskDecides = this.#deskDecidesReplays(record) || (crew != null && this.crew!.setup!.missingTablet === 'askDesk');
      if (input.override !== true) {
        return refuse(`${crew ? 'A start needs every tablet. Not here' : 'A start needs every scorer station signed in. Not signed in'}: ${labels}. ${deskDecides ? 'The desk can start anyway.' : 'An Official can start anyway.'}`);
      }
      if (!has(actor, 'official') && !(deskDecides && has(actor, 'desk'))) return needOfficial(crew ? 'Starting without every tablet needs an Official. Sign in as Official with the admin code.' : 'Starting without every scorer station needs an Official. Sign in as Official with the admin code.');
      const byRole = byOf(actor, ['official', 'desk']);
      events.push(
        this.#write('desk.match.startOverride', { matchKey: record.match.matchKey, missing: missing.map((m) => m.stationId), byRole }, { visibility: 'private', by: byRole, matchKey: record.match.matchKey }),
      );
    }
    const pack = this.pack()!;
    const startMs = this.d.now().getTime();
    const at = this.nowIso();
    events.push(this.#write('match.started', { matchKey: record.match.matchKey, fieldId: record.match.fieldId }, { visibility: 'public', by: 'desk', matchKey: record.match.matchKey, matchClock: 0, at }));
    const first = [...pack.periods].sort((a, b) => a.startSec - b.startSec)[0];
    if (first && first.startSec === 0) {
      try {
        events.push(this.#write('match.period', { matchKey: record.match.matchKey, period: first.id, startsAt: at }, { visibility: 'public', matchKey: record.match.matchKey, matchClock: 0, at }));
      } catch (err) {
        // The match is running: a period line that was not saved never makes the start read as refused.
        console.error(`The first period of ${record.match.matchKey} was not saved: ${err instanceof Error ? err.message : String(err)}`);
      }
    }
    return { ok: true, events, body: { startMs }, says: missing.length > 0 ? `${name} started without ${labels}. The override is logged.` : `${name} started.` };
  }

  /** Written by the match timer at each period boundary. */
  timerPeriod(matchKey: string, period: string, startsAt: string, matchClock: number): CommandResult {
    const record = this.#match(matchKey);
    if (!record || record.state !== 'running' || record.period === period) return refuse('Not running.');
    return { ok: true, events: [this.#write('match.period', { matchKey, period, startsAt }, { visibility: 'public', matchKey, matchClock }), ...this.#proposeGoalFirst(matchKey)] };
  }

  /** Written by the match timer at the end of the last period, or by the desk to end early. */
  endMatch(actor: Actor | 'timer', input: { matchKey?: unknown }): CommandResult {
    if (actor !== 'timer') {
      if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
      // Also when the match is over already: the robot's own clock may still run.
      this.d.stopRobot?.(typeof input.matchKey === 'string' ? input.matchKey : null, 'desk');
    }
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'end');
    if (why) return refuse(why);
    const pack = this.pack();
    return {
      ok: true,
      events: [
        this.#write('match.ended', { matchKey: record.match.matchKey }, {
          visibility: 'public',
          by: actor === 'timer' ? 'timer' : 'desk',
          matchKey: record.match.matchKey,
          ...(pack ? { matchClock: matchLengthSec(pack) } : {}),
          // The match is over whether or not the disk takes it: in force now, and logged with this time once it can be.
          safety: true,
        }),
        ...this.#reviewWhenReady(record.match.matchKey),
      ],
      ...(actor === 'timer' ? {} : { says: `${matchName(record.match)} ended early. Scorers can finish their entries.` }),
    };
  }

  #deskDecidesReplays(record?: MatchRecord | null): boolean {
    // EQ15: at a team-hosted practice with no adult Official, the desk decides replays and aborts.
    // The desk also decides for its own practice matches.
    return this.settings()?.hostKind === 'teamHostedPractice' || (record ? this.#practice(record) : false);
  }

  /** True when the desk, not an Official, decides what happens to this match after a stop. */
  deskDecides(matchKey?: string | null): boolean {
    return this.#deskDecidesReplays(this.#match(matchKey));
  }

  /**
   * Stop All aborts every running match. It is never gated, confirmed, or
   * delayed. Where an abort is the Official's call, it is logged as an Official
   * override. An event switch or close passes cause 'eventClosed', which is
   * never an override. Each write stands alone: one that fails is counted,
   * never thrown, so the next match is still aborted. `only` leaves out the
   * running matches it is false for.
   */
  stopAllAborts(byRole: string, via?: StopVia, cause: 'stopAll' | 'eventClosed' = 'stopAll', only: (r: MatchRecord) => boolean = () => true): { aborted: string[]; overrides: string[]; failed: number } {
    const aborted: string[] = [];
    const overrides: string[] = [];
    let failed = 0;
    let running: MatchRecord[] = [];
    try {
      running = Object.values(this.state.matches.byKey).filter((r) => r.state === 'running' && only(r));
    } catch {
      return { aborted, overrides, failed: 1 };
    }
    for (const record of running) {
      try {
        const matchKey = record.match.matchKey;
        const officialOverride = cause === 'stopAll' && !this.#deskDecidesReplays(record);
        this.#write('match.aborted', { matchKey, cause, officialOverride, ...(via ? { via } : {}), ...(cause === 'stopAll' ? { stoppedBy: stoppedHere(byRole, via) } : {}) }, { visibility: 'public', by: byRole, matchKey, safety: true });
        aborted.push(matchKey);
        if (officialOverride) overrides.push(matchKey);
      } catch {
        failed += 1;
      }
    }
    return { aborted, overrides, failed };
  }

  /**
   * Stops a match, or with no match key every running one. The desk and an Official may stop any match at once: no
   * question, no reason, no PIN. In force before the log has it. One that is already stopped or over needs nothing.
   */
  abortMatch(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    if (!has(actor, 'official', 'desk')) return refuse(says('auth.needRole'), 403);
    // First, and whatever state the match is in: the robot's own clock may still run.
    this.d.stopRobot?.(typeof input.matchKey === 'string' ? input.matchKey : null, byOf(actor, ['official', 'desk']));
    const all = input.matchKey === undefined || input.matchKey === null;
    const record = this.#match(input.matchKey);
    if (!all && !record) return refuse(says('aio.matchNotFound'), 404);
    if (record && record.state !== 'running' && record.state !== 'loaded') {
      if (record.state === 'scheduled' || record.state === 'replayPending') return refuse(this.#canMove(record, 'abort')!);
      return { ok: true, events: [], says: `${matchName(record.match)} is ${STATE_WORDS[record.state]}.` };
    }
    const events: AnyEnvelope[] = [];
    const stop = (r: MatchRecord): void => {
      const { matchKey } = r.match;
      events.push(this.#write('match.aborted', { matchKey, stoppedBy: this.#stopper(actor, r) }, { visibility: 'public', by: byOf(actor, ['official', 'desk']), matchKey, safety: true }));
    };
    if (record) {
      stop(record);
      const next = isFunMatch(record.match) ? 'discard it, or load the next match.' : this.#practice(record) ? 'run it again, or discard it.' : `set it for a replay, ${record.startedAt === null ? '' : 'score what was played, '}or unload it.`;
      return { ok: true, events, says: `${matchName(record.match)} is stopped. Next: ${next}` };
    }
    let failed: unknown = null;
    const running = Object.values(this.state.matches.byKey).filter((r) => r.state === 'running');
    for (const r of running) {
      // One that fails never keeps the next one running.
      try {
        stop(r);
      } catch (err) {
        failed = err;
      }
    }
    if (failed) throw failed;
    if (running.length === 0) this.d.stoppedNone?.();
    return { ok: true, events, says: running.length === 0 ? 'No match is running.' : `Stopped: ${running.map((r) => matchName(r.match)).join(', ')}.` };
  }

  /** Who a stop names on every screen. Never an address, a cookie, or a name. */
  #stopper(actor: Actor, record: MatchRecord): StoppedBy {
    // Also when it stops the other field.
    if (this.crew && this.crew.headField(actor) !== null) return { role: 'headReferee', device: 'HEAD REFEREE TABLET' };
    return { role: byOf(actor, ['official', 'desk']), device: actor.here ? 'THIS COMPUTER' : actor.second ? 'SECOND DESK' : 'DESK' };
  }

  /** Somebody told the drivers of a stopped match to stop their robots. */
  driversTold(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    if (!has(actor, 'official', 'desk')) return refuse(says('auth.needRole'), 403);
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    if (!record.stopped) return refuse(`${matchName(record.match)} was not stopped.`);
    if (record.stopped.driversTold) return { ok: true, events: [] };
    const byRole = byOf(actor, ['official', 'desk']);
    return { ok: true, events: [this.#write('desk.match.driversTold', { matchKey: record.match.matchKey, byRole }, { visibility: 'private', by: byRole, matchKey: record.match.matchKey })] };
  }

  /** An Official sets a reviewed or stopped match for a replay. */
  replayMatch(actor: Actor, input: { matchKey?: unknown; cause?: unknown; text?: unknown; cards?: unknown }): CommandResult {
    const record = this.#match(input.matchKey);
    if (record && isFunMatch(record.match)) return refuse('A fun match is not replayed. Discard it, and load a new one.');
    if (record && this.#practice(record)) return refuse('A practice match is not replayed. Use Run again.');
    if (!has(actor, 'official') && !(this.#deskDecidesReplays() && has(actor, 'desk'))) {
      return needOfficial('A replay decision needs an Official. Sign in as Official with the admin code. At a team-hosted practice the desk may decide.');
    }
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'replay');
    if (why) return refuse(why);
    const role = byOf(actor, ['official', 'desk']);
    const plan = this.crew?.fieldOf(record) ? this.crew.replayPlan(record, input) : null;
    if (plan && 'ok' in plan) return plan;
    return {
      ok: true,
      events: [...(plan ? this.crew!.withdrawForFault(plan.back) : []), this.#write('score.review.decided', { matchKey: record.match.matchKey, decision: 'replay', reviewerRole: role, ...(plan ? { cause: plan.cause, ...(plan.text ? { reason: plan.text } : {}) } : {}) }, { visibility: 'public', by: role, matchKey: record.match.matchKey })],
      says: `${matchName(record.match)} is set for a replay. Load it when the field is ready.`,
    };
  }

  /** An Official decides a stopped match is scored from what was played. */
  resumeMatch(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    const record = this.#match(input.matchKey);
    if (!has(actor, 'official') && !(this.#deskDecidesReplays(record) && has(actor, 'desk'))) {
      return needOfficial('Scoring a stopped match from what was played needs an Official. Sign in as Official with the admin code.');
    }
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = this.#canMove(record, 'resume');
    if (why) return refuse(why);
    if (isFunMatch(record.match)) return refuse('A stopped fun match gets no score. Discard it instead.');
    if (record.startedAt === null) return refuse(says(this.#practice(record) ? 'match.neverStartedPractice' : 'match.neverStarted'));
    const role = byOf(actor, ['official', 'desk']);
    return {
      ok: true,
      events: [this.#write('desk.match.resumed', { matchKey: record.match.matchKey, byRole: role }, { visibility: 'private', by: role, matchKey: record.match.matchKey }), ...this.#reviewWhenReady(record.match.matchKey)],
      says: `${matchName(record.match)} goes to the scorers with what was played.`,
    };
  }

  /** `viaCrew`: from POST SCORE at an event with a crew (crew.ts), the only way there. */
  postMatch(actor: Actor, input: { matchKey?: unknown }, viaCrew = false): CommandResult {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    if (!viaCrew && this.#crewDecides(record)) return crewNo('oldWay');
    const why = this.#canMove(record, 'post');
    if (why) return refuse(why);
    if (this.commitUnfinished(record.match.matchKey)) return refuse(`${matchName(record.match)} has no saved score. ${says('aio.commitUnfinished')}`);
    return {
      ok: true,
      // A commit whose rankings write failed: the rankings catch up before the result shows.
      events: [...this.catchUpRankings(), this.#write('match.posted', { matchKey: record.match.matchKey }, { visibility: 'public', by: 'desk', matchKey: record.match.matchKey })],
      says: `The result of ${matchName(record.match)} is on the screens.`,
    };
  }

  // -------------------------------------------------------------------------
  // Scorer stations
  // -------------------------------------------------------------------------

  /** The refusal for a referee's place that another tablet asks for, or null: only the referee who stands there scores it. A scorer tablet with a seat scores only that one. */
  placeRefusal(actor: Actor, stationId: unknown, record?: MatchRecord): CommandResult<never> | null {
    if (typeof stationId !== 'string') return null;
    const place = this.crew?.isPlace(stationId) === true;
    if (place ? this.crew!.standsAt(actor, stationId, record) : (!has(actor, 'referee') || has(actor, 'scorer')) && this.crew?.scoresAt(actor, stationId) !== false) return null;
    return crewNo('noPlace');
  }

  heartbeat(actor: Actor, stationId: unknown, report?: { queued?: unknown; held?: unknown }): CommandResult<{ known: boolean }> {
    if (!has(actor, 'scorer', 'referee', 'desk', 'official')) return refuse(says('auth.needRole'), 403);
    if (typeof stationId !== 'string' || !this.stations().some((s) => s.stationId === stationId)) return refuse('That scorer station is not set up for this event.', 404, undefined, 'unknownStation');
    const taken = this.placeRefusal(actor, stationId) ?? this.#taken(actor, stationId);
    if (taken) return taken;
    // Presence takes only a station no device holds, so a tablet left open on the same link never takes one from a tablet that is off Wi-Fi for a while; it answers 200 and waits.
    if (!this.claims.has(stationId) || this.#holds(actor, stationId) || this.crew?.standsAt(actor, stationId)) this.#claim(actor, stationId);
    const t = this.d.now().getTime();
    this.presence.set(stationId, t);
    const count = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? Math.min(999, Math.max(0, Math.round(v))) : 0);
    this.reports.set(stationId, { queued: count(report?.queued), held: count(report?.held), at: t });
    return { ok: true, events: [], body: { known: true } };
  }

  /** The refusal a tablet gets when another tablet holds its station. */
  stationTakenSays(stationId: string): string {
    return `Another tablet is already the ${this.#stationLabel(stationId)}. If that tablet is off, this one takes over once it sends an entry after 30 s of quiet, or the desk can free the station on Matches.`;
  }

  /** The refusal when another live device holds the station, or null. */
  #taken(actor: Actor, stationId: string): CommandResult<never> | null {
    if (!STATION_CLAIMS || !actor.device || this.#holds(actor, stationId)) return null;
    // A place belongs to the referee who stands there: after a move the tablet before it holds nothing.
    if (this.crew?.isPlace(stationId)) return null;
    const t = this.d.now().getTime();
    const h = this.claims.get(stationId);
    if (!h || t - h.seenAt >= CLAIM_LIVE_MS) return null;
    this.contested.set(stationId, t);
    return refuse(this.stationTakenSays(stationId), 409, undefined, 'stationTaken');
  }

  #holds(actor: Actor, stationId: string): boolean {
    return actor.device !== undefined && this.claims.get(stationId)?.device === actor.device;
  }

  /** Binds a station to the actor's device. The caller checks #taken first; an entry takes a quiet holder's station only once it is saved. */
  #claim(actor: Actor, stationId: string): void {
    if (!STATION_CLAIMS || !actor.device) return;
    const moved = !this.#holds(actor, stationId);
    this.claims.set(stationId, { device: actor.device, seenAt: this.d.now().getTime() });
    if (moved) {
      this.contested.delete(stationId);
      this.#saveHolders();
    }
  }

  /** A station just changed hands with a log entry. When the disk refuses that entry, whoever held it before holds it again. */
  #backIfLost(stationId: string, before: { device: string; seenAt: number } | undefined): void {
    if (!this.d.saved) return;
    const move = { stationId, before };
    this.#moved.push(move);
    this.d.saved().then(
      () => {
        this.#moved = this.#moved.filter((m) => m !== move);
      },
      () => {
        // Every move that still waited is lost with this one, so the holder before the first of them is right.
        const first = this.#moved.find((m) => m.stationId === stationId);
        if (!first) return;
        this.#moved = this.#moved.filter((m) => m.stationId !== stationId);
        if (first.before) this.claims.set(stationId, first.before);
        else this.claims.delete(stationId);
        this.#saveHolders();
      },
    );
  }

  /** Scoring goes on when the machine folder cannot be written; only the memory of who held a station is lost. */
  #saveHolders(): void {
    try {
      this.d.holders?.save(Object.fromEntries([...this.claims].map(([stationId, c]) => [stationId, c.device])));
    } catch (err) {
      console.error(`The scorer stations were not saved: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Who holds a station, from one device's view. A read never claims. */
  claimOf(stationId: string, device?: string, actor?: Actor): 'mine' | 'other' | 'free' {
    if (actor && this.crew?.isPlace(stationId)) return this.crew.standsAt(actor, stationId) ? 'mine' : 'other';
    const h = this.claims.get(stationId);
    if (!h || this.d.now().getTime() - h.seenAt >= CLAIM_LIVE_MS) return 'free';
    return h.device === device ? 'mine' : 'other';
  }

  /** A station's claim for the console: held, another tablet waiting, and what its tablet holds. */
  claimView(stationId: string): { claimed: boolean; contested: boolean; queued: number | null; held: number | null } {
    const t = this.d.now().getTime();
    const h = this.claims.get(stationId);
    const claimed = Boolean(h && t - h.seenAt < CLAIM_LIVE_MS);
    const lastRefused = this.contested.get(stationId);
    const contested = claimed && lastRefused !== undefined && t - lastRefused < CLAIM_LIVE_MS;
    const r = this.reports.get(stationId);
    const fresh = r && t - r.at <= PRESENCE_WINDOW_MS ? r : null;
    return { claimed, contested, queued: fresh ? fresh.queued : null, held: fresh ? fresh.held : null };
  }

  /** Forgets who held a station: its tablet left the crew. */
  dropClaim(stationId: string): void {
    this.claims.delete(stationId);
    this.presence.delete(stationId);
    this.#saveHolders();
  }

  /** Frees a scorer station, so the next tablet to send for it takes it. The desk or an Official. */
  releaseStation(actor: Actor, input: { stationId?: unknown }): CommandResult<{ released: boolean }> {
    if (!has(actor, 'desk', 'official')) return refuse(says('auth.needRole'), 403);
    if (typeof input.stationId !== 'string' || input.stationId === '') return refuse('Choose a station to free.', 422);
    const stationId = input.stationId;
    if (!this.stations().some((s) => s.stationId === stationId)) return refuse('That scorer station is not set up for this event.', 404);
    const label = this.#stationLabel(stationId);
    const h = this.claims.get(stationId);
    const live = Boolean(h && this.d.now().getTime() - h.seenAt < CLAIM_LIVE_MS);
    this.claims.delete(stationId);
    this.contested.delete(stationId);
    this.#saveHolders();
    if (!live) return { ok: true, events: [], body: { released: false }, says: `No tablet holds the ${label} station.` };
    const byRole = byOf(actor, ['official', 'desk']);
    const released = this.writeDesk('desk.config.changed', { section: 'scorerStation', byRole, stationId, action: 'released' }, byRole);
    this.#backIfLost(stationId, h);
    return {
      ok: true,
      events: [released],
      body: { released: true },
      says: `The ${label} station is free. The next tablet to send for it takes it.`,
    };
  }

  /**
   * One station's end-of-match breakdown. Durable delivery: the tablet keeps
   * every entry with a per-station sequence number until acknowledged; the
   * core drops anything at or below the highest number it already logged.
   */
  scoreEntry(
    actor: Actor,
    input: { matchKey?: unknown; stationId?: unknown; device?: unknown; seq?: unknown; values?: unknown; enteredAt?: unknown; startedAt?: unknown; final?: unknown; seenRev?: unknown; returns?: unknown },
  ): CommandResult<{ duplicate: boolean; rev: number }> {
    if (!has(actor, 'scorer', 'referee')) return refuse(says('auth.needRole'), 403);
    const gate = this.#scoringGate();
    if (gate) return withCode(gate, 'notScoring');
    const station = this.stations().find((s) => s.stationId === input.stationId);
    if (!station) return refuse('That scorer station is not set up for this event.', 404, undefined, 'unknownStation');
    const noPlace = this.placeRefusal(actor, station.stationId, this.#match(input.matchKey) ?? undefined);
    if (noPlace) return noPlace;
    const device = typeof input.device === 'string' && /^[A-Za-z0-9_-]{4,40}$/.test(input.device) ? input.device : null;
    const seq = typeof input.seq === 'number' && Number.isInteger(input.seq) && input.seq > 0 ? input.seq : null;
    if (!device || !seq) return refuse('The entry is missing its tablet id or sequence number. Reload the scorer page.', 422, undefined, 'badEntry');
    // A duplicate is already logged, so it answers 200 even from a tablet that no longer holds the station.
    const from = seqKey(station.stationId, device);
    const seen = this.state.scoring.stationSeq[from] ?? 0;
    if (seq <= seen) return { ok: true, events: [], body: { duplicate: true, rev: this.state.scoring.entries[String(input.matchKey)]?.[station.stationId]?.rev ?? 0 } };
    // Stale: refused here before, or made before the tablet saw what another one sent. Counts, never clocks: a tablet's clock may be wrong.
    const newest = this.state.scoring.entries[String(input.matchKey)]?.[station.stationId];
    const passed = typeof input.seenRev === 'number' && newest?.device !== undefined && newest.device !== device && input.seenRev < newest.rev;
    const stale = passed || seq <= (this.#refused.get(from) ?? 0);
    const c = this.#taken(actor, station.stationId) ?? (stale ? refuse(says('aio.staleEntry').replace('{station}', this.#stationLabel(station.stationId)), 409, undefined, 'staleEntry') : null);
    if (c) {
      this.#refused.set(from, Math.max(seq, this.#refused.get(from) ?? 0));
      return c;
    }
    // The holder is here, whatever its entry gets. Another tablet takes the station below, only with an entry that is saved.
    if (this.#holds(actor, station.stationId)) {
      this.#claim(actor, station.stationId);
      this.presence.set(station.stationId, this.d.now().getTime());
    }
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404, undefined, 'unknownMatch');
    if (!this.stations(record.match.matchKey).some((s) => s.stationId === station.stationId)) return refuse('That scorer station is not set up for this event.', 404, undefined, 'unknownStation');
    // Under review a station can still send: one marked lost that came back, or a corrected entry. The commit waits for its final.
    if (record.state !== 'running' && record.state !== 'scoring' && record.state !== 'underReview') {
      return refuse(`${matchName(record.match)} is ${STATE_WORDS[record.state]}, so scorer entries are closed. Tell the head referee.`, 409, undefined, 'entriesClosed');
    }
    // An entry made during an earlier run of this match never lands in a replay.
    if (typeof input.startedAt === 'string' && input.startedAt !== '' && record.startedAt !== null && input.startedAt !== record.startedAt) {
      return refuse(`This entry is from an earlier run of ${matchName(record.match)}. Enter it again for this run.`, 409, undefined, 'earlierRun');
    }
    const values = input.values;
    if (!values || typeof values !== 'object' || Array.isArray(values)) return refuse('The entry has no values.', 422, undefined, 'badEntry');
    const problems = entryProblems(this.pack()!, station, record.match.sides, values as Record<string, unknown>);
    if (problems.length > 0) return refuse('The entry was not saved.', 422, problems, 'badEntry');
    const over = this.#overLimit(record, station.stationId, values as Record<string, unknown>);
    if (over) return over;
    const rev = (this.state.scoring.entries[record.match.matchKey]?.[station.stationId]?.rev ?? 0) + 1;
    const enteredAt = typeof input.enteredAt === 'string' && !Number.isNaN(Date.parse(input.enteredAt)) ? input.enteredAt : this.nowIso();
    // Send final: this station is done. With no values it says zero is the answer. A final made before the
    // last send back answers the earlier check, so it lands as a working entry and the tablet asks again.
    const final = input.final === true && !(typeof input.returns === 'number' && input.returns < (this.state.scoring.returns?.[record.match.matchKey] ?? 0));
    const pack: StationPack = { stationId: station.stationId, device, seq, flat: values as StationPack['flat'], enteredAt, ...(final ? { final: true as const } : {}) };
    const by = `scorer:${station.stationId}`;
    const ev = this.#write('score.scorer.committed', { matchKey: record.match.matchKey, side: station.side, scorerRole: by, rev, pack }, { visibility: 'private', by, matchKey: record.match.matchKey });
    const before = this.claims.get(station.stationId);
    if (actor.device !== undefined && before?.device !== actor.device) this.#backIfLost(station.stationId, before);
    this.#claim(actor, station.stationId);
    this.presence.set(station.stationId, this.d.now().getTime());
    return { ok: true, events: [ev, ...this.#proposeGoalFirst(record.match.matchKey), ...this.#crewChanged(record.match.matchKey), ...this.#reviewWhenReady(record.match.matchKey)], body: { duplicate: false, rev } };
  }

  /** The refusal when new values give a side more of something than the season allows, or null. At an event with a crew only. */
  #overLimit(record: MatchRecord, stationId: string, values: Record<string, unknown>): CommandResult<never> | null {
    if (!this.crew?.fieldOf(record)) return null;
    const { [stationId]: _own, ...others } = this.state.scoring.entries[record.match.matchKey] ?? {};
    const over = overLimit(crewLimits(this.pack()?.packId), others, values);
    return over && crewNo('sideLimit', { side: this.sideWord(over.side), count: over.count });
  }

  /** A score that is with the desk goes back when something in it changed. */
  #crewChanged(matchKey: string): AnyEnvelope[] {
    return this.crew?.changed(matchKey) ?? [];
  }

  /** True for a match whose score goes through the head referee's Submit. Practice keeps the way without it. */
  #crewDecides(record: MatchRecord): boolean {
    return !this.#practice(record) && this.crew?.fieldOf(record) != null;
  }

  // -------------------------------------------------------------------------
  // Head referee review and commit
  // -------------------------------------------------------------------------

  /** Everything the head referee panel shows for one match. */
  reviewView(
    matchKey: string,
  ): (MergedEntries & { blockers: string[]; totals: Record<string, number>; record: MatchRecord; practice: boolean; noShows: Array<{ side: string; team: string; counts: NoShowCount }>; dqLoses: { sides: string[] } | null; tiebreak: { winner: string; criterion: string } | null; dqMarks: string[]; foulsChecked: { byRole: string; at: string } | null }) | null {
    const record = this.#match(matchKey);
    const pack = this.pack();
    if (!record || !pack) return null;
    // A committed match asks nothing more: its score is on record, or only waits to be saved again.
    const closed = record.state === 'committed' || record.state === 'posted';
    const entries = this.state.scoring.entries[matchKey] ?? {};
    const merged = mergeEntries(pack, record.match.sides, this.stations(matchKey), this.crew?.withFouls(record, entries) ?? entries, this.state.scoring.lost[matchKey] ?? {}, closed);
    const commit = buildCommit(pack, record.match.sides, merged.breakdown, { headToHead: this.headToHead(), tier: this.settings()?.eventTier ?? 'standard' });
    // In practice a station with no entry, or one that never sent final, counts as it stands; station differences still block.
    const practice = this.#practice(record);
    const blockers = isFunMatch(record.match) ? [] : commitBlockers(practice ? { ...merged, missing: [], notFinal: [] } : merged, (id) => this.#stationLabel(id));
    // No-shows the admin marked on Schedule, so the head referee sees them before committing.
    const played = sidesPlayed(record.match.sides, this.state.scoring.results[matchKey]);
    const noShows = played.flatMap((s) => (s.noShows ?? []).map((n) => ({ side: s.id, team: n.team, counts: n.counts })));
    // Where a disqualified team's alliance loses the playoff match: the sides a no-show already costs it. Null elsewhere.
    const bracket = this.state.playoffs?.bracket;
    const noShowDq = noShowCommit(played).dq;
    const dqLoses = bracket?.dqLosesForAlliance && bracket.matchSeries[matchKey] ? { sides: record.match.sides.filter((s) => s.teams.some((t) => noShowDq.includes(t))).map((s) => s.id) } : null;
    // How a tied playoff match would be decided if it were committed as it stands with no disqualification.
    const outcome = this.#outcomeOf(matchKey, commit);
    const tiebreak = outcome?.reason === 'tiebreak' && outcome.winner !== null ? { winner: outcome.winner, criterion: outcome.criterion ?? '' } : null;
    return { ...merged, blockers, totals: Object.fromEntries(commit.sides.map((s) => [s.id, s.score])), record, practice, noShows, dqLoses, tiebreak, dqMarks: this.#dqMarks(record), foulsChecked: this.state.scoring.foulsChecked?.[matchKey] ?? null };
  }

  /** True when a commit stopped partway: the match reads committed, but no score is saved for it. Committing it again finishes it. */
  commitUnfinished(matchKey: string): boolean {
    const record = this.#match(matchKey);
    return this.state.mode.fieldMode === 'allInOne' && (record?.state === 'committed' || record?.state === 'posted') && !this.state.scoring.results[matchKey];
  }

  /**
   * True when committing this match again would finish a commit or correction that stopped partway: its score, the
   * rankings, or the bracket is missing. Of the posted matches, only the one saved last is offered.
   */
  commitAgain(matchKey: string): boolean {
    const record = this.#match(matchKey);
    if (this.commitUnfinished(matchKey)) return true;
    if (this.state.mode.fieldMode !== 'allInOne' || !record) return false;
    if (record.state !== 'committed' && !(record.state === 'posted' && this.#savedLast(record))) return false;
    return this.#commitBehind(record);
  }

  /** True when no match of the same level had its result saved, or corrected, after this one. */
  #savedLast(record: MatchRecord): boolean {
    const { results } = this.state.scoring;
    const own = results[record.match.matchKey];
    if (!own) return false;
    return !Object.entries(results).some(([k, x]) => x.eventId > own.eventId && this.#match(k)?.match.level === record.match.level);
  }

  /** Side totals of an open match from its merged scorer entries, for the live score. Null when it is not open or the engine may not score. */
  liveTotals(matchKey: string): LiveSides | null {
    if (this.#scoringGate()) return null;
    const record = this.#match(matchKey);
    // Committed and not posted: what the screens still show as live is the result, also after a correction.
    const pack = this.pack();
    const counter = pack && pieceCounter(pack);
    const pieces = (b: MatchBreakdown, side: string) => (counter ? { pieces: piecesOf(counter, b, side) } : {});
    if (record?.state === 'committed') {
      const result = this.state.scoring.results[record.match.matchKey];
      const zero = result ? zeroedSides(this.state.playoffs, matchKey, result) : [];
      return result?.sides.map((s) => (zero.includes(s.id) ? { id: s.id, score: 0, ...(counter ? { pieces: 0 } : {}) } : { id: s.id, score: s.score, ...pieces(result.breakdown, s.id) })) ?? null;
    }
    if (!record || (record.state !== 'running' && record.state !== 'scoring' && record.state !== 'underReview')) return null;
    const view = this.reviewView(matchKey);
    if (!view) return null;
    return record.match.sides.map((s) => ({ id: s.id, score: view.totals[s.id] ?? 0, ...pieces(view.breakdown, s.id) }));
  }

  // -------------------------------------------------------------------------
  // Goals that take turns (the pack's `goalShifts`)
  // -------------------------------------------------------------------------

  /** When a match started, in ms by the clock as it is now, also after somebody set it. */
  startMs(startedAt: string): number {
    return this.d.startMs?.(startedAt) ?? Date.parse(startedAt);
  }

  /** Seconds since a running match started. */
  #elapsed(record: MatchRecord): number {
    return record.startedAt ? (this.d.now().getTime() - this.startMs(record.startedAt)) / 1000 : 0;
  }

  /**
   * What the AUTO counts say about whose goal is active first: a side, null when they are level, or undefined when they
   * say nothing yet. Both sides must have sent a count, and nobody may disagree about one: a count nobody made is no answer.
   */
  #goalFirstByCount(record: MatchRecord, pack: SeasonPack): string | null | undefined {
    const rule = pack.goalShifts;
    if (!rule?.countField || record.match.sides.length !== 2) return undefined;
    const view = this.reviewView(record.match.matchKey);
    if (!view) return undefined;
    const paths = record.match.sides.map((s) => `s.${s.id}.${rule.countField}`);
    if (paths.some((p) => view.flat[p] === undefined) || view.differences.some((x) => paths.includes(x.path) && !x.settled)) return undefined;
    const [a, b] = paths.map((p) => Number(view.flat[p]));
    if (a === b) return null;
    const most = a! > b! ? 0 : 1;
    return record.match.sides[rule.inactiveFirst === 'most' ? 1 - most : most]!.id;
  }

  /**
   * Lets the AUTO counts say whose goal is active first. They count from the end of AUTO, and a change in them moves
   * the answer until the first shift starts: from then on a known answer stays until a person changes it. It never
   * touches a score, and a failed write never refuses the entry before it.
   */
  #proposeGoalFirst(matchKey: string): AnyEnvelope[] {
    try {
      const record = this.#match(matchKey);
      const pack = this.pack();
      const rule = pack?.goalShifts;
      if (!record || !pack || !rule || record.state !== 'running' || !record.startedAt || (record.goalFirst && record.goalFirst.by !== 'count')) return [];
      const t = this.#elapsed(record);
      const shifts = pack.periods.filter((p) => rule.periods.includes(p.id));
      const from = robotPhaseTimes(pack).autoEndSec ?? 0;
      if (t < from || t >= Math.max(...shifts.map((p) => p.endSec))) return [];
      if (record.goalFirst && t >= Math.min(...shifts.map((p) => p.startSec))) return [];
      const first = this.#goalFirstByCount(record, pack);
      if (first === undefined || first === (record.goalFirst?.side ?? null)) return [];
      return [this.#write('desk.match.goalFirst', { matchKey, startedAt: record.startedAt, first, by: 'count', byRole: 'core' }, { visibility: 'public', by: 'core', matchKey, confidence: 'derived' })];
    } catch (err) {
      console.error(`Whose goal is active first in ${matchKey} was not saved: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /**
   * A person says whose goal is active first in the running match: the head referee, or a scorer until the head referee
   * has said it. `startedAt` is the run the tablet showed, so an answer that waited never lands in a replay.
   */
  setGoalFirst(actor: Actor, input: { matchKey?: unknown; startedAt?: unknown; first?: unknown }): CommandResult {
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const goal = this.pack()?.goalShifts?.goal;
    if (!goal) return refuse('The goals of this season do not take turns.');
    const crewed = this.crew?.fieldOf(record) != null;
    const refused = has(actor, 'official', 'desk') ? (crewed ? this.crew!.headRefusal(actor, record.match.fieldId) : null) : has(actor, 'scorer') ? null : refuse(says('auth.needRole'), 403);
    if (refused) return refused;
    const by = has(actor, 'official', 'desk') ? 'referee' : 'scorer';
    if (by === 'scorer' && crewed && !this.stations(record.match.matchKey).some((s) => this.#holds(actor, s.stationId))) return crewNo('noPlace');
    if (record.state !== 'running') return refuse(`${matchName(record.match)} is not running, so its ${goal} order is closed.`);
    if (input.startedAt !== record.startedAt) return refuse(`This is from an earlier run of ${matchName(record.match)}.`, 409, undefined, 'earlierRun');
    if (!record.match.sides.some((s) => s.id === input.first)) return refuse('Pick RED or BLUE.', 422);
    if (by === 'scorer' && record.goalFirst?.by === 'referee') return record.goalFirst.side === input.first ? { ok: true, events: [] } : refuse(`The head referee set the ${goal} order. Ask the head referee to change it.`, 409, undefined, 'headSetIt');
    if (record.goalFirst?.side === input.first && record.goalFirst?.by === by) return { ok: true, events: [] };
    const byRole = byOf(actor, by === 'referee' ? ['official', 'desk'] : ['scorer']);
    return { ok: true, events: [this.#write('desk.match.goalFirst', { matchKey: record.match.matchKey, startedAt: record.startedAt!, first: input.first as string, by, byRole }, { visibility: 'public', by: byRole, matchKey: record.match.matchKey })] };
  }

  /** Writes the public live score: side totals and game pieces only, never a breakdown, a station, or a tablet. */
  writeLiveScore(matchKey: string, sides: LiveSides): AnyEnvelope {
    const record = this.#match(matchKey);
    const started = record?.state === 'running' && record.startedAt ? this.startMs(record.startedAt) : NaN;
    const clock = Number.isFinite(started) ? Math.max(0, Math.floor((this.d.now().getTime() - started) / 1000)) : undefined;
    return this.#write('score.realtime', { matchKey, sides }, { visibility: 'public', by: 'core', matchKey, confidence: 'derived', ...(clock !== undefined ? { matchClock: clock } : {}) });
  }

  #reviewer(actor: Actor): string | null {
    if (has(actor, 'official')) return 'official';
    if (has(actor, 'desk')) return 'desk';
    return null;
  }

  /**
   * Starts the head referee's review once every station sent final or is marked lost, so the screens stop saying
   * scorers are entering. What came before it is already saved, so a failed write here never refuses that: the
   * match waits in scoring, and the commit starts the review.
   */
  #reviewWhenReady(matchKey: string): AnyEnvelope[] {
    if (this.#match(matchKey)?.state !== 'scoring') return [];
    const view = this.reviewView(matchKey);
    if (!view || view.missing.length > 0 || view.notFinal.length > 0) return [];
    try {
      return [this.#write('score.review.started', { matchKey, reviewerRole: 'core' }, { visibility: 'public', by: 'core', matchKey })];
    } catch (err) {
      console.error(`The review of ${matchKey} was not started: ${err instanceof Error ? err.message : String(err)}`);
      return [];
    }
  }

  /** Why part of the review is closed for this match, or null when it is open. `what` starts the reason, such as "A station can be marked lost". */
  #reviewClosed(record: MatchRecord, what: string): string | null {
    const name = matchName(record.match);
    if (record.state === 'scoring' || record.state === 'underReview') return null;
    if (record.state === 'running') return `${name} is still running. ${what} after the match ends.`;
    if (record.state === 'committed' || record.state === 'posted') return `${name} is ${STATE_WORDS[record.state]}. A committed score changes only through a correction.`;
    if (record.state === 'aborted') return `${name} is stopped. ${what} once it is set to score what was played.`;
    return `${name} is ${STATE_WORDS[record.state]}. ${what} after it is played.`;
  }

  /** The teams marked for disqualification that are in this match. */
  #dqMarks(record: MatchRecord): string[] {
    const inMatch = new Set(record.match.sides.flatMap((s) => s.teams));
    return (this.state.scoring.dqMarks?.[record.match.matchKey] ?? []).filter((t) => inMatch.has(t));
  }

  /** Marks a team for disqualification, or takes the mark back. Private until the commit, from either screen. */
  markDisqualified(actor: Actor, input: { matchKey?: unknown; team?: unknown; marked?: unknown }): CommandResult {
    const role = this.#reviewer(actor);
    if (!role) return refuse('Review needs the desk or an Official. Sign in with the admin code.', 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const matchKey = record.match.matchKey;
    // A commit that stopped before it saved a score still takes marks: committing again uses them.
    // With a crew the head referee's Submit has the marks, so a change needs a new one.
    const why = this.commitUnfinished(matchKey) && !this.#crewDecides(record) ? null : this.#reviewClosed(record, 'A team can be disqualified');
    if (why) return refuse(why);
    if (typeof input.team !== 'string' || !record.match.sides.some((s) => s.teams.includes(input.team as string))) return refuse(`That team is not in ${matchName(record.match)}.`, 422);
    const marked = input.marked !== false;
    if (marked && isFunMatch(record.match)) return refuse(NO_FUN_PENALTY);
    if (this.#dqMarks(record).includes(input.team) === marked) return { ok: true, events: [] };
    return { ok: true, events: [this.#write('desk.score.dqMarked', { matchKey, team: input.team, marked, byRole: role }, { visibility: 'private', by: role, matchKey }), ...this.#crewChanged(matchKey)] };
  }

  /** The head referee says the fouls are checked, or takes it back. The desk's commit asks when they are not. */
  checkFouls(actor: Actor, input: { matchKey?: unknown; checked?: unknown }): CommandResult {
    const role = this.#reviewer(actor);
    if (!role) return refuse('Review needs the desk or an Official. Sign in with the admin code.', 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    if (this.crew?.fieldOf(record)) return crewNo('oldWay');
    // A fun match asks for no check, so the press does nothing.
    if (isFunMatch(record.match)) return { ok: true, events: [] };
    const why = this.#reviewClosed(record, 'Fouls can be marked as checked');
    if (why) return refuse(why);
    const matchKey = record.match.matchKey;
    const checked = input.checked !== false;
    if ((this.state.scoring.foulsChecked?.[matchKey] !== undefined) === checked) return { ok: true, events: [] };
    return { ok: true, events: [this.#write('desk.score.foulsChecked', { matchKey, checked, byRole: role }, { visibility: 'private', by: role, matchKey })] };
  }

  startReview(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    const role = this.#reviewer(actor);
    if (!role) return refuse('Review needs the desk or an Official. Sign in with the admin code.', 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    // It started on its own when the last station sent final.
    if (record.state === 'underReview') return { ok: true, events: [] };
    const why = this.#canMove(record, 'beginReview');
    if (why) return refuse(why);
    return { ok: true, events: [this.#write('score.review.started', { matchKey: record.match.matchKey, reviewerRole: role }, { visibility: 'public', by: role, matchKey: record.match.matchKey })] };
  }

  /**
   * The head referee sets values on the panel, with a reason. A null value clears an earlier adjustment.
   * While the match runs, only the head referee's own values (fouls) are open.
   * `add` changes a foul count by a number, so the same foul added on two panels at once counts twice. Each has the
   * tap's own id in `tap`: one sent again, because its answer was lost, counts once.
   * `saw` is what each station had sent for these values on the screen that set them (by path, then station): a
   * screen that has not drawn a scorer's newer value yet never overrides it. For a dropped value it also has the head referee's own.
   */
  adjust(actor: Actor, input: { matchKey?: unknown; values?: unknown; add?: unknown; tap?: unknown; saw?: unknown; reason?: unknown }): CommandResult {
    const role = this.#reviewer(actor);
    if (!role) return refuse('Review needs the desk or an Official. Sign in with the admin code.', 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const prev = this.state.scoring.entries[record.match.matchKey]?.[HEAD_REFEREE_STATION];
    const tap = typeof input.tap === 'string' && /^[A-Za-z0-9_-]{8,40}$/.test(input.tap) ? input.tap : null;
    if (tap && prev?.taps?.includes(tap)) return { ok: true, events: [] };
    const closed = this.#reviewClosed(record, 'Values other than fouls can change');
    if (closed && record.state !== 'running') return refuse(closed);
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 3 || reason.length > 200) return refuse('Type a reason for the change (3 to 200 characters).', 422);
    const paths = allPaths(this.pack()!, record.match.sides);
    const own = (k: string) => paths.get(k)?.field.entry === 'headReferee';
    // With a crew every foul is its own line, or its own count.
    if (this.crew?.fieldOf(record) && [input.values, input.add].some((v) => v && typeof v === 'object' && Object.keys(v).some(own))) return crewNo('oldWay');
    // Zero and not set are the same foul count.
    const zero = flattenBreakdown(emptyBreakdown(this.pack()!, record.match.sides));
    let values = input.values;
    if (input.add !== undefined) {
      const add = Object.entries((input.add ?? {}) as Record<string, unknown>);
      if (!tap || add.length === 0 || !add.every(([k, by]) => Number.isInteger(by) && own(k) && paths.get(k)!.field.kind === 'count')) return refuse('That foul change is not readable. Reload the head referee page.', 422);
      values = Object.fromEntries(add.map(([k, by]) => [k, Math.max(paths.get(k)!.field.min ?? 0, Number(prev?.flat?.[k] ?? zero[k] ?? 0) + (by as number))]));
    }
    if (!values || typeof values !== 'object' || Array.isArray(values)) return refuse('The change has no values.', 422);
    const set: Record<string, unknown> = {};
    const cleared: string[] = [];
    for (const [k, v] of Object.entries(values)) (v === null ? cleared.push(k) : (set[k] = v));
    const problems = entryProblems(this.pack()!, { stationId: HEAD_REFEREE_STATION, side: FIELD_STATION_SIDE, fields: [] }, record.match.sides, set);
    if (problems.length > 0) return refuse('The change was not saved.', 422, problems);
    if (closed && !Object.keys(values).every(own)) return refuse(closed);
    if (input.saw && typeof input.saw === 'object') {
      const saw = input.saw as Record<string, Record<string, unknown>>;
      const entries = this.state.scoring.entries[record.match.matchKey] ?? {};
      const names = (list: string[]) => list.map((k) => paths.get(k)?.label ?? k).join(', ');
      const newer = newerThanSeen(set, saw, entries);
      if (newer.length > 0) return refuse(says('aio.newerValue').replace('{what}', names(newer)), 409, undefined, 'newerValue');
      const unseen = droppedUnseen(cleared, saw, entries);
      if (unseen.length > 0) return refuse(says('aio.dropChanged').replace('{what}', names(unseen)), 409, undefined, 'newerValue');
    }
    const flat: Record<string, unknown> = { ...(prev?.flat ?? {}), ...set };
    for (const k of cleared) delete flat[k];
    const over = this.#overLimit(record, HEAD_REFEREE_STATION, flat);
    if (over) return over;
    const rev = (prev?.rev ?? 0) + 1;
    const foulsChanged = Object.keys(values).some((k) => own(k) && JSON.stringify(flat[k] ?? zero[k]) !== JSON.stringify(prev?.flat?.[k] ?? zero[k]));
    const pack = { stationId: HEAD_REFEREE_STATION, device: 'panel', seq: rev, flat, enteredAt: this.nowIso(), reason, set: Object.keys(set), ...(foulsChanged ? { foulsChanged: true } : {}), ...(tap || prev?.taps ? { taps: [...(prev?.taps ?? []), ...(tap ? [tap] : [])].slice(-TAPS_KEPT) } : {}) };
    const ev = this.#write('score.scorer.committed', { matchKey: record.match.matchKey, side: FIELD_STATION_SIDE, scorerRole: HEAD_REFEREE_STATION, rev, pack }, { visibility: 'private', by: role, matchKey: record.match.matchKey });
    return { ok: true, events: [ev, ...this.#proposeGoalFirst(record.match.matchKey), ...this.#crewChanged(record.match.matchKey)] };
  }

  markStationLost(actor: Actor, input: { matchKey?: unknown; stationId?: unknown; reason?: unknown }): CommandResult {
    const role = this.#reviewer(actor);
    if (!role) return refuse('Review needs the desk or an Official. Sign in with the admin code.', 403);
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const station = this.stations(record.match.matchKey).find((s) => s.stationId === input.stationId);
    if (!station) return refuse('That scorer station is not set up for this event.', 404);
    const why = this.#reviewClosed(record, 'A station can be marked lost');
    if (why) return refuse(why);
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 3 || reason.length > 200) return refuse('Type why the station is lost (3 to 200 characters).', 422);
    const sent = this.reviewView(record.match.matchKey)?.entered.find((s) => s.stationId === station.stationId);
    const part = sent ? ` ${lostPartWords(sent)}` : '';
    const ev = this.#write('desk.score.stationLost', { matchKey: record.match.matchKey, stationId: input.stationId, reason, byRole: role }, { visibility: 'private', by: role, matchKey: record.match.matchKey });
    return { ok: true, events: [ev, ...this.#crewChanged(record.match.matchKey), ...this.#reviewWhenReady(record.match.matchKey)], says: `${this.#stationLabel(String(input.stationId))} is marked lost for ${matchName(record.match)}.${part}` };
  }

  /**
   * Sends a match back to its scorers, with what to check: the scorer tablets
   * show the reason. A match waiting for its scorers goes under review first, as in commit().
   */
  returnToScorers(actor: Actor, input: { matchKey?: unknown; reason?: unknown }): CommandResult {
    const role = this.#reviewer(actor);
    if (!role) return refuse('Review needs the desk or an Official. Sign in with the admin code.', 403);
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const why = record.state === 'scoring' ? null : this.#canMove(record, 'return');
    if (why) return refuse(why);
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length > 200) return refuse('Keep the reason to 200 characters.', 422);
    // Pressed twice: it went back already, and no scorer sent a final since. A new reason still goes to the scorers.
    const key = record.match.matchKey;
    const back = this.state.scoring.returned?.[key];
    if (record.state === 'scoring' && back !== undefined && (reason === '' || reason === back) && !Object.values(this.state.scoring.entries[key] ?? {}).some((e) => e.final)) {
      return { ok: true, events: [], says: `${matchName(record.match)} is with the scorers.` };
    }
    const started = record.state === 'scoring' ? this.startReview(actor, { matchKey: record.match.matchKey }) : null;
    if (started && !started.ok) return started;
    return {
      ok: true,
      events: [
        ...(started?.events ?? []),
        this.#write(
          'score.review.decided',
          { matchKey: record.match.matchKey, decision: 'returned', reviewerRole: role, ...(reason ? { reason } : {}) },
          { visibility: 'public', by: role, matchKey: record.match.matchKey },
        ),
      ],
      says: `${matchName(record.match)} went back to the scorers.`,
    };
  }

  #parseDq(record: MatchRecord, dq: unknown): { teams: string[] } | { problems: string[] } {
    if (dq === undefined || dq === null) return { teams: [] };
    if (!Array.isArray(dq)) return { problems: ['Disqualified teams are a list of team numbers.'] };
    if (dq.length > 0 && isFunMatch(record.match)) return { problems: [NO_FUN_PENALTY] };
    const inMatch = new Set(record.match.sides.flatMap((s) => s.teams));
    const bad = dq.filter((t) => typeof t !== 'string' || !inMatch.has(t));
    return bad.length > 0 ? { problems: [`Teams ${bad.map(String).join(', ')} are not in ${matchName(record.match)}.`] } : { teams: [...new Set(dq as string[])] };
  }

  /** The outcome to write with a playoff match that a disqualification or a tiebreaker, not the score, decided. */
  #outcomeOf(matchKey: string, c: ReturnType<typeof buildCommit>, tiebreakers = this.pack()?.playoffTiebreakers): ReturnType<typeof playoffOutcome> {
    const sides = c.sides.map((s) => ({ ...s, disqualified: c.pack.dq[s.id] ?? [], surrogates: [], rankingPoints: {}, aggregates: c.pack.aggregates[s.id] ?? {} }));
    const decided = playoffOutcome(this.state.playoffs, matchKey, { sides, ...(c.result ? { result: c.result } : {}) }, tiebreakers);
    const record = this.#match(matchKey);
    return record && this.crew ? this.crew.outcome(record, c, decided) : decided;
  }

  #withCards(record: MatchRecord, c: ReturnType<typeof buildCommit>): ReturnType<typeof buildCommit> {
    return this.crew?.withCards(record, c) ?? c;
  }

  /** True for a tie an earlier version replayed although a tiebreaker decides it. The replay counts, so the tie stays one. */
  #replayedOldTie(record: MatchRecord, before: MatchResult): boolean {
    if (before.outcome) return false;
    const series = this.state.playoffs?.bracket.matchSeries ?? {};
    const { matchKey, number } = record.match;
    const replayed = Object.keys(series).some((k) => series[k]!.seriesId === series[matchKey]?.seriesId && (this.state.matches.byKey[k]?.match.number ?? 0) > number);
    return replayed && playoffOutcome(this.state.playoffs, matchKey, before, this.pack()?.playoffTiebreakers)?.reason === 'tiebreak';
  }

  /** True when a saved score has not reached the rankings (qualification) or the bracket (playoffs). */
  #commitBehind(record: MatchRecord): boolean {
    if (record.match.level === 'qualification') return this.#rankingsBehind();
    return this.state.playoffs?.bracket.matchSeries[record.match.matchKey] !== undefined && playoffWrites(this.state).length > 0;
  }

  /** True when the stored rankings leave out a saved result or a correction. */
  #rankingsBehind(): boolean {
    const counted = (rows: Standings['rows']) => JSON.stringify(rows.filter((r) => r.matchesCounted > 0).map((r) => [r.team, r.matchesCounted, r.wins, r.losses, r.ties, r.rankingScore, r.tiebreakers]));
    return counted(this.standings().rows) !== counted(this.state.rankings.standings?.rows ?? []);
  }

  rankingsBehind(): boolean {
    return this.#rankingsBehind();
  }

  /** Writes the rankings again when an earlier write of them failed; writes nothing when they are up to date. */
  catchUpRankings(): AnyEnvelope[] {
    return this.state.mode.fieldMode === 'allInOne' && this.#rankingsBehind() ? [this.#writeRankings()] : [];
  }

  /** Writes the rankings again when the team list has a team they leave out, or lost one they name. Before the first result there are none. */
  catchUpRankedTeams(): void {
    const stored = this.state.rankings.standings;
    if (this.state.mode.fieldMode !== 'allInOne' || !stored || !this.pack()) return;
    const teams = (rows: Standings['rows']) => rows.map((r) => r.team).sort().join();
    if (teams(this.standings().rows) !== teams(stored.rows)) this.#writeRankings();
  }

  /**
   * Approves and commits: the result becomes the event's record. Safe to
   * repeat: when a write failed partway, committing again writes only what is
   * missing. `screen` says where it was pressed: a commit from the desk is
   * the desk's, even with an Official signed in there, and asks first when the
   * fouls are not checked. One from the head referee panel counts as checked.
   * A `screen` also sends the disqualified teams (`dq`) and the scores
   * (`totals`) it showed, so what changed since is never committed unseen.
   * `viaCrew` as in postMatch.
   */
  commit(actor: Actor, input: { matchKey?: unknown; dq?: unknown; totals?: unknown; screen?: unknown; confirm?: unknown }, viaCrew = false): CommandResult {
    const fromDesk = input.screen === 'desk' || (input.screen !== 'headReferee' && !has(actor, 'official'));
    const role = fromDesk && has(actor, 'desk') ? 'desk' : this.#reviewer(actor);
    if (!role) return refuse('Commit needs the desk or an Official. Sign in with the admin code.', 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    if (!viaCrew && this.#crewDecides(record)) return crewNo('oldWay');
    if (record.endedAt !== undefined) return refuse(`${matchName(record.match)} is over already.`);
    const unfinished = this.commitUnfinished(record.match.matchKey);
    if (record.state !== 'scoring' && record.state !== 'underReview' && !unfinished) {
      if ((record.state === 'committed' || record.state === 'posted') && this.#commitBehind(record)) {
        const matchKey = record.match.matchKey;
        const events = [this.#write('match.committed', { matchKey }, { visibility: 'public', by: role, matchKey })];
        if (record.match.level === 'qualification') events.push(this.#writeRankings());
        return { ok: true, events, says: `${matchName(record.match)} was already committed. Its score is unchanged, and what depends on it is up to date.` };
      }
      return refuse(this.#reviewClosed(record, 'Its score can be committed')!);
    }
    const dq = this.#parseDq(record, input.dq);
    if ('problems' in dq) return refuse('The result was not committed.', 422, dq.problems);
    const marks = this.#dqMarks(record);
    const red = this.crew?.redTeams(record) ?? [];
    const unmarked = this.crew?.fieldOf(record) ? dq.teams.find((t) => !marks.includes(t) && !red.includes(t)) : undefined;
    if (unmarked !== undefined) return crewNo('noMark', { team: unmarked });
    if (input.screen !== undefined && [...marks].sort().join() !== [...dq.teams].sort().join()) return refuse(says('aio.dqChanged'));
    const view = this.reviewView(record.match.matchKey)!;
    if (view.blockers.length > 0) return refuse('The result cannot be committed yet.', 409, view.blockers);
    if (input.totals !== undefined && canonicalize(input.totals) !== canonicalize(view.totals)) return refuse(says('aio.scoreChanged'));
    const pack = this.pack()!;
    const matchKey = record.match.matchKey;
    // It asks, and never locks: one person at one computer can commit anyway. Practice counts for nothing, so it does not ask.
    if (fromDesk && !view.practice && !unfinished && !view.foulsChecked && input.confirm !== true) return refuse(says('aio.foulsNotChecked'), 409, undefined, 'confirm');
    this.d.beforeCommit?.(matchKey);
    const events: AnyEnvelope[] = [];
    if (record.state === 'scoring') events.push(this.#write('score.review.started', { matchKey, reviewerRole: role }, { visibility: 'public', by: role, matchKey }));
    const ns = noShowCommit(record.match.sides);
    const c = this.#withCards(record, buildCommit(pack, ns.sides, view.breakdown, { dq: [...new Set([...marks, ...dq.teams, ...ns.dq, ...red])], headToHead: this.headToHead(), tier: this.settings()!.eventTier }));
    if (!unfinished) events.push(this.#write('score.review.decided', { matchKey, decision: 'approved', reviewerRole: role }, { visibility: 'public', by: role, matchKey }));
    // A practice score is never the event's record.
    const official = !this.#practice(record);
    const decided = this.#outcomeOf(matchKey, c);
    // A side that nobody counted did not lose.
    const counted = !isFunMatch(record.match) || this.#everySideCounted(record);
    events.push(this.#write('score.final', { matchKey, official, sides: c.sides, ...(c.result && counted ? { result: c.result } : {}), ...(decided ? { outcome: decided } : {}), pack: c.pack }, { visibility: 'public', by: role, matchKey }));
    events.push(this.#write('match.committed', { matchKey }, { visibility: 'public', by: role, matchKey }));
    // Standings count qualification matches only, so nothing else may write rankings.
    if (record.match.level === 'qualification') events.push(this.#writeRankings());
    const scores = c.sides.map((x) => `${this.sideWord(x.id)} ${x.score}`).join(', ');
    const outcome = !counted ? ' A side has no numbers, so no winner is shown.' : decided ? ` ${outcomeWords({ outcome: decided }, (id) => this.sideWord(id))}.` : c.result ? (c.result.tie || c.result.winner === null ? ' Tie.' : ` ${this.sideWord(c.result.winner)} wins.`) : '';
    const name = matchName(record.match);
    const noShowWords = ns.dq.map((t) => ` Team ${t} is a no-show and counts as a zero.`).join('');
    return { ok: true, events, says: `${official ? `${name} is committed.` : `Final score for ${name}.`} ${scores}.${outcome}${noShowWords}` };
  }

  // -------------------------------------------------------------------------
  // Practice matches: no schedule, never ranked, never in results or exports
  // -------------------------------------------------------------------------

  /** True when a scorer sent a value of each side. */
  #everySideCounted(record: MatchRecord): boolean {
    const entries = Object.entries(this.state.scoring.entries[record.match.matchKey] ?? {}).filter(([id]) => id !== HEAD_REFEREE_STATION);
    return record.match.sides.every((s) => entries.some(([, e]) => Object.keys(e.flat ?? {}).some((path) => path.startsWith(`s.${s.id}.`) || path.startsWith(`r.${s.id}.`))));
  }

  #practice(record: MatchRecord): boolean {
    return isPracticeMatch(record.match);
  }

  fieldLabel(fieldId: string): string {
    return this.settings()?.fields.find((f) => f.fieldId === fieldId)?.label ?? `Field ${fieldId}`;
  }

  /** Why a field cannot take another match, or null. */
  #fieldBusy(fieldId: string, except?: string): string | null {
    const busyKey = this.state.matches.onField[fieldId];
    const busy = busyKey ? this.state.matches.byKey[busyKey] : undefined;
    if (!busy || busy.match.matchKey === except || !isInProgress(busy.state)) return null;
    // A match waiting for a replay does not hold the field: other matches load, and the replay loads when the field is free.
    if (busy.state === 'replayPending') return null;
    const name = matchName(busy.match);
    if (isFunMatch(busy.match)) return funDone(busy) ? null : `${name} is still on ${this.fieldLabel(fieldId)}. End it, then discard it first.`;
    if (this.#practice(busy)) return `${name} is still on ${this.fieldLabel(fieldId)}. Keep it, discard it, or run it again first.`;
    if (busy.state === 'aborted') return `${name} is stopped on this field. ${this.#deskDecidesReplays(busy) ? 'The desk' : this.#crewDecides(busy) ? 'The head referee' : 'An Official'} decides: replay, score what was played, or unload.`;
    if (busy.state === 'loaded') return `${name} is still loaded on this field. Unload it first.`;
    if (busy.state === 'running') return `${name} is still running on this field. Wait for it to end, or end it early.`;
    if (busy.state === 'scoring' || busy.state === 'underReview') {
      const view = this.reviewView(busy.match.matchKey);
      const open = view ? [...view.missing, ...view.notFinal].map((id) => this.#stationLabel(id)) : [];
      return `${name} is still ${STATE_WORDS[busy.state]} on this field. ${this.#crewDecides(busy) ? 'The head referee submits it, then the desk posts it.' : 'The head referee commits it first.'}${open.length > 0 ? ` Not sent final: ${open.join(', ')}.` : ''}`;
    }
    if (this.commitUnfinished(busy.match.matchKey)) return `${name} has no saved score. ${says('aio.commitUnfinished')}`;
    return `${name} is still ${STATE_WORDS[busy.state]} on this field. Post it first.`;
  }

  /** The sides and slots a practice match has, from the event's program profile (2 per side for FTC, 3 for FRC). */
  practiceShape(): { sides: Array<{ id: string; label: string }>; teamsPerSide: number } {
    const profile = this.profile();
    if (!profile) return { sides: [], teamsPerSide: 0 };
    const shape = shapeFromProfile(profile, (this.settings()?.tables ?? []).map((t) => t.tableId));
    return { sides: shape.sideIds.map((id) => ({ id, label: this.sideWord(id) })), teamsPerSide: shape.teamsPerSide };
  }

  /** Checks a practice request. Any slot may stay open; typed numbers need not be on the team list. */
  #planPractice(input: { fieldId?: unknown; sides?: unknown }, except?: string): CommandResult<never> | { fieldId: string; sides: Side[]; unlisted: string[] } {
    const s = this.settings()!;
    const fieldId = typeof input.fieldId === 'string' && input.fieldId ? input.fieldId : s.fields[0]?.fieldId;
    if (!fieldId || !s.fields.some((f) => f.fieldId === fieldId)) return refuse(`Field "${String(input.fieldId ?? '')}" is not in the event settings.`, 422);
    const busy = this.#fieldBusy(fieldId, except);
    if (busy) return refuse(busy);
    const shape = this.practiceShape();
    const profile = this.profile()!;
    const problems: string[] = [];
    const given = new Map<string, string[]>();
    const raw = input.sides === undefined || input.sides === null ? [] : input.sides;
    if (!Array.isArray(raw)) return refuse('The practice match was not loaded.', 422, ['The sides are a list of sides with their teams.']);
    for (const item of raw as unknown[]) {
      const side = item && typeof item === 'object' ? (item as { id?: unknown; teams?: unknown }) : {};
      const def = shape.sides.find((x) => x.id === side.id);
      if (!def) {
        problems.push(`"${String(side.id ?? '')}" is not a side here. Use ${shape.sides.map((x) => x.id).join(' or ')}.`);
        continue;
      }
      const teams = (Array.isArray(side.teams) ? side.teams : []).map((t) => (typeof t === 'string' || typeof t === 'number' ? String(t).trim() : '')).filter((t) => t !== '');
      if (teams.length > shape.teamsPerSide) problems.push(`${def.label} has ${teams.length} teams. A side holds at most ${shape.teamsPerSide}.`);
      given.set(def.id, teams);
    }
    const seen = new Set<string>();
    for (const t of [...given.values()].flat()) {
      const why = teamNumberProblem(t, profile);
      if (why) problems.push(why);
      else if (seen.has(t)) problems.push(`Team ${t} is in two slots.`);
      seen.add(t);
    }
    if (problems.length > 0) return refuse('The practice match was not loaded.', 422, [...new Set(problems)]);
    const known = new Set(this.state.teams.order);
    return { fieldId, sides: shape.sides.map((x) => ({ id: x.id, teams: given.get(x.id) ?? [] })), unlisted: [...seen].filter((t) => !known.has(t)) };
  }

  #writePractice(actor: Actor, plan: { fieldId: string; sides: Side[]; unlisted: string[] }, repeatOf: string | null, fun?: FunLabel): AnyEnvelope[] {
    let number = (this.state.practice?.lastNumber ?? 0) + 1;
    while (this.state.matches.byKey[formatMatchKey({ level: 'practice', number })]) number += 1;
    const matchKey = formatMatchKey({ level: 'practice', number });
    const byRole = byOf(actor, ['desk']);
    return [
      this.#write('match.scheduled', { matchKey, level: 'practice', number, fieldId: plan.fieldId, scheduledStart: this.nowIso(), sides: plan.sides, ...(fun ? { fun } : {}) }, { visibility: 'public', by: 'desk', matchKey }),
      this.#write('desk.practice.opened', { matchKey, byRole, unlisted: plan.unlisted, repeatOf }, { visibility: 'private', by: byRole, matchKey }),
      this.#write('match.loaded', { matchKey, fieldId: plan.fieldId, sides: plan.sides, isReplay: false }, { visibility: 'public', by: 'desk', matchKey }),
    ];
  }

  /** The fun match that is done on a field leaves it for the next match. */
  #clearFun(actor: Actor, fieldId: string, cancel = false): AnyEnvelope[] {
    const record = this.#leavingFun(fieldId, cancel);
    return record ? this.#closePractice(actor, record, 'discarded') : [];
  }

  /** The fun match on this field that makes room: one that is over, or with `cancel` any that does not run. */
  #leavingFun(fieldId: string, cancel: boolean): MatchRecord | null {
    const record = this.#match(this.state.matches.onField[fieldId]);
    return record && isFunMatch(record.match) && (funDone(record) || (cancel && record.state !== 'running')) ? record : null;
  }

  /** The fun match that holds up the alliance selection, on any field. One that is over does not, nor with `cancel` one that does not run. */
  funInTheWay(cancel: boolean): MatchRecord | null {
    return Object.entries(this.state.matches.onField).flatMap(([f, k]) => (k && isFunMatch(this.#match(k)!.match) && !this.#leavingFun(f, cancel) ? [this.#match(k)!] : []))[0] ?? null;
  }

  /** Takes every fun match off that is not in the way. */
  clearFuns(actor: Actor, cancel: boolean): AnyEnvelope[] {
    return Object.keys(this.state.matches.onField).flatMap((f) => this.#clearFun(actor, f, cancel));
  }

  /** What a fun match on this field must be over for, with its latest load and start, or null with nothing after it. */
  funLatest(fieldId: string): (FixedThing & { selection: boolean; load: number; start: number }) | null {
    const playMs = (matchLengthSec(this.pack()!) + (this.settings()?.resultSec ?? RESULT_SEC)) * 1000;
    const match = (this.d.comingStarts?.() ?? []).find((u) => u.atMs !== null && u.record.match.fieldId === fieldId && !isPracticeMatch(u.record.match));
    const selectionAt = this.state.playoffs?.selection.status === 'final' ? null : (this.d.selectionAt?.() ?? null);
    const all = [
      ...(match ? [{ next: { name: matchName(match.record.match), at: match.atMs! }, selection: false }] : []),
      ...(selectionAt !== null ? [{ next: { name: 'The alliance selection', at: selectionAt }, selection: true }] : []),
    ].map(({ next, selection }) => ({ ...next, selection, ...funLatest(next, playMs, selection) }));
    return all.sort((a, b) => a.start - b.start)[0] ?? null;
  }

  /** Why it is too late for a fun match to be loaded or started here, or null. */
  #funTooLate(fieldId: string, what: 'load' | 'start'): string | null {
    const latest = this.funLatest(fieldId);
    if (!latest || this.d.now().getTime() <= latest[what]) return null;
    // The plan moves a selection that nobody started along with the clock.
    if (this.d.now().getTime() > latest.at - 60_000) return `${latest.name} is due now, and a fun match has to wait for it.${latest.selection ? ' If there is none today, take it out of the day plan.' : ''}`;
    return `It is too late for a fun match on ${this.fieldLabel(fieldId)}. ${latest.name} is next, and a fun match could ${what} until ${this.#clock(latest[what])}.`;
  }

  #clock(ms: number): string {
    return new Intl.DateTimeFormat('en-US', { timeZone: this.settings()!.timeZone, hour: 'numeric', minute: '2-digit' }).format(ms);
  }

  #closePractice(actor: Actor | null, record: MatchRecord, outcome: 'kept' | 'discarded'): AnyEnvelope[] {
    const matchKey = record.match.matchKey;
    const byRole = actor ? byOf(actor, ['desk']) : 'openarena';
    if (record.state === 'loaded') this.d.stopRobot?.(matchKey, byRole);
    const events: AnyEnvelope[] = [];
    if (outcome === 'kept' && record.state === 'committed') events.push(this.#write('match.posted', { matchKey }, { visibility: 'public', by: 'desk', matchKey }));
    events.push(this.#write('desk.practice.closed', { matchKey, outcome, byRole }, { visibility: 'public', by: byRole, matchKey }));
    return events;
  }

  #practiceRecord(matchKey: unknown): CommandResult<never> | MatchRecord {
    const record = this.#match(matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    if (!this.#practice(record)) return refuse('Only a practice match can be kept, discarded, or run again.', 422);
    return record;
  }

  /** Loads a practice match with no schedule: match.scheduled, desk.practice.opened, then match.loaded. */
  openPractice(actor: Actor, input: { fieldId?: unknown; sides?: unknown }): CommandResult<{ matchKey: string }> {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const gate = this.#fieldGate();
    if (gate) return gate;
    const plan = this.#planPractice(input);
    if ('ok' in plan) return plan;
    const cleared = this.#clearFun(actor, plan.fieldId);
    const events = this.#writePractice(actor, plan, null);
    return { ok: true, events: [...cleared, ...events], body: { matchKey: (events[0]!.data as { matchKey: string }).matchKey } };
  }

  /**
   * Loads a fun match with robots: a practice match whose first log line says
   * that it is one. Only a format the host turned on, and only robots whose team
   * is not needed. Robot control stays out of it.
   */
  openFun(actor: Actor, input: { format?: unknown; fieldId?: unknown; sides?: unknown; notInPool?: unknown }): CommandResult<{ matchKey: string }> {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const gate = this.#fieldGate();
    if (gate) return gate;
    const format = funFormat(input.format);
    if (!format) return refuse('OpenArena does not know that fun match.', 422);
    if (!readCrowd(this.settings()!.crowd).fun?.includes(format.id)) return refuse(`${format.title} is turned off for this event.`);
    if (this.state.robot.setting.value !== 'off') return refuse('Turn robot control off first. In a fun match only the drivers start the robots.');
    if (this.d.robotsActive?.()) return refuse('A robot has not confirmed its stop yet. Watch it, and load the fun match when robot control is off.');
    const { playoffs } = this.state;
    if (playoffs && playoffs.selection.status !== 'none' && !playoffs.bracket.published) return refuse('Alliance selection is on. A fun match can load after the bracket is out.');
    const plan = this.#planPractice(input);
    if ('ok' in plan) return plan;
    if (plan.sides.some((s) => s.teams.length === 0)) return refuse('The fun match was not loaded.', 422, ['Each side needs at least one robot.']);
    const late = this.#funTooLate(plan.fieldId, 'load');
    if (late) return refuse(late);
    const notInPool = Array.isArray(input.notInPool) ? input.notInPool.map(String) : [];
    const problems = funTeamProblems(this.state, plan.sides.flatMap((s) => s.teams), notInPool, this.#playsSoon());
    if (problems.length > 0) return refuse('The fun match was not loaded.', 422, problems);
    const cleared = this.#clearFun(actor, plan.fieldId);
    const events = this.#writePractice(actor, plan, null, funLabel(format, this.practiceShape().sides));
    return { ok: true, events: [...cleared, ...events], body: { matchKey: (events[0]!.data as { matchKey: string }).matchKey } };
  }

  /**
   * The teams whose robot is in a match on a field, or plays a counted match before a fun match and the rest after it are over, as the words that say so.
   * `starting`: the fun match that is loaded already. To load one, its robots still have to be set up.
   */
  #playsSoon(starting?: string): Map<string, string> {
    const pack = this.pack()!;
    const rule = this.state.event.rules?.['schedule.restMin'];
    const restMin = typeof rule === 'number' ? rule : pack.schedule.minTurnaroundMin;
    const until = this.d.now().getTime() + (matchLengthSec(pack) + restMin * 60) * 1000 + (starting ? 0 : FUN_SETUP_MS);
    const onField = Object.values(this.state.matches.onField).flatMap((k) => (k && k !== starting ? [this.#match(k)!] : [])).filter((r) => r && r.state !== 'committed' && r.state !== 'posted' && !(isFunMatch(r.match) && funDone(r)));
    const coming = (this.d.comingStarts?.() ?? []).filter((u) => u.atMs !== null && u.atMs < until && !isPracticeMatch(u.record.match)).map((u) => u.record);
    const words = [...onField.map((r) => ({ r, says: `is in ${matchName(r.match)} on ${this.fieldLabel(r.match.fieldId)}` })), ...coming.map((r) => ({ r, says: `plays in ${matchShort(r.match)} before it had its rest` }))];
    const soon = new Map<string, string>();
    for (const { r, says } of words) {
      for (const t of r.match.sides.flatMap((s) => s.teams)) if (!soon.has(t)) soon.set(t, says);
    }
    return soon;
  }

  #funRecord(actor: Actor, matchKey: unknown): CommandResult<never> | MatchRecord {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const record = this.#match(matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    if (!isFunMatch(record.match)) return refuse('Only a fun match ends here.', 422);
    if (funDone(record)) return refuse(`${matchName(record.match)} is over already.`);
    if (record.state !== 'scoring' && record.state !== 'underReview') return refuse(`${matchName(record.match)} is ${STATE_WORDS[record.state]}. End it first.`);
    return record;
  }

  /** One tick for one robot, never one for all: its own trained driver stands within reach of its stop. */
  funDriver(actor: Actor, input: { matchKey?: unknown; team?: unknown; there?: unknown }): CommandResult {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    const { matchKey, sides } = record.match;
    if (!isFunMatch(record.match)) return refuse('Only a fun match asks for the drivers.', 422);
    if (record.state !== 'loaded') return refuse(`${matchName(record.match)} is ${STATE_WORDS[record.state]}. The drivers are asked for after it is loaded.`);
    if (typeof input.there !== 'boolean') return refuse('Say whether the driver is there.', 400);
    const teams = sides.flatMap((s) => s.teams);
    const team = teams.find((t) => t === input.team);
    if (!team) return refuse(`That robot is not in ${matchName(record.match)}.`, 422);
    this.#askDriversAgain();
    const seen = new Set(this.#match(matchKey)?.drivers ?? []);
    if (input.there) seen.add(team);
    else seen.delete(team);
    const by = byOf(actor, ['desk']);
    return { ok: true, events: [this.#write('desk.fun.drivers', { matchKey, teams: teams.filter((t) => seen.has(t)), byRole: by }, { visibility: 'private', by, matchKey })] };
  }

  /** What the sheet of a team says about lending its robot. */
  funLends(actor: Actor, input: { team?: unknown; lends?: unknown }): CommandResult {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const { team, lends } = input;
    if (typeof lends !== 'boolean') return refuse('Say whether the team lends its robot.', 400);
    if (typeof team !== 'string' || !this.state.teams.order.includes(team)) return refuse('That team is not on the team list.', 404);
    const by = byOf(actor, ['desk']);
    return { ok: true, events: [this.#write('desk.fun.lends', { team, lends, byRole: by }, { visibility: 'private', by })], says: `Team ${team} ${lends ? 'lends its robot' : 'keeps its robot'}.` };
  }

  /** The robots of the last fun match are gone, so robot control may be turned on again. It never comes back by itself. */
  funFieldCleared(actor: Actor, input: { fieldId?: unknown }): CommandResult {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const { fieldId } = input;
    const title = typeof fieldId === 'string' ? this.state.robot.left?.[fieldId] : undefined;
    if (typeof fieldId !== 'string' || title === undefined) return refuse('No fun match left robots on that field.');
    const key = this.state.matches.onField[fieldId];
    const on = key ? this.#match(key) : undefined;
    if (on && isFunMatch(on.match) && !funDone(on)) return refuse(`${matchName(on.match)} is still on ${this.fieldLabel(fieldId)}. End it first.`);
    const by = byOf(actor, ['desk']);
    return { ok: true, events: [this.#write('desk.fun.cleared', { fieldId, byRole: by }, { visibility: 'private', by })], says: `The robots are off ${this.fieldLabel(fieldId)}.` };
  }

  /** SHOW SCORE: the numbers on the tablets now, sent or not. No review, no Submit, and nothing holds it back. */
  showFunScore(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    const record = this.#funRecord(actor, input.matchKey);
    return 'ok' in record ? record : this.commit(actor, { matchKey: record.match.matchKey }, true);
  }

  /** END WITHOUT A SCORE: nobody counted. The screens say thank you, never 0 to 0. */
  endFun(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    const record = this.#funRecord(actor, input.matchKey);
    if ('ok' in record) return record;
    const { matchKey } = record.match;
    const by = byOf(actor, ['desk']);
    return { ok: true, events: [this.#write('desk.fun.ended', { matchKey, byRole: by }, { visibility: 'public', by, matchKey })], says: `${matchName(record.match)} ended without a score.` };
  }

  /** When it leaves the field by itself: at its end, or a minute after its latest start, so the next match has its field. Not in a hold, where all times stand still. */
  #funOffAt(record: MatchRecord): number | null {
    const latest = record.state === 'loaded' && !this.state.hold ? this.funLatest(record.match.fieldId) : null;
    const ends = Math.min(this.funEndsAt(record) ?? Infinity, latest ? latest.start + 60_000 : Infinity);
    return Number.isFinite(ends) ? ends : null;
  }

  /** For the desk: until when a fun match can load and start on each field, and when the one on it leaves by itself. */
  funView(): Record<string, { latest: { name: string; load: number; start: number } | null; endsAt: number | null }> {
    return Object.fromEntries(
      this.settings()!.fields.map(({ fieldId }) => {
        const record = this.#match(this.state.matches.onField[fieldId]);
        const latest = this.funLatest(fieldId);
        return [fieldId, { latest: latest && { name: latest.name, load: latest.load, start: latest.start }, endsAt: record && isFunMatch(record.match) ? this.#funOffAt(record) : null }];
      }),
    );
  }

  /** When its time is over, in ms, or null. */
  funEndsAt(record: MatchRecord): number | null {
    return funEndsAt(record, { resultMs: (this.settings()?.resultSec ?? RESULT_SEC) * 1000, now: this.d.now().getTime(), heldAt: this.state.hold?.from ?? this.state.hold?.at ?? null });
  }

  #asksAgain = true;

  /** The core started again: whoever stood at the robots may be gone. Once, before anything counts a tick. */
  #askDriversAgain(): void {
    if (!this.#asksAgain) return;
    for (const { state, drivers, match } of Object.values(this.state.matches.byKey)) {
      if (state === 'loaded' && drivers?.length) this.#write('desk.fun.drivers', { matchKey: match.matchKey, teams: [], byRole: 'openarena' }, { visibility: 'private', by: 'openarena', matchKey: match.matchKey });
    }
    this.#asksAgain = false;
  }

  /** Called each second: ends what nobody ended. An emergency ends a fun match for good, as a stop does. */
  tickFun(): void {
    const open = Object.values(this.state.matches.byKey).filter((r) => isFunMatch(r.match) && r.state !== 'posted');
    if (this.#scoringGate()) return;
    this.#askDriversAgain();
    const emergency = this.state.alerts.emergency !== null;
    for (const record of open) {
      const { matchKey } = record.match;
      const ends = this.#funOffAt(record) ?? Infinity;
      if (emergency && record.state === 'running') {
        this.d.stopRobot?.(matchKey, 'openarena');
        this.#write('match.aborted', { matchKey, stoppedBy: { role: 'openarena', device: 'EMERGENCY' } }, { visibility: 'public', by: 'openarena', matchKey, safety: true });
      } else if ((emergency && record.state !== 'aborted') || this.d.now().getTime() >= ends) this.#closePractice(null, record, 'discarded');
    }
  }

  /** Closes a practice match (kept from a final score, discarded when stopped) and loads the same teams as the next one. */
  practiceAgain(actor: Actor, input: { matchKey?: unknown }): CommandResult<{ matchKey: string }> {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const gate = this.#fieldGate();
    if (gate) return gate;
    const record = this.#practiceRecord(input.matchKey);
    if ('ok' in record) return record;
    const name = matchName(record.match);
    // The new match would have no label.
    if (isFunMatch(record.match)) return refuse(`${name} is a fun match. Load a new one instead.`);
    if (record.state === 'loaded') return refuse(`${name} has not run yet. Start it, or discard it.`);
    if (record.state === 'running') return refuse(`${name} is running. End it or stop it first.`);
    if (record.state === 'scoring' || record.state === 'underReview') return refuse(`${name} is waiting for its final score. Show the final score first, or discard it.`);
    const plan = this.#planPractice({ fieldId: record.match.fieldId, sides: record.match.sides }, record.match.matchKey);
    if ('ok' in plan) return plan;
    const events: AnyEnvelope[] = [];
    if (record.state === 'committed') events.push(...this.#closePractice(actor, record, 'kept'));
    else if (record.state !== 'posted') events.push(...this.#closePractice(actor, record, 'discarded'));
    const opened = this.#writePractice(actor, plan, record.match.matchKey);
    events.push(...opened);
    return { ok: true, events, body: { matchKey: (opened[0]!.data as { matchKey: string }).matchKey } };
  }

  /** Keeps a practice result in the log and clears the field. */
  keepPractice(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const record = this.#practiceRecord(input.matchKey);
    if ('ok' in record) return record;
    if (isFunMatch(record.match)) return refuse('The score of a fun match is not kept. Discard it instead.');
    if (record.state !== 'committed') return refuse(`${matchName(record.match)} has no final score yet. Show the final score first, or discard it.`);
    return { ok: true, events: this.#closePractice(actor, record, 'kept') };
  }

  /** Discards a practice match from the lists and screens. The log keeps a line saying so. */
  discardPractice(actor: Actor, input: { matchKey?: unknown }): CommandResult {
    if (!has(actor, 'desk')) return refuse(says('auth.needRole'), 403);
    const gate = this.#scoringGate();
    if (gate) return gate;
    const found = this.#match(input.matchKey);
    if (found && !this.#practice(found)) return refuse('Only a practice match can be discarded.', 422);
    const record = this.#practiceRecord(input.matchKey);
    if ('ok' in record) return record;
    if (record.state === 'running') return refuse(`${matchName(record.match)} is running. End it or stop it first.`);
    return { ok: true, events: this.#closePractice(actor, record, 'discarded') };
  }

  // -------------------------------------------------------------------------
  // Corrections and disputes
  // -------------------------------------------------------------------------

  standings(): Standings {
    const pack = this.pack();
    if (!pack) return { asOfMatch: null, official: true, rows: [], randomSeed: this.eventKey() };
    return qualificationStandings(this.state, this.state.scoring.results, pack, this.eventKey());
  }

  #writeRankings(): AnyEnvelope {
    const st = this.standings();
    return this.#write(
      'rankings.updated',
      {
        asOfMatch: st.asOfMatch,
        official: true,
        rows: st.rows.map((r) => ({
          team: r.team,
          rank: r.rank,
          record: { wins: r.wins, losses: r.losses, ties: r.ties },
          pack: { rankingScore: r.rankingScore, matchesCounted: r.matchesCounted, tiebreakers: r.tiebreakers },
        })),
      },
      { visibility: 'public' },
    );
  }

  /**
   * A committed score changes only here: Official role, a written reason, and
   * before and after values. A correction after the next match has started
   * needs a second confirmation that names what it changes.
   */
  correct(actor: Actor, input: { matchKey?: unknown; values?: unknown; dq?: unknown; reason?: unknown; confirm?: unknown }): CommandResult<{ rankChanges: string[] }> {
    if (!has(actor, 'official')) return needOfficial('A correction to a committed score needs an Official. Sign in as Official with the admin code.');
    const gate = this.#scoringGate();
    if (gate) return gate;
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    if (this.#practice(record)) return refuse('Practice results are not corrected. Run the match again instead.');
    const before = this.state.scoring.results[record.match.matchKey];
    if (!before || (record.state !== 'committed' && record.state !== 'posted')) return refuse(`${matchName(record.match)} has no committed result to correct.`);
    const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
    if (reason.length < 3 || reason.length > 200) return refuse('Type a reason for the correction (3 to 200 characters).', 422);
    const pack = this.pack()!;
    const values = (input.values ?? {}) as Record<string, unknown>;
    if (typeof values !== 'object' || Array.isArray(values)) return refuse('The correction values are not readable.', 422);
    const problems = entryProblems(pack, { stationId: HEAD_REFEREE_STATION, side: FIELD_STATION_SIDE, fields: [] }, record.match.sides, values);
    const dqIn = input.dq === undefined ? before.sides.flatMap((s) => s.disqualified) : input.dq;
    const dq = this.#parseDq(record, dqIn);
    if ('problems' in dq) problems.push(...dq.problems);
    if (problems.length > 0 || 'problems' in dq) return refuse('The correction was not saved.', 422, problems);
    const flat = { ...flattenBreakdown(before.breakdown), ...(values as Record<string, never>) };
    const breakdown = breakdownFromFlat(pack, record.match.sides, flat);
    // Only the surrogate merge: dq comes from the committed result, so the Official can still remove a mistaken zero no-show.
    const c = this.#withCards(record, buildCommit(pack, noShowCommit(record.match.sides).sides, breakdown, { dq: dq.teams, headToHead: this.headToHead(), tier: this.settings()!.eventTier }));
    const unchanged = JSON.stringify(c.pack.breakdown) === JSON.stringify(before.breakdown) && JSON.stringify(c.pack.dq) === JSON.stringify(Object.fromEntries(before.sides.map((s) => [s.id, s.disqualified])));
    if (unchanged) {
      // The same correction sent again after its rankings write failed: only the rankings are missing.
      const events = this.catchUpRankings();
      // The same for the bracket, which follows after this.
      if (record.match.level !== 'qualification' && this.#commitBehind(record)) return { ok: true, events, body: { rankChanges: [] }, says: PLAYOFF_SAYS.bracketCaughtUp };
      return events.length > 0 ? { ok: true, events, body: { rankChanges: [] }, says: says('aio.rankingsCaughtUp') } : refuse('The correction changes nothing.', 422);
    }
    const decided = this.#replayedOldTie(record, before) ? this.#outcomeOf(record.match.matchKey, c, []) : this.#outcomeOf(record.match.matchKey, c);
    const guard = this.d.resultGuard?.(record.match.matchKey, { ...(c.result ? { result: c.result } : {}), ...(decided ? { outcome: decided } : {}), dq: c.pack.dq });
    if (guard && 'refuse' in guard) return refuse(guard.refuse);

    // Second confirmation: the next match has started (or anything later has), or alliance selection used the ranks this changes.
    // By when they started, not by their place in the list. Practice never affects rankings, so it does not count.
    const mine = record.startedSeq ?? 0;
    const later = Object.values(this.state.matches.byKey).filter((m) => !this.#practice(m) && (m.startedSeq ?? 0) > mine).sort((a, b) => a.startedSeq! - b.startedSeq!)[0];
    const rankChanges = this.#rankChanges(record.match.matchKey, c);
    const playoffs = this.state.playoffs;
    const reseeds = playoffs !== undefined && playoffs.selection.status !== 'none' && rankChanges.length > 0;
    const needsConfirm = later !== undefined || reseeds || guard != null;
    if (needsConfirm && input.confirm !== true) {
      if (guard) return refuse(guard.confirm, 409, undefined, 'confirm');
      const what = rankChanges.length > 0 ? `It changes the ranking order: ${rankChanges.join('; ')}.` : 'It does not change the ranking order.';
      const alliances = reseeds ? ` ${playoffs.bracket.published ? PLAYOFF_SAYS.correctionStays : PLAYOFF_SAYS.correctionRestart}` : '';
      const since = later ? `${matchName(later.match)} has already started since this match.` : 'Alliance selection has already started.';
      return refuse(`${since} Confirm to apply the correction. ${what}${alliances}`, 409, rankChanges, 'confirm');
    }
    const matchKey = record.match.matchKey;
    const events = [
      this.#write(
        'score.corrected',
        { matchKey, official: true, sides: c.sides, ...(c.result ? { result: c.result } : {}), ...(decided ? { outcome: decided } : {}), pack: c.pack, reason, supersedes: before.eventId, secondConfirmation: needsConfirm },
        { visibility: 'public', by: 'official', matchKey },
      ),
    ];
    // As in commit(): only a qualification changes the rankings.
    if (record.match.level === 'qualification') events.push(this.#writeRankings());
    // The guard has nothing to say about a bracket match whose winner stays.
    const keeps = guard == null && playoffs?.bracket.matchSeries[matchKey] !== undefined;
    return { ok: true, events, body: { rankChanges }, ...(keeps ? { says: (decided ?? c.result)?.winner ? PLAYOFF_SAYS.correctionKeeps : PLAYOFF_SAYS.correctionKeepsTie } : {}) };
  }

  /** Teams whose rank a correction would change, in words. */
  #rankChanges(matchKey: string, c: ReturnType<typeof buildCommit>): string[] {
    const pack = this.pack();
    if (!pack) return [];
    const now = this.standings();
    const results = this.state.matches.order
      .filter((k) => this.state.matches.byKey[k]!.match.level === 'qualification')
      .map((k) => {
        const r = this.state.scoring.results[k];
        if (!r || k !== matchKey) return r;
        return {
          ...r,
          sides: c.sides.map((s) => ({ id: s.id, teams: s.teams, score: s.score, disqualified: c.pack.dq[s.id] ?? [], surrogates: c.pack.surrogates[s.id] ?? [], rankingPoints: c.pack.rp[s.id] ?? {}, aggregates: c.pack.aggregates[s.id] ?? {} })),
          ...(c.result ? { result: c.result } : {}),
        };
      })
      .filter((r) => r !== undefined);
    const after = computeStandings(pack, results, now.rows.map((r) => r.team), { seed: this.eventKey(), asOfMatch: now.asOfMatch, official: true });
    const rankOf = new Map(after.rows.map((r) => [r.team, r.rank]));
    return now.rows.filter((r) => rankOf.get(r.team) !== r.rank).map((r) => `team ${r.team} from ${r.rank} to ${rankOf.get(r.team)}`);
  }

  dispute(actor: Actor, input: { matchKey?: unknown; team?: unknown; state?: unknown }): CommandResult {
    if (!has(actor, 'official')) return needOfficial('Recording a request for review needs an Official. Sign in as Official with the admin code.');
    const record = this.#match(input.matchKey);
    if (!record) return refuse(says('aio.matchNotFound'), 404);
    if (this.#practice(record)) return refuse(`${matchName(record.match)} does not count, so there is nothing to review.`, 422);
    if (typeof input.team !== 'string' || !record.match.sides.some((s) => s.teams.includes(input.team as string))) return refuse(`That team is not in ${matchName(record.match)}.`, 422);
    if (input.state !== 'disputed' && input.state !== 'upheld' && input.state !== 'corrected') return refuse('A dispute is disputed, upheld, or corrected.', 422);
    return { ok: true, events: [this.#write('desk.score.dispute', { matchKey: record.match.matchKey, team: input.team, state: input.state }, { visibility: 'private', by: 'official', matchKey: record.match.matchKey })] };
  }

  /** After a restore, the head referee confirms the next match before anything starts. */
  confirmRestore(actor: Actor, input: { nextMatch?: unknown }): CommandResult {
    const role = this.#reviewer(actor);
    if (!role) return refuse('Confirming the next match needs the desk or an Official. Sign in with the admin code.', 403);
    if (!this.state.ops.restoredAwaitingConfirm) return refuse('Nothing is waiting for a confirmation.');
    const next = typeof input.nextMatch === 'string' ? input.nextMatch : null;
    if (next !== null && !this.#match(next)) return refuse(says('aio.matchNotFound'), 404);
    return { ok: true, events: [this.#write('desk.restore.confirmed', { nextMatch: next, byRole: role }, { visibility: 'private', by: role })] };
  }

  /** The next match that has not been played, in published order. */
  nextUnplayed(): string | null {
    return this.state.matches.order.find((k) => {
      const r = this.state.matches.byKey[k]!;
      return !this.#practice(r) && (r.state === 'scheduled' || r.state === 'replayPending' || r.state === 'loaded');
    }) ?? null;
  }

  nowIso(): string {
    return formatAt(this.d.now());
  }
}

