/**
 * Season packs: versioned game rules as data. Every value comes from published
 * game materials, in Groundwork's own words with rule numbers; nothing is
 * guessed before a game is published.
 *
 * The scoring schema is declarative so one evaluator (in @openarena/domain)
 * scores every game: fields say what scorers enter, how many points each unit
 * is worth, and which side the points go to; aggregates name the sums that
 * ranking points and tiebreakers read.
 */

import type { MatchLevel } from './profile.js';

// ---------------------------------------------------------------------------
// Timing
// ---------------------------------------------------------------------------

export interface Period {
  /** Unique within the pack; written as `match.period`. */
  id: string;
  label: string;
  /** The name of the points filed under this period, when they cover more than the period itself. Absent: the label. The clock never uses it. */
  scoreLabel?: string;
  /** Elapsed seconds from match start. */
  startSec: number;
  endSec: number;
  /** Which robot phase this period belongs to, for robot control and cues. Null when robots must be still. */
  robotPhase: 'auto' | 'teleop' | null;
  /** False when robots may not move under power in this period (a transition). */
  poweredMovement?: boolean;
}

export interface ClockAxis {
  direction: 'down' | 'up';
  /** Where the displayed clock reads 0. */
  zeroAt: 'matchEnd' | 'matchStart';
  /** Seconds the displayed clock covers (for example 150 when a transition is skipped). */
  playSeconds: number;
  /** Periods the main clock does not count through; they show their own countdown. */
  skipsPeriods?: string[];
}

export interface SoundCue {
  id: string;
  /** Elapsed seconds from match start; negative for a pre-start countdown; null for event-driven cues (abort). */
  atSec: number | null;
  /** What the cue is, in words, such as "Match start". */
  label: string;
  /** Bundled sound asset id, or null when no sound file ships yet. */
  assetRef: string | null;
  optional?: boolean;
  /** The sound the program's own field software plays here, described in words, for matching a bundled asset. */
  cue?: string;
}

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------

/** Where a scoring field is entered: once per robot station, once per side, or once per shared field element. */
export type FieldScope = 'robot' | 'side' | 'field';

export type FieldKind = 'boolean' | 'count' | 'choice';

/**
 * Who the points go to.
 * - `self`: the side the value was entered for (robot and side scope).
 * - `opponent`: every other side (fouls credited to the opponent).
 * - `choice`: the side named by this field's own choice value (field scope).
 * - `owner`: the side named by another choice field at the same instance (field scope).
 */
export type Credit =
  | { to: 'self' }
  | { to: 'opponent' }
  | { to: 'choice' }
  | { to: 'owner'; ownerField: string };

export interface ScoringField {
  id: string;
  label: string;
  scope: FieldScope;
  kind: FieldKind;
  /** For `field` scope: how many instances (for example 4 shared goals). */
  instances?: number;
  min?: number;
  max?: number;
  /** For `choice`: allowed values. Side ids from the profile plus `none`. */
  choices?: string[];
  /** Points per unit: per count, per true boolean, or per choice award. Zero for fields that only name an owner. */
  points: number;
  credit: Credit;
  /** Period id the points belong to, or `any`. Aggregates can sum by period. */
  period: string;
  /** Free tags aggregates select by, such as `foul`. */
  tags?: string[];
  /** When scorers enter it. */
  entry: 'endOfAuto' | 'endOfMatch' | 'live' | 'headReferee';
  ruleRef?: string;
}

/** Selects scoring fields for an aggregate. All present conditions must hold. */
export interface FieldSelector {
  field?: string;
  tag?: string;
  period?: string;
  excludeTag?: string;
}

export interface Aggregate {
  id: string;
  label: string;
  /** `points` sums credited points; `count` sums entered units credited to the side. */
  measure: 'points' | 'count';
  /** Union of selectors; empty means every field. */
  select: FieldSelector[];
}

export interface ScoringSchema {
  fields: ScoringField[];
  /** Must include `total`. Common ids: `totalNoFouls`, `autoPoints`. */
  aggregates: Aggregate[];
}

// ---------------------------------------------------------------------------
// Ranking
// ---------------------------------------------------------------------------

export type RankingPointRule =
  | { id: string; label: string; rp: number; when: 'win' | 'tie' | 'loss'; phrase: string; ruleRef?: string }
  | {
      id: string;
      label: string;
      rp: number;
      when: 'threshold';
      aggregate: string;
      /** Thresholds by event tier; `standard` is required. Null means "not published yet". */
      atLeast: Record<string, number | null> & { standard: number };
      phrase: string;
      ruleRef?: string;
    };

export type TiebreakerKey =
  | { kind: 'rankingScore' }
  | { kind: 'average'; aggregate: string }
  | { kind: 'total'; aggregate: string }
  | { kind: 'max'; aggregate: string }
  | { kind: 'random' };

export interface Tiebreaker {
  id: string;
  label: string;
  key: TiebreakerKey;
  order: 'desc' | 'asc' | 'random';
  ruleRef?: string;
}

export interface RankingRules {
  /** `averageRp`: ranking score is average RP per counted match; `totalRp`: the sum. */
  method: 'averageRp' | 'totalRp';
  rankingPointRules: RankingPointRule[];
  /** Ordered sort keys after the ranking score. The first is normally `rankingScore`. */
  tiebreakers: Tiebreaker[];
  /** Surrogate appearances do not count toward the team's ranking. */
  excludeSurrogate: boolean;
  /** A disqualified team counts 0 for every key in that match. */
  dqCountsZero: boolean;
}

// ---------------------------------------------------------------------------
// Cards, schedule, alliances, playoffs
// ---------------------------------------------------------------------------

export interface CardRules {
  cards: Array<{ id: string; label: string }>;
  /** This many of the first card in one phase become the second (two yellows make a red). */
  escalateCount: number;
  carryForward: boolean;
  /** Levels at whose end warnings and cards clear. */
  clearAfter: MatchLevel[];
  /** In playoffs a card applies to the whole alliance. */
  playoffAppliesToAlliance: boolean;
  ruleRef?: string;
}

export interface ScheduleRules {
  matchesPerTeamDefault: number;
  matchesPerTeamOptions: number[];
  /** Minimum minutes from one result to the same team's next expected start. */
  minTurnaroundMin: number;
  /** The same minimum for playoff matches, when the rules give a different one. */
  playoffMinTurnaroundMin?: number;
  /** Which of a surrogate team's matches is the surrogate appearance (1-based). */
  surrogateMatchIndex: number | null;
  /** Generator priorities, highest first, in plain words. */
  priorities: string[];
  ruleRef?: string;
}

export interface AllianceRules {
  /** Teams on an alliance, including the captain. */
  size: number;
  picksPerAlliance: number;
  captainPromotion: boolean;
  /** A team that declines cannot be picked later. */
  declinedCannotBePicked: boolean;
  backups: boolean;
  /** True when the playoffs go on with an alliance short of teams (FTC 13.7.1). Absent: every alliance must be complete. */
  incompleteAlliances?: boolean;
  /** [minTeams, maxTeams, allianceCount] rows. */
  allianceCountByTeams: Array<[number, number, number]>;
  /** [minTeams, maxTeams, allianceCount] rows where the manual forms a count this pack has no playoff format for. */
  manualCountsWithoutBracket?: Array<[number, number, number]>;
}

export type SlotRef = { seed: number } | { winnerOf: string } | { loserOf: string };

export interface BracketMatch {
  id: string;
  label: string;
  red: SlotRef;
  blue: SlotRef;
  /** True for a final match played only if needed. */
  ifNeeded?: boolean;
  /** True for a final played after Final 3 because no alliance has two wins yet. */
  overtime?: boolean;
  /** Place awarded to the loser, when the loser is out (for example 3). */
  loserPlace?: number;
}

/** How the finals end, from the season's manual. */
export interface FinalsRule {
  /**
   * `secondLoss`: an alliance is out at its second loss of the whole bracket, so a second final is played only when
   * the lower bracket alliance wins the first. `twoWins`: first to win two finals, whatever was lost before them.
   */
  endsWhen: 'secondLoss' | 'twoWins';
  /** A tied final counts for neither alliance and is not replayed. Overtime matches are never left tied. */
  tiesStand?: boolean;
}

/** One step for breaking a tied playoff match: the alliance with more of an aggregate wins. */
export interface PlayoffTiebreaker {
  id: string;
  /** In words that follow "Blue wins on", such as "major foul points". */
  label: string;
  aggregate: string;
  ruleRef?: string;
}

export interface PlayoffFormat {
  id: string;
  label: string;
  alliances: number;
  kind: 'doubleElimination' | 'singleElimination' | 'bestOf';
  /** Ties replay until there is a winner when true, once `playoffTiebreakers` leave them level. */
  tiesReplay: boolean;
  /** Required for `doubleElimination` and `bestOf`. Absent only in a bracket an earlier version published. */
  finals?: FinalsRule;
  matches: BracketMatch[];
  ruleRef?: string;
}

// ---------------------------------------------------------------------------
// The pack
// ---------------------------------------------------------------------------

export interface SeasonPack {
  packId: string;
  programId: string;
  /** For example "2026-27". */
  seasonLabel: string;
  /** Both numbers stored explicitly; adapters never derive one from the other. */
  seasonNumbers: { startYear: number; endYear: number; bySource?: Record<string, number> };
  gameName: string;
  /** True for a made-up game used for demos and tests. */
  fictional: boolean;
  /** The game manual revision the values were read from. */
  manualVersion: string | null;
  periods: Period[];
  clockAxis: ClockAxis;
  sounds: SoundCue[];
  /** Station ids in order, such as red1, red2, blue1, blue2. */
  stations: string[];
  scoringSchema: ScoringSchema;
  ranking: RankingRules;
  cardRules: CardRules;
  schedule: ScheduleRules;
  alliances: AllianceRules | null;
  playoffFormats: PlayoffFormat[];
  /** In order, what breaks a tied playoff match before it is replayed. Absent when the season replays every tie. */
  playoffTiebreakers?: PlayoffTiebreaker[];
  /** Event tiers the thresholds know, `standard` first. */
  eventTiers: string[];
  fieldResetSec: number;
  explainerSlides?: Array<{ id: string; title: string; body: string }>;
  triviaBankRef?: string | null;
  sourceMappings?: Record<string, unknown>;
  /**
   * Readings of the rules that no official ruling has confirmed yet, in plain
   * sentences. Shown on the approval sheet so an admin sees them before an event.
   */
  openItems?: string[];
  /** SHA-256 of the pack's canonical JSON without this member (see packDigest). */
  digest?: string;
}

/** Match length in seconds, from the last period's end. */
export function matchLengthSec(pack: Pick<SeasonPack, 'periods'>): number {
  return pack.periods.reduce((max, p) => Math.max(max, p.endSec), 0);
}

/** The period at an elapsed time, or null outside the match. */
export function periodAt(pack: Pick<SeasonPack, 'periods'>, elapsedSec: number): Period | null {
  return pack.periods.find((p) => elapsedSec >= p.startSec && elapsedSec < p.endSec) ?? null;
}

export interface RobotPhaseTimes {
  /** End of the last AUTO period, in seconds from match start; null when the game has no AUTO. */
  autoEndSec: number | null;
  /** Start of the first TELEOP period; null when the game has no TELEOP. */
  teleopStartSec: number | null;
  matchEndSec: number;
}

/**
 * Where robot phases change, read from the periods' `robotPhase`, so robot
 * control and cues never carry a game's timing of their own. With an 8 s
 * transition after a 30 s AUTO this gives 30 and 38.
 */
export function robotPhaseTimes(pack: Pick<SeasonPack, 'periods'>): RobotPhaseTimes {
  const auto = pack.periods.filter((p) => p.robotPhase === 'auto');
  const teleop = pack.periods.find((p) => p.robotPhase === 'teleop');
  return {
    autoEndSec: auto.length > 0 ? Math.max(...auto.map((p) => p.endSec)) : null,
    teleopStartSec: teleop ? teleop.startSec : null,
    matchEndSec: matchLengthSec(pack),
  };
}
