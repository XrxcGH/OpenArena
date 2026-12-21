/**
 * Schedule generation inputs and outputs. A generated schedule is a private
 * draft until the admin publishes it.
 */

import type { BreakKind, TeamNumber } from '@openarena/event-log';
import type { MatchLevel } from '@openarena/schemas';
import type { NoShowCount, ScheduledMatch } from './match.js';

export interface ScheduleBreakDefinition {
  kind: BreakKind;
  startsAt: string;
  endsAt: string;
  label: string;
}

export interface ScheduleRequest {
  level: MatchLevel;
  teams: TeamNumber[];
  matchesPerTeam: number;
  /** Field ids matches rotate across. */
  fieldIds: string[];
  /** Seconds from one match start to the next on one field. */
  cycleTimeSec: number;
  startAt: string;
  breaks: ScheduleBreakDefinition[];
  /** Minimum matches between one team's appearances. */
  minGapMatches: number;
  /** Generation is reproducible from this seed. */
  seed: string;
}

export type QualityRuleId =
  | 'equalMatches'
  | 'minTurnaround'
  | 'partnerRepeats'
  | 'opponentRepeats'
  | 'sideBalance'
  | 'surrogates';

export interface QualityCheck {
  rule: QualityRuleId;
  passed: boolean;
  /** Plain sentence shown on screen before publishing. */
  says: string;
  /** Worst value found, for the report. */
  worst?: number;
}

export interface ScheduleDraft {
  draftId: string;
  seed: string;
  method: string;
  request: ScheduleRequest;
  matches: ScheduledMatch[];
  quality: QualityCheck[];
}

export type ScheduleEditKind = 'swap' | 'noShow' | 'clearNoShow' | 'withdraw' | 'lateTeam';

/** One change to the published schedule, as the log recorded it. The reason is private. */
export interface ScheduleEdit {
  seq: number;
  at: string;
  kind: ScheduleEditKind;
  team: TeamNumber;
  replacement: TeamNumber | null;
  counts: NoShowCount | null;
  surrogate: boolean;
  matchKeys: string[];
  reason: string;
  byRole: string;
}
