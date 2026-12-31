/**
 * The state shape the core's reducer folds from the log, and that every
 * surface and the operator UI read. It must be JSON (no Maps, no Dates) so
 * replaying a log twice gives byte-identical canonical JSON.
 *
 * Each top-level key is a slice owned by one reducer slice in the core
 * (apps/core/src/state/slices). Add new keys rather than reshaping others.
 */

import type { FieldMode, LogMode, StoppedBy } from '@openarena/event-log';
import type { PlayoffFormat } from '@openarena/schemas';
import type { EmergencyState, StatusCardState } from './emergency.js';
import type { MatchState, ScheduledMatch } from './match.js';
import type { CardRecord, Correction, Dispute, MatchResult, Standings } from './results.js';
import type { LatchScope } from './robot.js';
import type { StationEntry } from './scoring.js';
import type { EventSettings } from './event.js';
import type { RecountRecord } from './recount.js';
import type { ScheduleDraft, ScheduleEdit } from './schedule.js';
import type { TeamRecord } from './allinone/teams.js';
import type { CrewSlice } from './allinone/crew.js';
import type { EmergencyCall } from './allinone/emergency-call.js';
import type { HoldState } from './allinone/hold.js';
import type { DayPlan } from './allinone/day-plan.js';
import { emptyPits, type PitsSlice } from './allinone/pits.js';

export interface MetaSlice {
  stream: string | null;
  lastSeq: number;
  lastEventId: string | null;
  lastAt: string | null;
  logMode: LogMode | null;
  writerVersion: string | null;
  program: string | null;
  eventKey: string | null;
}

export interface ModeSlice {
  fieldMode: FieldMode | null;
  fieldSystem: string | null;
  official: boolean;
  changedAt: string | null;
}

export interface MatchRecord {
  match: ScheduledMatch;
  state: MatchState;
  isReplay: boolean;
  /** Current period id while running. */
  period: string | null;
  startedAt: string | null;
  /** When the desk posted the result, so the console knows how long the screens hold it. */
  postedAt?: string;
  /** A count that goes up with each post in the log. It orders posts, since the event computer's clock may be turned back. */
  postedSeq?: number;
  /** The same for each start. */
  startedSeq?: number;
  /** When it came into the state it is in. Absent in a match nothing has happened to. */
  since?: string;
  /** The robots of a fun match whose own driver the desk saw beside them. A hold, a lunch or break card and a restart ask again. */
  drivers?: string[];
  /** When the desk ended a fun match without a score. */
  endedAt?: string;
  /** How long the event was on hold since a fun match came into the state it is in. */
  heldMs?: number;
  /** When its score was saved. A practice result shows from here on, and a later KEEP does not show it again. */
  savedAt?: string;
  /** Who stopped it and when, and when the drivers were told, until it is loaded again. Absent in older logs. */
  stopped?: StoppedBy & { at: string; driversTold?: string };
  /** Whose goal is active in the first shift of this run, and who said so. Absent while nobody knows. */
  goalFirst?: { side: string; by: 'count' | 'scorer' | 'referee' };
}

/** A match that ran before, or is a replay: its teams stay, and the results it follows from too. */
export const wasStarted = (r: Pick<MatchRecord, 'isReplay' | 'startedAt'>): boolean => r.isReplay || r.startedAt !== null;

export interface MatchesSlice {
  /** Every known match by key. */
  byKey: Record<string, MatchRecord>;
  /** Published order of match keys. */
  order: string[];
  /** The match currently on each field, by field id. */
  onField: Record<string, string | null>;
  /** The number of the newest start on each field, by field id. A discarded match leaves the list and its number stays here, so no later start gets it again. Absent before the first. */
  starts?: Record<string, number>;
  /** The last fun match that was taken off before it started, until the next one loads. */
  funCanceled?: { title: string; at: string };
}

export interface ScoringSlice {
  /** Latest entry per match and station: byMatch[matchKey][stationId]. */
  entries: Record<string, Record<string, StationEntry>>;
  /** Committed results by match key (the latest score.final or score.corrected). */
  results: Record<string, MatchResult>;
  corrections: Correction[];
  disputes: Dispute[];
  cards: CardRecord[];
  /** Highest delivery sequence number accepted per scorer station; the core drops anything at or below it. */
  stationSeq: Record<string, number>;
  /** Stations the head referee marked lost, by match and station, with the reason. */
  lost: Record<string, Record<string, string>>;
  /** Uncommitted entries closed when the event switched to linked mode. Kept for export, never aired. */
  held: StationEntry[];
  /** Matches the head referee sent back to the scorers, with the reason ('' when none), until review starts again. */
  returned: Record<string, string>;
  /** How many times each match was sent back, so a final made before the last one is known. Never goes down. Absent in states reduced before beta 6. */
  returns?: Record<string, number>;
  /** Teams the head referee marked for disqualification, by match, until its score is saved or it is played again. Private: never shown to viewers. Absent until the first mark. */
  dqMarks?: Record<string, string[]>;
  /** Matches whose fouls the head referee checked: who and when. A send back, a replay, or a changed foul or disqualification clears it. */
  foulsChecked?: Record<string, { byRole: string; at: string }>;
  /** The role that committed each score ("desk", "official"). */
  committedBy?: Record<string, string>;
  /** The times the ranking points were counted again, oldest first. Absent until the first one. */
  recounts?: RecountRecord[];
}

/** The event's settings (event.json), as last saved through the log. */
export interface EventSlice {
  settings: EventSettings | null;
  /** The values this event set for itself, by setting key (settings/rules.ts). Absent until the first one is saved. */
  rules?: Record<string, number | string>;
  /** The log number of the last change to them, so a screen knows to read the season again. */
  rulesSeq?: number;
}

export interface TeamsSlice {
  byNumber: Record<string, TeamRecord>;
  /** Team numbers in number order. */
  order: string[];
  /** The teams that said yes to lending their robot for fun matches. It stays when the list is replaced. */
  lends?: string[];
}

export interface ScheduleSlice {
  /** Generated drafts by id (private until published). The newest few are kept. */
  drafts: Record<string, ScheduleDraft>;
  latestDraftId: string | null;
  /** Levels that have a published schedule. */
  publishedLevels: string[];
  /** Changes to the published schedule, oldest first. Absent in states reduced before beta 3. */
  edits?: ScheduleEdit[];
  /** The day plan. Absent until one is saved. */
  day?: SavedDay;
}

export interface SavedDay {
  plan: DayPlan;
  /** Counts the changes and the new times, so two windows never overwrite each other and a newer sheet has a higher number. */
  rev: number;
  change: string;
  at: string;
  /** The plan before this change, for one undo. */
  previous?: DayPlan;
  /** The draft made from this very plan. */
  draftId?: string;
  /** When a start ended a break of one press, by the id of its block. */
  over?: Record<string, string>;
}

export interface BackupStatus {
  at: string;
  throughSeq: number;
  ok: boolean;
  locationLabel: string;
  reason: string | null;
}

/** Operations: backups, restore, and logged overrides. */
export interface OpsSlice {
  lastBackup: BackupStatus | null;
  lastGoodBackup: BackupStatus | null;
  /** After a restore nothing starts until the head referee confirms the next match. */
  restoredAwaitingConfirm: boolean;
  startOverrides: Array<{ matchKey: string; missing: string[]; at: string }>;
}

export interface RankingsSlice {
  standings: Standings | null;
}

export interface AlertsSlice {
  emergency: EmergencyState | null;
  statusCard: StatusCardState | null;
}

export interface RobotStationState {
  station: string;
  team: string | null;
  link: 'linked' | 'notLinked' | 'lost' | 'refused';
  enabled: boolean;
  latch: LatchScope;
  opModeName: string | null;
}

/** The experimental FTC robot-control switch, as the log last set it. Off by default. */
export interface RobotControlSettingState {
  value: 'off' | 'test' | 'on';
  transport: 'sim' | 'udp' | null;
  acknowledgedUnverified: boolean;
  changedAt: string | null;
  /** Mode D only: bench tests on one hub, or practice matches with a bench-passed hub. Absent before bench tests existed. */
  purpose?: 'bench' | 'practice';
}

export interface RobotSlice {
  stations: Record<string, RobotStationState>;
  lastStopAllAt: string | null;
  setting: RobotControlSettingState;
  /** The fields where the robots of a fun match may still stand, with the name of the match. Robot control stays off until the desk says they are gone. */
  left?: Record<string, string>;
}

/** Practice matches: numbers handed out so far, and how many were discarded. */
export interface PracticeSlice {
  /** The highest practice number used. A discarded number is never reused. */
  lastNumber: number;
  discarded: number;
}

/** One invited team's answer during alliance selection. */
export interface PlayoffAnswer {
  eventId: string;
  alliance: number;
  team: string;
  response: 'accepted' | 'declined';
}

/** One clock for a pick or a break. It moves from `at` in the modes run and break; the others stand still. */
export interface PickClock {
  /** `hold` is a break that stands still, `ask` an alliance that was skipped before and is asked again. */
  mode: 'next' | 'ask' | 'break' | 'hold' | 'run' | 'pause' | 'stop' | 'off';
  leftMs: number;
  ofMs: number;
  at: string;
  /** With `next`: it starts by itself after this wait. */
  autoMs?: number;
}

export type SelectionStepKind = 'join' | 'no' | 'notHere' | 'here' | 'skip' | 'notReady' | 'noTeam';

export interface SelectionStep {
  kind: SelectionStepKind;
  team?: string;
  alliance?: number;
  /** The desk gave the best team left to this alliance. */
  given?: boolean;
  eventId?: string;
  /** What UNDO goes back to: the clock before this step. */
  back?: PickClock;
}

export interface SelectionRun {
  size: number;
  /** Teams of an alliance that play a match. */
  playing: number;
  count: number;
  /** For each round: 1 to 8, or 8 to 1 when false. */
  down: boolean[];
  skippedCaptains: boolean;
  /** Teams that had left when selection started. */
  absent: string[];
  steps: SelectionStep[];
  clock: PickClock;
  invite: { team: string; alliance: number; at: string; clock: PickClock } | null;
  /** Counts every press, so a press made on an older screen is refused. */
  rev: number;
}

/** The values alliance selection goes by: the season's, with what the Event page changed. Worked out by selectionSettings(), kept nowhere else. */
export interface SelectionSettings {
  size: number;
  /** Null: the official number for the teams that played. */
  count: number | null;
  down: boolean[];
  skippedCaptains: boolean;
  clockOn: boolean;
  pickSec: number[];
  breakBeforeSec: number;
  breakSec: number;
  warnSec: number;
  sound: boolean;
  /** Seconds until the next clock starts by itself. Null: by hand. */
  autoSec: number | null;
}

/** Alliance selection and the playoff bracket, as the log last set them. Absent before beta 4. */
export interface PlayoffsSlice {
  /** Who answered the roll call before alliance selection. Absent until the first answer; a team that left is in `notPlaying`. */
  rollCall?: { here: string[]; paged: string[]; clock: PickClock | null };
  /** The teams that play the next match, in station order, for alliances the desk set. */
  lineups?: Record<number, string[]>;
  selection: {
    /** Set when selection runs step by step, with the rules of selection-run.ts. */
    run?: SelectionRun;
    status: 'none' | 'open' | 'final';
    startedEventId: string | null;
    allianceCount: number;
    picksPerAlliance: number;
    captainPromotion: boolean;
    declinedCannotBePicked: boolean;
    backupsAllowed: boolean;
    /** Set when an alliance may play short of teams (the pack's rule). */
    incompleteAlliances?: boolean;
    formatId: string | null;
    /** Teams in rank order when selection started. */
    seedOrder: string[];
    asOfMatch: string | null;
    answers: PlayoffAnswer[];
    finalEventId: string | null;
  };
  backups: Array<{ eventId: string; alliance: number; replaced: string; backup: string }>;
  /** Teams marked not taking part in the playoffs. They stay in `seedOrder`; the selection fold skips them. */
  notPlaying?: string[];
  bracket: {
    published: boolean;
    format: PlayoffFormat | null;
    fieldId: string | null;
    dqLosesForAlliance: boolean;
    advanced: Array<{ eventId: string; seriesId: string; winner: number; loser: number; matchKey: string }>;
    /** Each playoff match key's bracket entry and the alliance on each side. */
    matchSeries: Record<string, { seriesId: string; red: number; blue: number }>;
  };
}

export function emptyPlayoffs(): PlayoffsSlice {
  return {
    selection: {
      status: 'none',
      startedEventId: null,
      allianceCount: 0,
      picksPerAlliance: 0,
      captainPromotion: false,
      declinedCannotBePicked: false,
      backupsAllowed: false,
      formatId: null,
      seedOrder: [],
      asOfMatch: null,
      answers: [],
      finalEventId: null,
    },
    backups: [],
    bracket: { published: false, format: null, fieldId: null, dqLosesForAlliance: false, advanced: [], matchSeries: {} },
  };
}

export interface OpenArenaState {
  meta: MetaSlice;
  mode: ModeSlice;
  matches: MatchesSlice;
  scoring: ScoringSlice;
  rankings: RankingsSlice;
  alerts: AlertsSlice;
  robot: RobotSlice;
  event: EventSlice;
  teams: TeamsSlice;
  schedule: ScheduleSlice;
  ops: OpsSlice;
  practice: PracticeSlice;
  playoffs: PlayoffsSlice;
  /** The pit layout. Private: viewers get only publicPits. */
  pits: PitsSlice;
  /** The referee crew, its fouls, answers, and cards. Private. Absent until an event saves a crew, so older logs give the same state. */
  crew?: CrewSlice;
  /** HOLD EVENT, while it is on. Private. Absent until the first hold, so older logs give the same state. */
  hold?: HoldState | null;
  /** Calls from tablets: the ones the desk still has to answer, and the last answered ones. Private. Absent until the first. */
  calls?: EmergencyCall[];
  /** Only in the answer of /api/state, never in the core's own state or a log: what a page sends back with a start (apps/core/src/stop-count.ts). */
  stops?: string;
  /** Only in the answer of /api/state too: the planned breaks, for the times of the next matches. Absent without any. */
  breaks?: Array<{ from: number; to: number }>;
}

export function initialState(): OpenArenaState {
  return {
    meta: { stream: null, lastSeq: 0, lastEventId: null, lastAt: null, logMode: null, writerVersion: null, program: null, eventKey: null },
    mode: { fieldMode: null, fieldSystem: null, official: false, changedAt: null },
    matches: { byKey: {}, order: [], onField: {} },
    scoring: { entries: {}, results: {}, corrections: [], disputes: [], cards: [], stationSeq: {}, lost: {}, held: [], returned: {} },
    rankings: { standings: null },
    alerts: { emergency: null, statusCard: null },
    robot: { stations: {}, lastStopAllAt: null, setting: { value: 'off', transport: null, acknowledgedUnverified: false, changedAt: null } },
    event: { settings: null },
    teams: { byNumber: {}, order: [] },
    schedule: { drafts: {}, latestDraftId: null, publishedLevels: [] },
    ops: { lastBackup: null, lastGoodBackup: null, restoredAwaitingConfirm: false, startOverrides: [] },
    practice: { lastNumber: 0, discarded: 0 },
    playoffs: emptyPlayoffs(),
    pits: emptyPits(),
  };
}
