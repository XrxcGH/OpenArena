/**
 * In all-in-one mode a result becomes the event's record only when the head
 * referee panel commits it (`score.final`, `official: true`, source
 * `openarena`). A committed score changes only through an audited correction.
 */

import type { MatchOutcome, MatchResultFlag, TeamNumber } from '@openarena/event-log';
import type { MatchBreakdown, SidePart } from './scoring.js';
import type { CommittedCard } from './allinone/crew-views.js';

export interface SideResult {
  id: string;
  teams: TeamNumber[];
  score: number;
  /** Teams disqualified from this match (0 points and 0 RP for that team). */
  disqualified: TeamNumber[];
  /** Teams playing as surrogates (not counted for their ranking). */
  surrogates: TeamNumber[];
  /** Ranking points per team-side this match, by rule id. */
  rankingPoints: Record<string, number>;
  /** Aggregates from the evaluator, for tiebreakers. */
  aggregates: Record<string, number>;
  /**
   * Points by part (each period, then `penalty`), worked out from the
   * breakdown with the event's pack when public state is built. Absent in the
   * log, for a result with no breakdown, and when no pack is loaded.
   */
  parts?: SidePart[];
}

export interface MatchResult {
  matchKey: string;
  /** Id of the score.final or score.corrected event this came from. */
  eventId: string;
  official: boolean;
  source: string;
  sides: SideResult[];
  /** What the score says. Absent for table play. */
  result?: MatchResultFlag;
  /** Who won, when a disqualification or a tiebreaker and not the score decided a playoff match. Read it before `result`. */
  outcome?: MatchOutcome;
  breakdown: MatchBreakdown;
  committedAt: string;
  /** Present on a corrected result: the event id it replaced. */
  supersedes?: string;
  /** Teams a correction took a disqualification back from: a no-show among them was there after all. Absent when none. */
  wasThere?: TeamNumber[];
  /** Yellow and red cards of this match. Absent without a crew. */
  cards?: CommittedCard[];
  /** The scores as played, by side, when a red card made one 0. */
  playedScores?: Record<string, number>;
}

/** One value a correction changed: a flat breakdown path, or `<side>.disqualified`. */
export interface CorrectionChange {
  path: string;
  before: string | number | boolean | null;
  after: string | number | boolean | null;
}

/** A correction to a committed score: Official role, a written reason, before and after. */
export interface Correction {
  matchKey: string;
  eventId: string;
  supersedes: string;
  reason: string;
  byRole: string;
  at: string;
  beforeScores: Record<string, number>;
  afterScores: Record<string, number>;
  /** Every value the correction changed, and any change to a side's disqualified teams. Absent in states reduced before this field. */
  changes?: CorrectionChange[];
  /** True when the second confirmation was needed and given (after the next match started, or after alliance selection). */
  secondConfirmation: boolean;
}

export type DisputeState = 'disputed' | 'upheld' | 'corrected';

export interface Dispute {
  matchKey: string;
  team: TeamNumber;
  state: DisputeState;
  at: string;
}

export interface CardRecord {
  team: TeamNumber;
  card: string;
  matchKey: string | null;
  eventId: string;
  cleared: boolean;
}

/** One team's row in the standings. Tiebreaker values are keyed by the pack's tiebreaker ids. */
export interface RankingRow {
  rank: number;
  team: TeamNumber;
  matchesCounted: number;
  wins: number;
  losses: number;
  ties: number;
  rankingScore: number;
  tiebreakers: Record<string, number>;
}

export interface Standings {
  asOfMatch: string | null;
  official: boolean;
  rows: RankingRow[];
  /** Seed for the random tiebreaker, stored so a restore or a re-rank gives the same order. */
  randomSeed: string;
}

/** Label for any result entered at the desk where another system is the record. */
export function unofficialLabel(recordSystem: string): string {
  return `Unofficial, entered at the desk; see ${recordSystem}`;
}

/** Label for a result copied from an official system. */
export function copiedLabel(recordSystem: string): string {
  return `Copied from ${recordSystem}; the official result is there`;
}

/** The record line every standings, results, and bracket surface carries in all-in-one mode. */
export const RECORD_LINE = 'Results recorded by OpenArena for this event';

/** The line every practice score carries, on screens, tablets, and the desk. */
export const PRACTICE_LINE = 'Practice. Not an official result.';

/** Words for a live comparison before an authoritative final. Never "Winner". */
export function liveComparisonWord(scores: number[]): 'Leading' | 'Level' {
  const [a, b] = [...scores].sort((x, y) => y - x);
  return a !== undefined && b !== undefined && a === b ? 'Level' : 'Leading';
}
