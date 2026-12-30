/**
 * Event type catalog (draft).
 *
 * Shared types are program-neutral. A match has `sides[]`, each `{id, teams[]}`:
 * alliance play names the sides from the program profile (`red`, `blue`), and
 * table play makes each table a side. Alliance colors, ranking points, and
 * breakdowns never appear as catalog-level fields; they live in the optional
 * pack-defined `pack` object.
 *
 * `desk.*` types are OpenArena's private namespace and never duplicate a
 * shared type.
 */

import type { Envelope, Visibility } from './envelope.js';

// ---------------------------------------------------------------------------
// Shared building blocks
// ---------------------------------------------------------------------------

/** Team numbers are strings so labels such as "100B" work. */
export type TeamNumber = string;

export interface SideTeams {
  /** Side id from the program profile (`red`, `blue`) or a table id. */
  id: string;
  teams: TeamNumber[];
}

export interface SideScore extends SideTeams {
  score: number;
}

export interface MatchResultFlag {
  /** The winning side id, or null for a tie. */
  winner: string | null;
  tie: boolean;
}

/** Who the bracket says won, when a disqualification or a tiebreaker and not the score decided a playoff match. */
export interface MatchOutcome extends MatchResultFlag {
  reason: 'disqualification' | 'tiebreak';
  /** What broke the tie, in words that follow "Blue wins on", such as "major foul points". Only with `tiebreak`. */
  criterion?: string;
}

/** A pack-defined object: breakdowns, ranking points, bonus objectives. */
export type PackData = Record<string, unknown>;

export type FieldMode = 'linked' | 'allInOne';
export type LogMode = 'live' | 'rehearsal' | 'replay' | 'demo';

// ---------------------------------------------------------------------------
// Log and source health
// ---------------------------------------------------------------------------

export interface LogOpened {
  writer: string;
  writerVersion: string;
  mode: LogMode;
  previousStream?: string;
  /** Measured offset to the reference clock in ms; null when the writer has none. */
  clockOffsetMs?: number | null;
  /** Written by OpenArena on every stream; absent from Kinetic's streams. */
  fieldMode?: FieldMode | null;
}

export interface EventModeSet {
  fieldMode: FieldMode;
  previous?: FieldMode | null;
  /** The field system's `source` value in linked mode. */
  fieldSystem?: string;
  official: boolean;
  reason: string;
}

export interface LogClosed {
  reason: string;
}

export interface SourceStatus {
  source: string;
  state: 'ok' | 'stale' | 'down' | 'disabled';
  lastGoodAt: string | null;
  detail?: string;
}

// ---------------------------------------------------------------------------
// Match lifecycle
// ---------------------------------------------------------------------------

export interface MatchScheduled {
  matchKey: string;
  level: string;
  number: number;
  set?: number;
  fieldId: string;
  scheduledStart: string;
  sides: SideTeams[];
  /** A fun match with robots: a practice match with this label. An older version reads it as plain practice. */
  fun?: { format: string; title: string; sideNames: Record<string, string> };
}

export interface MatchLoaded {
  matchKey: string;
  fieldId: string;
  sides: SideTeams[];
  isReplay: boolean;
}

export interface MatchKeyOnly {
  matchKey: string;
}

/** Who pressed a stop, for every screen. Words for a place or a device, never a person's name or a device's cookie. */
export interface StoppedBy {
  /** Such as `desk`, `official`, `headReferee`. */
  role: string;
  /** Such as "HEAD REFEREE TABLET", "DESK", "STOP KEY". */
  device: string;
}

/** How a Stop All came: the armed key of the desktop app, or a second desk. */
export type StopVia = 'desktopKey' | 'secondDesk';

export interface MatchAborted extends MatchKeyOnly {
  /** Absent on a stop of one match, and in older logs. */
  cause?: 'stopAll' | 'eventClosed';
  officialOverride?: boolean;
  via?: StopVia;
  /** Absent in logs from before the crew, and when the event closed. */
  stoppedBy?: StoppedBy;
}

export interface MatchStarted {
  matchKey: string;
  fieldId: string;
}

export interface MatchPeriod {
  matchKey: string;
  /** Period id from the season pack. */
  period: string;
  startsAt: string;
}

/**
 * Which alliance's goal is the active one in the first shift, for a season whose goals take turns (the pack's
 * `goalShifts`). The other shifts follow from it. It changes no score.
 */
export interface DeskMatchGoalFirst {
  matchKey: string;
  /** The start of the run it is for: a replay asks again. */
  startedAt: string;
  /** Null when the counts that said it are level now, so nobody knows. */
  first: string | null;
  /** `count`: the AUTO counts said so. The others are a person's answer, which a count never changes. */
  by: 'count' | 'scorer' | 'referee';
  byRole: string;
}

// ---------------------------------------------------------------------------
// Scores
// ---------------------------------------------------------------------------

export interface ScoreRealtime {
  matchKey: string;
  /** `pieces`: the game pieces a viewer follows (FUEL, TIPS), when the season counts any. */
  sides: Array<{ id: string; score: number; pieces?: number }>;
}

export interface ScoreFinal {
  matchKey: string;
  /** True only when the result comes from the event's scoring record. */
  official: boolean;
  sides: SideScore[];
  /** Present for head-to-head play; omitted for table play. What the score says. */
  result?: MatchResultFlag;
  /** Present only when a disqualification decided a playoff match. It wins over `result`. */
  outcome?: MatchOutcome;
  pack?: PackData;
}

export interface ScoreCorrected extends ScoreFinal {
  reason: string;
  /** Id of the score.final or earlier score.corrected this replaces. */
  supersedes: string;
}

// ---------------------------------------------------------------------------
// Schedule
// ---------------------------------------------------------------------------

export interface SchedulePublished {
  level: string;
  matches: MatchScheduled[];
}

export interface ScheduleChanged {
  matchKey: string;
  scheduledStart: string;
  previousStart: string;
}

export type BreakKind = 'break' | 'lunch' | 'endOfDay' | 'allianceSelection' | 'awards';

export interface ScheduleBreak {
  kind: BreakKind;
  startsAt: string;
  endsAt: string;
  label: string;
}

export interface ScheduleEstimate {
  matchKey: string;
  estimatedStart: string;
  method: string;
}

export interface ScheduleGenerated {
  level: string;
  method: string;
  seed: string;
  matchesPerTeam: number;
  draftId: string;
}

// ---------------------------------------------------------------------------
// Rankings and alliances
// ---------------------------------------------------------------------------

export interface RankingRowPayload {
  team: TeamNumber;
  rank: number;
  record?: { wins: number; losses: number; ties: number };
  pack?: PackData;
}

export interface RankingsUpdated {
  asOfMatch: string | null;
  official: boolean;
  rows: RankingRowPayload[];
}

export interface AlliancePayload {
  alliance: number;
  teams: TeamNumber[];
}

export interface AlliancesSelectionUpdated {
  alliances: AlliancePayload[];
  available: TeamNumber[];
  onClock: number | null;
}

export interface AlliancesFinal {
  alliances: AlliancePayload[];
}

// ---------------------------------------------------------------------------
// Queue, announcements, robot status
// ---------------------------------------------------------------------------

export interface QueueStatus {
  matchKey: string;
  state: 'queuingSoon' | 'nowQueuing' | 'onDeck' | 'onField';
  team?: TeamNumber;
}

export interface QueueCall {
  matchKeys: string[];
  message: string;
}

export interface Announcement {
  text: string;
  audience: 'all' | 'teams' | 'volunteers';
}

export interface RobotStatus {
  team: TeamNumber;
  state: 'ready' | 'repairing' | 'needsParts' | 'needsHelp' | 'notCompeting';
  batteriesReady?: number;
  expiresAt: string;
}

export interface RobotStatusReceived {
  team: TeamNumber;
  ref: string;
  shown: boolean;
}

// ---------------------------------------------------------------------------
// Emergency banner
// ---------------------------------------------------------------------------

export type EmergencyKind = 'evacuate' | 'shelter' | 'medical' | 'hold' | 'custom';
export const EMERGENCY_KINDS: readonly EmergencyKind[] = ['evacuate', 'shelter', 'medical', 'hold', 'custom'];

export interface EmergencyRaised {
  kind: EmergencyKind;
  /** One line, at most 100 characters (200 in logs from before beta 8). */
  message: string;
  /** Shelter only: where everybody goes in a storm. Without it people stay where they are. */
  place?: string;
  raisedBy: string;
  /** The id the desk sent it with, so a copy that comes after a restart raises nothing. */
  press?: string;
}

export interface EmergencyCleared {
  kind: EmergencyKind;
  clearedBy: string;
}

// ---------------------------------------------------------------------------
// Awards (after reveal only)
// ---------------------------------------------------------------------------

export interface AwardsRevealStarted {
  award: string;
}

export interface AwardsRevealed {
  award: string;
  winners: Array<{ team: TeamNumber; series: number }>;
}

// ---------------------------------------------------------------------------
// All-in-one scoring (written only by OpenArena in all-in-one mode)
// ---------------------------------------------------------------------------

export interface ScoreScorerCommitted {
  matchKey: string;
  side: string;
  scorerRole: string;
  /** Counts that station's revisions for this match, from 1. */
  rev: number;
  pack: PackData;
}

export interface ScoreReviewStarted {
  matchKey: string;
  reviewerRole: string;
}

export type ReviewDecision = 'approved' | 'returned' | 'replay';

export interface ScoreReviewDecided {
  matchKey: string;
  decision: ReviewDecision;
  reviewerRole: string;
  /** With a send back: what the head referee asks the scorers to check. The reviewer's own words, kept off the public feed. */
  reason?: string;
  /** With a replay, at an event with a crew: why. The head referee's own words for `other` go in `reason`. */
  cause?: ReplayCause;
}

export type ReplayCause = 'arenaFault' | 'notSafe' | 'other';

export interface FoulEntered {
  matchKey: string;
  side: string;
  team?: TeamNumber;
  /** Foul id from the season pack. */
  foul: string;
  count: number;
  refereeRole: string;
  matchClock: number | null;
}

export interface FoulRemoved {
  matchKey: string;
  ref: string;
  refereeRole: string;
}

export interface CardIssued {
  team: TeamNumber;
  /** Card id from the season pack. */
  card: string;
  matchKey?: string;
  refereeRole: string;
  /** The `cardId` of desk.card.drafted. This and the fields below are absent in older logs. */
  cardId?: string;
  side?: string;
  /** In playoffs the whole alliance gets the card: one event for each of its teams, all with this number. */
  alliance?: number;
  /** The rule code, such as `G417`, or the head referee's own words. */
  rule?: string;
  /** True when a second yellow made this card red. */
  second?: boolean;
}

export interface CardCleared {
  team: TeamNumber;
  card: string;
  ref: string;
  refereeRole: string;
}

export interface AlliancesSelectionStarted {
  allianceCount: number;
  picksPerAlliance: number;
  rules: string;
}

export interface AlliancesSelectionPick {
  alliance: number;
  team: TeamNumber;
  pickNumber: number;
  response: 'accepted' | 'declined';
}

export interface AlliancesSelectionUndone {
  supersedes: string;
}

/** A team marked not taking part in the playoffs, or taking part again. Its qualification results stay. */
export interface AlliancesSelectionTakingPart {
  team: TeamNumber;
  takingPart: boolean;
}

/** One press of alliance selection: a join, a no, a skip, a team that is not here, and so on, with the clock that follows. */
export interface AlliancesSelectionStep {
  kind: string;
  team?: TeamNumber;
  alliance?: number;
  clock: object;
}

/** The pick clock was started, paused, or changed, or a team was invited. */
export interface AlliancesSelectionClock {
  clock: object;
}

/** Roll call before alliance selection: who is here, who is called to the field, and the clock. */
export interface AlliancesRollCall {
  here?: TeamNumber[];
  notAsked?: TeamNumber[];
  paged?: TeamNumber[];
  clock?: object | null;
}

/** The teams of an alliance that play its next match, in station order. The others sit out. */
export interface AlliancesLineupSet {
  alliance: number;
  teams: TeamNumber[];
}

/** A scheduled playoff match the bracket does not need, taken off the schedule. */
export interface PlayoffMatchDropped {
  matchKey: string;
  seriesId: string;
}

export interface PlayoffBracketPublished {
  format: string;
  series: Array<{ seriesId: string; sides: Array<{ id: string; alliance: number }> }>;
}

export interface PlayoffBracketAdvanced {
  seriesId: string;
  winner: number;
  winnerTo?: string;
  loserTo?: string;
}

// ---------------------------------------------------------------------------
// Desk-only types (OpenArena private namespace)
// ---------------------------------------------------------------------------

export interface DeskModeChanged {
  byRole: string;
  afterMatch: string | null;
}

export interface DeskScoreDispute {
  matchKey: string;
  team: TeamNumber;
  state: 'disputed' | 'upheld' | 'corrected';
}

/** The event's settings as the admin saved them. Never carries a secret or a person's name. */
export interface DeskEventSet {
  settings: Record<string, unknown>;
  /** The matches' new starts after another time zone. Older logs have them in a desk.day.times right behind this. */
  starts?: DeskDayTimes['changes'];
  byRole: string;
}

/** Values this event set for itself (match lengths, points, bonus goals). `to` null: back to the season's own value. */
export interface DeskSettingsApplied {
  changes: Array<{ key: string; from: number | string | null; to: number | string | null }>;
  /** What a fix changed in the event's own settings (desk.event.set), such as the event level. For the record only. */
  event?: Array<{ key: string; from: number | string | null; to: number | string | null }>;
  byRole: string;
  reason?: string;
  /** FIX A MISTAKE: changed after the lock, and the head referee said yes at the desk. */
  fix?: true;
  headRefereeAgreed?: true;
  /** COUNT AGAIN: after results were saved, back to the official number. The new ranking points of every match that changed; the old ones stay in its score.final or score.corrected. */
  recount?: {
    says: string;
    matches: Record<string, Record<string, Record<string, number>>>;
    moves: Array<{ team: string; from: number; to: number }>;
    /** Who said yes, when, how, and on which device. */
    yes: Record<'eventLead' | 'headReferee', { at: string; how: string; device: string }>;
  };
}

/** The team list: team-level fields only, never people. */
export interface DeskTeamsSet {
  teams: Array<{ number: TeamNumber; displayName: string; shortName: string; pronunciation: string; city: string; region: string; pitLocation: string }>;
  byRole: string;
}

/** A change to the pit layout, with the whole layout after it, so a replay never draws again. Private: viewers never get it. */
export interface DeskPitsSet {
  action: 'layout' | 'shuffle' | 'fill' | 'place' | 'swap' | 'remove' | 'lock' | 'unlock';
  areas: Array<{
    areaId: string;
    name: string;
    rows: number;
    columns: number;
    labels: { style: 'letters' | 'numbers'; startRow: string; startNumber: number; skipClosed: boolean };
    /** Cells that are not team pits. */
    cells: Array<{ row: number; column: number; use: 'blocked' | 'reserved'; label: string }>;
  }>;
  placements: Array<{ team: TeamNumber; areaId: string; row: number; column: number; locked: boolean; reason: 'host' | 'pick' | 'powerOrAccess' | 'other' | null }>;
  /** The seed of the last random draw. */
  seed: string | null;
  /** The teams this change placed, moved, or removed. */
  teams: TeamNumber[];
  byRole: string;
}

/** The day plan, whole, after each change (packages/domain/src/allinone/day-plan.ts). Private: the public times are the matches' own. */
export interface DeskDaySaved {
  /** Counts the changes. */
  rev: number;
  plan: object;
  /** What changed, in a few words, for the undo. */
  change: string;
  /** The draft schedule made from this plan. */
  draftId?: string;
  byRole: string;
}

/** New start times for matches that wait. In older logs also for all of them after another time zone. All in one line, so a stop in between never leaves half of them. */
export interface DeskDayTimes {
  /** The number of the plan with these times. It goes up each time the teams get other times, because it is printed. */
  rev: number;
  changes: Array<{ matchKey: string; scheduledStart: string }>;
}

/** The head referee marks a scorer station lost for one match, so commit can go ahead without it. */
export interface DeskScoreStationLost {
  matchKey: string;
  stationId: string;
  reason: string;
  byRole: string;
}

/** The head referee marks a team for disqualification, or takes the mark back. It counts only once the match is committed. */
export interface DeskScoreDqMarked {
  matchKey: string;
  team: TeamNumber;
  marked: boolean;
  byRole: string;
}

/** The head referee says the fouls and disqualifications of a match are right, or takes that back. */
export interface DeskScoreFoulsChecked {
  matchKey: string;
  checked: boolean;
  byRole: string;
}

/** An Official starts a match while some scorer stations are not signed in. */
export interface DeskMatchStartOverride {
  matchKey: string;
  missing: string[];
  byRole: string;
}

/** The event was rebuilt from a backup; nothing starts until the head referee confirms the next match. */
export interface DeskBackupRestored {
  fromLabel: string;
  throughSeq: number;
}

/** An Official decides a stopped match is scored from what was played. */
export interface DeskMatchResumed {
  matchKey: string;
  byRole: string;
}

export interface DeskRestoreConfirmed {
  nextMatch: string | null;
  byRole: string;
}

export interface DeskConfigChanged {
  section: string;
  byRole: string;
}

export interface DeskStatusCard {
  /** Status card kind, such as `fieldReset`, `technicalDelay`, `lunch`, or `cleared`. */
  kind: string;
  message: string;
  returnAt: string | null;
  /** The field a delay is on, or null for all fields. A delay on one field ends with the next match that starts there. Absent on any other card, and in older logs: it stays until it is cleared. */
  fieldId?: string | null;
}

export interface DeskLadderTier {
  domain: string;
  tier: 1 | 2 | 3;
  reason: string;
}

export interface DeskBackupWritten {
  /** Where the backup went, as a label the admin chose, never a full path with a user name. */
  locationLabel: string;
  throughSeq: number;
  ok: boolean;
  reason?: string;
}

export interface DeskRobotLink {
  station: string;
  team: TeamNumber | null;
  state: 'linked' | 'notLinked' | 'lost' | 'refused';
}

export interface DeskRobotEnable {
  matchKey: string;
  station: string;
  team: TeamNumber | null;
  enabled: boolean;
  reason: string;
}

export interface DeskRobotStopAll {
  matchKey: string | null;
  byRole: string;
  /** Absent in older logs and from the on-screen button of the OpenArena computer. */
  via?: StopVia;
}

export interface DeskRobotFtcCommand {
  matchKey: string | null;
  station: string;
  team: TeamNumber | null;
  command: 'init' | 'run' | 'stop';
  opModeName: string;
  acked: boolean;
  notifyMs: number | null;
  /** Why OpenArena sent it: auto, transition, resend, go, teleop, or the stop origin. */
  why?: string;
}

export interface DeskRobotFtcState {
  station: string;
  team: TeamNumber | null;
  opModeName: string;
  state: 'init' | 'running' | 'stopped' | 'unknown';
  /** The Robot Controller's event loop state (RUNNING, NOT_STARTED, and the rest), when that changed. */
  robotState?: string;
}

/** The experimental FTC robot-control switch. Never carries the admin code. */
export interface DeskRobotSetting {
  value: 'off' | 'test' | 'on';
  /** How OpenArena reaches the robot: the in-app simulator, or the laptop's own Wi-Fi (Mode D). Null when off. */
  transport: 'sim' | 'udp' | null;
  byRole: string;
  reason: string;
  /** The admin acknowledged that bench tests B0 to B16 have not passed. */
  acknowledgedUnverified: boolean;
  /** Turning on: the admin confirmed a named adult field lead is at the field. Absent in older logs. */
  fieldLeadConfirmed?: boolean;
  /** Mode D only: bench tests on one hub, or practice matches once that hub's bench gate is open. Absent in older logs. */
  purpose?: 'bench' | 'practice';
  /** The bench hub this setting applies to (an opaque key, never a password). Absent in older logs. */
  benchHubKey?: string;
}

export interface DeskRobotFtcTeamStop {
  matchKey: string | null;
  station: string;
  team: TeamNumber | null;
  /** The period the STOP fell in, as the classifier saw it. */
  period: string;
  /** Milliseconds from the station's AUTO START, or null before GO. */
  atMs: number | null;
  kind: 'autoEnd' | 'eStop' | 'noLatch';
  basis: 'flag' | 'timer';
}

/** A change on the hub status panel. Change-driven only; never a telemetry line. */
export interface DeskRobotFtcHub {
  station: string;
  team: TeamNumber | null;
  kind: 'paired' | 'battery' | 'batteryLow' | 'systemError' | 'systemWarning' | 'systemClear';
  robocolVersion?: number | null;
  /** As words, such as "12.0, built September 2026". */
  sdk?: string | null;
  batteryVolts?: number | null;
  /** The hub's own error or warning, at most 200 characters, never a password. */
  message?: string;
}

/** The bench rules checklist, ticked for one hub before any bench test runs. */
export interface DeskRobotBenchRules {
  /** An opaque key for the hub, never its password. */
  hubKey: string;
  hubLabel: string;
  /** The ids of the ticked rules. */
  items: string[];
  byRole: string;
}

/** One bench test result for one hub, run by OpenArena or entered by hand. */
export interface DeskRobotBenchResult {
  hubKey: string;
  hubLabel: string;
  /** Bench test id, such as `B3`. */
  test: string;
  result: 'pass' | 'fail' | 'notRun';
  runId: string | null;
  trials: number | null;
  planTrials: number | null;
  measured: Record<string, number | string | boolean | null>;
  sdk: string | null;
  robocolVersion: number | null;
  rcAppVersion: string | null;
  openArenaVersion: string;
  byRole: string;
  notes?: string;
}

/** The open event was closed from this computer, before another event or the Events home opened. */
export interface DeskEventClosed {
  next: 'open' | 'new' | 'home';
  byRole: string;
  /** Whether a robot STOP was needed and, if so, whether the robot confirmed it. */
  robotStop: 'none' | 'confirmed' | 'unconfirmed';
  matchesAborted: string[];
  sessionsEnded: number;
}

/** This event was opened from the Events home or the File menu. Carries the previous event's key only, never its name. */
export interface DeskEventOpened {
  byRole: string;
  fromEventKey: string | null;
}

/** Another event on this computer was deleted. Carries its key only, never its name. */
export interface DeskEventDeleted {
  /** The deleted event's key, or null when it had none or its settings could not be read. */
  eventKey: string | null;
  /** Copies kept before a restore of that event, deleted with it. */
  copies: number;
  byRole: string;
}

/** A practice match was set up at the desk. */
export interface DeskPracticeOpened {
  matchKey: string;
  byRole: string;
  /** Typed team numbers that are not on the event's team list. */
  unlisted: TeamNumber[];
  /** The practice match this one runs again, or null. */
  repeatOf: string | null;
}

/** A change to the published schedule. Private: the reason may name a person. */
export interface DeskScheduleEdited {
  kind: 'swap' | 'noShow' | 'clearNoShow' | 'withdraw' | 'lateTeam' | 'putBack';
  team: TeamNumber;
  replacement: TeamNumber | null;
  counts: 'zero' | 'notCounted' | null;
  surrogate: boolean;
  matchKeys: string[];
  changes: Array<{ matchKey: string; before: SideTeams[]; after: SideTeams[] }>;
  reason: string;
  byRole: string;
}

export type PracticeOutcome = 'kept' | 'discarded';

/** A fun match with robots ended without a score. Public: the screens say thank you. */
/** The robots of a fun match whose own driver stands within reach of the stop: the whole list each time, empty when it is asked again. */
export interface DeskFunDrivers {
  matchKey: string;
  teams: string[];
  byRole: string;
}
/** Whether a team lends its robot for fun matches, as its sheet says. No line is a no. */
export interface DeskFunLends {
  team: string;
  lends: boolean;
  byRole: string;
}
/** The robots of the last fun match are off this field. */
export interface DeskFunCleared {
  fieldId: string;
  byRole: string;
}
export interface DeskFunEnded {
  matchKey: string;
  byRole: string;
}

/** A practice match was kept or discarded. Public, so every screen drops a discarded one. */
export interface DeskPracticeClosed {
  matchKey: string;
  outcome: PracticeOutcome;
  byRole: string;
}

// ---------------------------------------------------------------------------
// Referee crew (OpenArena private namespace)
//
// Written only at an event that saved a crew. `startedAt` is the match.started
// time of the run a call belongs to, so a call from before a replay is known.
// `placeId` and `refereeId` are ids from the crew; a person's name is never here.
// ---------------------------------------------------------------------------

/** The whole crew setup after a change. Its shape is CrewSetup in @openarena/domain. */
export interface DeskCrewSet {
  setup: Record<string, unknown>;
  byRole: string;
  /** The matches whose review moved from the head referee's tablet to the desk with this. */
  moved?: string[];
}

/** Who stands where on one field, from now on. Written only while no match is open on that field. */
export interface DeskCrewPlaced {
  fieldId: string;
  /** Every place of the field; null when nobody stands there. */
  places: Record<string, string | null>;
  cause: 'start' | 'rotation' | 'swap';
  byRole: string;
}

/** After how many posted matches the referees move on, for one field. 0 means never. */
export interface DeskCrewRotationSet {
  fieldId: string;
  qualification: number;
  playoff: number;
  /** Which way around the field they move. Absent: as before this line, clockwise at first. */
  direction?: 'clockwise' | 'counterclockwise';
  byRole: string;
}

/** A device took the head referee job of one field, with the head referee PIN. */
export interface DeskHeadRefereeClaimed {
  fieldId: string;
  /** A short hash of the device, never its cookie. */
  deviceRef: string;
  /** The device that had the job, or null. */
  takenFrom: string | null;
  byRole: string;
}

export interface DeskHeadRefereeReleased {
  fieldId: string;
  deviceRef: string;
  byRole: string;
}

export type FoulKind = 'minor' | 'major';

/** One foul, full details only. `side` is the side that committed it. */
export interface DeskFoulEntered {
  /** Made by the tablet, so the same foul sent twice counts once. */
  foulId: string;
  matchKey: string;
  startedAt: string;
  side: string;
  kind: FoulKind;
  team: TeamNumber | null;
  /** A rule code from the season's list, or typed words. */
  rule: string | null;
  /** The place it was made at, or `headReferee` or `desk`. It never changes. */
  placeId: string;
  refereeId: string | null;
  /** Seconds since the match started, as the tablet saw them. */
  matchClock: number | null;
}

/** The foul as it is after a change. The log keeps every version. */
export interface DeskFoulChanged {
  foulId: string;
  matchKey: string;
  /** 2 for the first change, then one more each time, also for a removal. */
  version: number;
  side: string;
  kind: FoulKind;
  team: TeamNumber | null;
  rule: string | null;
  byPlace: string;
}

/** A foul was removed, or put back with `removed: false`. */
export interface DeskFoulRemoved {
  foulId: string;
  matchKey: string;
  version: number;
  removed: boolean;
  byPlace: string;
}

/** Count only: the four counts, one event at each Submit. Nothing says who counted what, or when. */
export interface DeskFoulCounted {
  matchKey: string;
  startedAt: string;
  /** By the side that committed them. */
  counts: Record<string, { minor: number; major: number }>;
  byRole: string;
}

/** `ready` and `talk` are the referee's own. `talked` and `without` are the head referee's. `waiting` takes an answer back. */
export type RefereeVote = 'ready' | 'talk' | 'talked' | 'without' | 'waiting';

export interface DeskRefereeVote {
  matchKey: string;
  startedAt: string;
  placeId: string;
  refereeId: string | null;
  vote: RefereeVote;
  /** The place that pressed it, or `headReferee` or `desk`. */
  byPlace: string;
}

export type CardKind = 'warning' | 'yellow' | 'red';

/** A card the head referee gave. The same `cardId` again, with the next version, changes it. Private until the result is posted. */
export interface DeskCardDrafted {
  cardId: string;
  version: number;
  matchKey: string;
  startedAt: string | null;
  side: string;
  /** Null when the alliance gets it, in playoffs. */
  team: TeamNumber | null;
  alliance: number | null;
  /** What was given. That a second yellow is red is worked out, never stored here. */
  card: CardKind;
  rule: string;
  matchClock: number | null;
  /** True when the PIN was typed at the desk for this one card. */
  atDesk?: boolean;
  byRole: string;
}

export interface DeskCardWithdrawn {
  cardId: string;
  matchKey: string;
  reason: string;
  byRole: string;
}

/** Both alliances have a red card: which came first, when the head referee says it is not the order of the record. */
export interface DeskCardRedFirst {
  matchKey: string;
  /** The side that loses, or `same` for the same time: a tie, played again. */
  first: string;
  byRole: string;
}

/** The head referee sent the score to the desk. */
export interface DeskReviewSubmitted {
  matchKey: string;
  startedAt: string;
  /** Of the scores, fouls, cards and disqualifications that were on the page. */
  fingerprint: string;
  byRole: string;
}

export interface DeskReviewTakenBack {
  matchKey: string;
  fingerprint: string;
  /** `changed`: something in it changed after Submit, such as a late call. */
  cause: 'headReferee' | 'desk' | 'changed';
  /** With `desk`. */
  reason?: 'card' | 'score' | 'other';
  text?: string;
  byRole: string;
}

export interface DeskCardAnnounced {
  matchKey: string;
  fingerprint: string;
  byRole: string;
}

/** Somebody told the drivers of a stopped match to stop their robots. A new stop asks again. */
export interface DeskMatchDriversTold {
  matchKey: string;
  byRole: string;
}

export type HoldReason = 'safety' | 'question' | 'other';

/** HOLD EVENT: nothing loads and nothing starts on any field. `reason` is null until the person who pressed says why; saying it writes this event again. */
export interface DeskHoldSet {
  /** The job that holds: `desk` or `headReferee`. */
  heldBy: string;
  reason: HoldReason | null;
}

export interface DeskHoldEnded {
  /** The job that ended it. */
  byRole: string;
}

/** EMERGENCY on a referee or scorer tablet: it calls the desk and stops nothing. A person's name is never in it. */
export interface DeskEmergencyCalled {
  callId: string;
  /** The seat, the station, or the device it came from. */
  from: string;
  /** Where that person stands. */
  label: string;
  fieldId: string | null;
  matchKey: string | null;
  /** Earlier than the event's own time when the tablet had no link. */
  pressedAt: string;
  byRole: string;
}

export interface DeskEmergencyAnswered {
  callId: string;
  byRole: string;
}

// ---------------------------------------------------------------------------
// The map from type name to payload and default visibility
// ---------------------------------------------------------------------------

export interface EventPayloads {
  'log.opened': LogOpened;
  'log.closed': LogClosed;
  'event.mode.set': EventModeSet;
  'source.status': SourceStatus;

  'match.scheduled': MatchScheduled;
  'match.loaded': MatchLoaded;
  'match.started': MatchStarted;
  'match.period': MatchPeriod;
  'match.ended': MatchKeyOnly;
  'match.aborted': MatchAborted;
  'match.committed': MatchKeyOnly;
  'match.posted': MatchKeyOnly;
  'match.unloaded': MatchKeyOnly;

  'score.realtime': ScoreRealtime;
  'score.final': ScoreFinal;
  'score.corrected': ScoreCorrected;

  'schedule.published': SchedulePublished;
  'schedule.changed': ScheduleChanged;
  'schedule.break': ScheduleBreak;
  'schedule.estimate': ScheduleEstimate;
  'schedule.generated': ScheduleGenerated;

  'rankings.updated': RankingsUpdated;

  'alliances.selection.updated': AlliancesSelectionUpdated;
  'alliances.final': AlliancesFinal;
  'alliances.selection.started': AlliancesSelectionStarted;
  'alliances.selection.pick': AlliancesSelectionPick;
  'alliances.selection.undone': AlliancesSelectionUndone;
  'alliances.selection.takingPart': AlliancesSelectionTakingPart;
  'alliances.selection.step': AlliancesSelectionStep;
  'alliances.selection.clock': AlliancesSelectionClock;
  'alliances.rollCall': AlliancesRollCall;
  'alliances.lineup.set': AlliancesLineupSet;
  'playoff.bracket.published': PlayoffBracketPublished;
  'playoff.bracket.advanced': PlayoffBracketAdvanced;
  'playoff.match.dropped': PlayoffMatchDropped;

  'queue.status': QueueStatus;
  'queue.call': QueueCall;
  announcement: Announcement;

  'robot.status': RobotStatus;
  'robot.status.received': RobotStatusReceived;

  'emergency.raised': EmergencyRaised;
  'emergency.cleared': EmergencyCleared;

  'awards.reveal.started': AwardsRevealStarted;
  'awards.revealed': AwardsRevealed;

  'score.scorer.committed': ScoreScorerCommitted;
  'score.review.started': ScoreReviewStarted;
  'score.review.decided': ScoreReviewDecided;
  'foul.entered': FoulEntered;
  'foul.removed': FoulRemoved;
  'card.issued': CardIssued;
  'card.cleared': CardCleared;

  'desk.mode.changed': DeskModeChanged;
  'desk.score.dispute': DeskScoreDispute;
  'desk.event.set': DeskEventSet;
  'desk.settings.applied': DeskSettingsApplied;
  'desk.teams.set': DeskTeamsSet;
  'desk.pits.set': DeskPitsSet;
  'desk.day.saved': DeskDaySaved;
  'desk.day.times': DeskDayTimes;
  'desk.score.stationLost': DeskScoreStationLost;
  'desk.score.dqMarked': DeskScoreDqMarked;
  'desk.score.foulsChecked': DeskScoreFoulsChecked;
  'desk.match.startOverride': DeskMatchStartOverride;
  'desk.backup.restored': DeskBackupRestored;
  'desk.restore.confirmed': DeskRestoreConfirmed;
  'desk.match.resumed': DeskMatchResumed;
  'desk.config.changed': DeskConfigChanged;
  'desk.status.card': DeskStatusCard;
  'desk.ladder.tier': DeskLadderTier;
  'desk.backup.written': DeskBackupWritten;
  'desk.robot.link': DeskRobotLink;
  'desk.robot.enable': DeskRobotEnable;
  'desk.robot.stopAll': DeskRobotStopAll;
  'desk.robot.ftc.command': DeskRobotFtcCommand;
  'desk.robot.ftc.state': DeskRobotFtcState;
  'desk.robot.ftc.teamStop': DeskRobotFtcTeamStop;
  'desk.robot.setting': DeskRobotSetting;
  'desk.robot.ftc.hub': DeskRobotFtcHub;
  'desk.robot.bench.rules': DeskRobotBenchRules;
  'desk.robot.bench.result': DeskRobotBenchResult;
  'desk.event.closed': DeskEventClosed;
  'desk.event.opened': DeskEventOpened;
  'desk.event.deleted': DeskEventDeleted;
  'desk.practice.opened': DeskPracticeOpened;
  'desk.practice.closed': DeskPracticeClosed;
  'desk.fun.drivers': DeskFunDrivers;
  'desk.fun.ended': DeskFunEnded;
  'desk.fun.lends': DeskFunLends;
  'desk.fun.cleared': DeskFunCleared;
  'desk.schedule.edited': DeskScheduleEdited;
  'desk.crew.set': DeskCrewSet;
  'desk.crew.placed': DeskCrewPlaced;
  'desk.crew.rotationSet': DeskCrewRotationSet;
  'desk.headReferee.claimed': DeskHeadRefereeClaimed;
  'desk.headReferee.released': DeskHeadRefereeReleased;
  'desk.foul.entered': DeskFoulEntered;
  'desk.foul.changed': DeskFoulChanged;
  'desk.foul.removed': DeskFoulRemoved;
  'desk.foul.counted': DeskFoulCounted;
  'desk.referee.vote': DeskRefereeVote;
  'desk.card.drafted': DeskCardDrafted;
  'desk.card.withdrawn': DeskCardWithdrawn;
  'desk.card.redFirst': DeskCardRedFirst;
  'desk.card.announced': DeskCardAnnounced;
  'desk.review.submitted': DeskReviewSubmitted;
  'desk.review.takenBack': DeskReviewTakenBack;
  'desk.match.driversTold': DeskMatchDriversTold;
  'desk.match.goalFirst': DeskMatchGoalFirst;
  'desk.hold.set': DeskHoldSet;
  'desk.hold.ended': DeskHoldEnded;
  'desk.emergency.called': DeskEmergencyCalled;
  'desk.emergency.answered': DeskEmergencyAnswered;
}

export type EventType = keyof EventPayloads;

/** A fully typed envelope for one catalog type. */
export type EventOf<T extends EventType> = Envelope<T, EventPayloads[T]>;

/** Any envelope in the catalog, as a discriminated union on `type`. */
export type CatalogEvent = { [T in EventType]: EventOf<T> }[EventType];

/**
 * Visibility each type must be written with. `null` means the writer chooses
 * (Kinetic writes `team` for its own banners; OpenArena writes `public`).
 */
export const TYPE_VISIBILITY: Record<EventType, Visibility | null> = {
  'log.opened': null,
  'log.closed': null,
  'event.mode.set': 'public',
  'source.status': null,
  'match.scheduled': null,
  'match.loaded': null,
  'match.started': null,
  'match.period': null,
  'match.ended': null,
  'match.aborted': null,
  'match.committed': null,
  'match.posted': null,
  'match.unloaded': null,
  'score.realtime': null,
  'score.final': null,
  'score.corrected': null,
  'schedule.published': null,
  'schedule.changed': null,
  'schedule.break': null,
  'schedule.estimate': null,
  'schedule.generated': 'private',
  'rankings.updated': null,
  'alliances.selection.updated': null,
  'alliances.final': null,
  'alliances.selection.started': 'public',
  'alliances.selection.pick': 'public',
  'alliances.selection.undone': 'public',
  'alliances.selection.takingPart': 'public',
  'alliances.selection.step': 'public',
  'alliances.selection.clock': 'public',
  'alliances.rollCall': 'public',
  'alliances.lineup.set': 'public',
  'playoff.bracket.published': 'public',
  'playoff.bracket.advanced': 'public',
  'playoff.match.dropped': 'public',
  'queue.status': null,
  'queue.call': null,
  announcement: null,
  'robot.status': null,
  'robot.status.received': null,
  'emergency.raised': null,
  'emergency.cleared': null,
  'awards.reveal.started': null,
  'awards.revealed': null,
  'score.scorer.committed': 'private',
  'score.review.started': 'public',
  'score.review.decided': 'public',
  'foul.entered': 'private',
  'foul.removed': 'private',
  'card.issued': 'public',
  'card.cleared': 'public',
  'desk.mode.changed': 'private',
  'desk.score.dispute': 'private',
  'desk.event.set': 'private',
  'desk.settings.applied': 'private',
  'desk.teams.set': 'private',
  'desk.pits.set': 'private',
  'desk.day.saved': 'private',
  'desk.day.times': 'public',
  'desk.score.stationLost': 'private',
  'desk.score.dqMarked': 'private',
  'desk.score.foulsChecked': 'private',
  'desk.match.startOverride': 'private',
  'desk.backup.restored': 'private',
  'desk.restore.confirmed': 'private',
  'desk.match.resumed': 'private',
  'desk.config.changed': 'private',
  'desk.status.card': 'public',
  'desk.ladder.tier': 'private',
  'desk.backup.written': 'private',
  'desk.robot.link': 'private',
  'desk.robot.enable': 'private',
  'desk.robot.stopAll': 'private',
  'desk.robot.ftc.command': 'private',
  'desk.robot.ftc.state': 'private',
  'desk.robot.ftc.teamStop': 'private',
  'desk.robot.setting': 'private',
  'desk.robot.ftc.hub': 'private',
  'desk.robot.bench.rules': 'private',
  'desk.robot.bench.result': 'private',
  'desk.event.closed': 'private',
  'desk.event.opened': 'private',
  'desk.event.deleted': 'private',
  'desk.practice.opened': 'private',
  'desk.practice.closed': 'public',
  'desk.fun.drivers': 'private',
  'desk.fun.ended': 'public',
  'desk.fun.lends': 'private',
  'desk.fun.cleared': 'private',
  'desk.schedule.edited': 'private',
  'desk.crew.set': 'private',
  'desk.crew.placed': 'private',
  'desk.crew.rotationSet': 'private',
  'desk.headReferee.claimed': 'private',
  'desk.headReferee.released': 'private',
  'desk.foul.entered': 'private',
  'desk.foul.changed': 'private',
  'desk.foul.removed': 'private',
  'desk.foul.counted': 'private',
  'desk.referee.vote': 'private',
  'desk.card.drafted': 'private',
  'desk.card.withdrawn': 'private',
  'desk.card.redFirst': 'private',
  'desk.card.announced': 'private',
  'desk.review.submitted': 'private',
  'desk.review.takenBack': 'private',
  'desk.match.driversTold': 'private',
  'desk.match.goalFirst': 'public',
  'desk.hold.set': 'private',
  'desk.hold.ended': 'private',
  'desk.emergency.called': 'private',
  'desk.emergency.answered': 'private',
};

/** Every catalog type name. */
export const EVENT_TYPES = Object.keys(TYPE_VISIBILITY) as EventType[];

/** Required payload keys per catalog type, for the validator. */
export const REQUIRED_DATA_KEYS: Record<EventType, readonly string[]> = {
  'log.opened': ['writer', 'writerVersion', 'mode'],
  'log.closed': ['reason'],
  'event.mode.set': ['fieldMode', 'official', 'reason'],
  'source.status': ['source', 'state', 'lastGoodAt'],
  'match.scheduled': ['matchKey', 'level', 'number', 'fieldId', 'scheduledStart', 'sides'],
  'match.loaded': ['matchKey', 'fieldId', 'sides', 'isReplay'],
  'match.started': ['matchKey', 'fieldId'],
  'match.period': ['matchKey', 'period', 'startsAt'],
  'match.ended': ['matchKey'],
  'match.aborted': ['matchKey'],
  'match.committed': ['matchKey'],
  'match.posted': ['matchKey'],
  'match.unloaded': ['matchKey'],
  'score.realtime': ['matchKey', 'sides'],
  'score.final': ['matchKey', 'official', 'sides'],
  'score.corrected': ['matchKey', 'official', 'sides', 'reason', 'supersedes'],
  'schedule.published': ['level', 'matches'],
  'schedule.changed': ['matchKey', 'scheduledStart', 'previousStart'],
  'schedule.break': ['kind', 'startsAt', 'endsAt', 'label'],
  'schedule.estimate': ['matchKey', 'estimatedStart', 'method'],
  'schedule.generated': ['level', 'method', 'seed', 'matchesPerTeam', 'draftId'],
  'rankings.updated': ['asOfMatch', 'official', 'rows'],
  'alliances.selection.updated': ['alliances', 'available', 'onClock'],
  'alliances.final': ['alliances'],
  'alliances.selection.started': ['allianceCount', 'picksPerAlliance', 'rules'],
  'alliances.selection.pick': ['alliance', 'team', 'pickNumber', 'response'],
  'alliances.selection.undone': ['supersedes'],
  'alliances.selection.takingPart': ['team', 'takingPart'],
  'alliances.selection.step': ['kind', 'clock'],
  'alliances.selection.clock': ['clock'],
  'alliances.rollCall': [],
  'alliances.lineup.set': ['alliance', 'teams'],
  'playoff.bracket.published': ['format', 'series'],
  'playoff.bracket.advanced': ['seriesId', 'winner'],
  'playoff.match.dropped': ['matchKey', 'seriesId'],
  'queue.status': ['matchKey', 'state'],
  'queue.call': ['matchKeys', 'message'],
  announcement: ['text', 'audience'],
  'robot.status': ['team', 'state', 'expiresAt'],
  'robot.status.received': ['team', 'ref', 'shown'],
  'emergency.raised': ['kind', 'message', 'raisedBy'],
  'emergency.cleared': ['kind', 'clearedBy'],
  'awards.reveal.started': ['award'],
  'awards.revealed': ['award', 'winners'],
  'score.scorer.committed': ['matchKey', 'side', 'scorerRole', 'rev', 'pack'],
  'score.review.started': ['matchKey', 'reviewerRole'],
  'score.review.decided': ['matchKey', 'decision', 'reviewerRole'],
  'foul.entered': ['matchKey', 'side', 'foul', 'count', 'refereeRole', 'matchClock'],
  'foul.removed': ['matchKey', 'ref', 'refereeRole'],
  'card.issued': ['team', 'card', 'refereeRole'],
  'card.cleared': ['team', 'card', 'ref', 'refereeRole'],
  'desk.mode.changed': ['byRole', 'afterMatch'],
  'desk.score.dispute': ['matchKey', 'team', 'state'],
  'desk.event.set': ['settings', 'byRole'],
  'desk.settings.applied': ['changes', 'byRole'],
  'desk.teams.set': ['teams', 'byRole'],
  'desk.day.saved': ['rev', 'plan', 'change', 'byRole'],
  'desk.day.times': ['rev', 'changes'],
  'desk.pits.set': ['action', 'areas', 'placements', 'seed', 'teams', 'byRole'],
  'desk.score.stationLost': ['matchKey', 'stationId', 'reason', 'byRole'],
  'desk.score.dqMarked': ['matchKey', 'team', 'marked', 'byRole'],
  'desk.score.foulsChecked': ['matchKey', 'checked', 'byRole'],
  'desk.match.startOverride': ['matchKey', 'missing', 'byRole'],
  'desk.backup.restored': ['fromLabel', 'throughSeq'],
  'desk.restore.confirmed': ['nextMatch', 'byRole'],
  'desk.match.resumed': ['matchKey', 'byRole'],
  'desk.config.changed': ['section', 'byRole'],
  'desk.status.card': ['kind', 'message', 'returnAt'],
  'desk.ladder.tier': ['domain', 'tier', 'reason'],
  'desk.backup.written': ['locationLabel', 'throughSeq', 'ok'],
  'desk.robot.link': ['station', 'team', 'state'],
  'desk.robot.enable': ['matchKey', 'station', 'team', 'enabled', 'reason'],
  'desk.robot.stopAll': ['matchKey', 'byRole'],
  'desk.robot.ftc.command': ['matchKey', 'station', 'team', 'command', 'opModeName', 'acked', 'notifyMs'],
  'desk.robot.ftc.state': ['station', 'team', 'opModeName', 'state'],
  'desk.robot.ftc.teamStop': ['matchKey', 'station', 'team', 'period', 'atMs', 'kind', 'basis'],
  'desk.robot.setting': ['value', 'transport', 'byRole', 'reason', 'acknowledgedUnverified'],
  'desk.robot.ftc.hub': ['station', 'team', 'kind'],
  'desk.robot.bench.rules': ['hubKey', 'items', 'byRole'],
  'desk.robot.bench.result': ['hubKey', 'test', 'result', 'measured', 'openArenaVersion', 'byRole'],
  'desk.event.closed': ['next', 'byRole', 'robotStop', 'matchesAborted', 'sessionsEnded'],
  'desk.event.opened': ['byRole', 'fromEventKey'],
  'desk.event.deleted': ['eventKey', 'copies', 'byRole'],
  'desk.practice.opened': ['matchKey', 'byRole', 'unlisted', 'repeatOf'],
  'desk.practice.closed': ['matchKey', 'outcome', 'byRole'],
  'desk.fun.drivers': ['matchKey', 'teams', 'byRole'],
  'desk.fun.ended': ['matchKey', 'byRole'],
  'desk.fun.lends': ['team', 'lends', 'byRole'],
  'desk.fun.cleared': ['fieldId', 'byRole'],
  'desk.schedule.edited': ['kind', 'team', 'matchKeys', 'changes', 'reason', 'byRole'],
  'desk.crew.set': ['setup', 'byRole'],
  'desk.crew.placed': ['fieldId', 'places', 'cause', 'byRole'],
  'desk.crew.rotationSet': ['fieldId', 'qualification', 'playoff', 'byRole'],
  'desk.headReferee.claimed': ['fieldId', 'deviceRef', 'takenFrom', 'byRole'],
  'desk.headReferee.released': ['fieldId', 'deviceRef', 'byRole'],
  'desk.foul.entered': ['foulId', 'matchKey', 'startedAt', 'side', 'kind', 'team', 'rule', 'placeId', 'refereeId', 'matchClock'],
  'desk.foul.changed': ['foulId', 'matchKey', 'version', 'side', 'kind', 'team', 'rule', 'byPlace'],
  'desk.foul.removed': ['foulId', 'matchKey', 'version', 'removed', 'byPlace'],
  'desk.foul.counted': ['matchKey', 'startedAt', 'counts', 'byRole'],
  'desk.referee.vote': ['matchKey', 'startedAt', 'placeId', 'refereeId', 'vote', 'byPlace'],
  'desk.card.drafted': ['cardId', 'version', 'matchKey', 'startedAt', 'side', 'team', 'alliance', 'card', 'rule', 'matchClock', 'byRole'],
  'desk.card.withdrawn': ['cardId', 'matchKey', 'reason', 'byRole'],
  'desk.card.redFirst': ['matchKey', 'first', 'byRole'],
  'desk.card.announced': ['matchKey', 'fingerprint', 'byRole'],
  'desk.review.submitted': ['matchKey', 'startedAt', 'fingerprint', 'byRole'],
  'desk.review.takenBack': ['matchKey', 'fingerprint', 'cause', 'byRole'],
  'desk.match.driversTold': ['matchKey', 'byRole'],
  'desk.match.goalFirst': ['matchKey', 'startedAt', 'first', 'by', 'byRole'],
  'desk.hold.set': ['heldBy', 'reason'],
  'desk.hold.ended': ['byRole'],
  'desk.emergency.called': ['callId', 'from', 'label', 'fieldId', 'matchKey', 'pressedAt', 'byRole'],
  'desk.emergency.answered': ['callId', 'byRole'],
};

/** True when `type` is in this catalog (shared or desk). */
export function isCatalogType(type: string): type is EventType {
  return Object.prototype.hasOwnProperty.call(TYPE_VISIBILITY, type);
}
