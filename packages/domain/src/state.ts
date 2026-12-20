/**
 * The state shape the core's reducer folds from the log, and that every
 * surface and the operator UI read. It must be JSON (no Maps, no Dates) so
 * replaying a log twice gives byte-identical canonical JSON.
 *
 * Each top-level key is a slice owned by one reducer slice in the core
 * (apps/core/src/state/slices). Add new keys rather than reshaping others.
 */

import type { FieldMode, LogMode } from '@fieldside/event-log';
import type { EmergencyState, StatusCardState } from './emergency.js';
import type { MatchState, ScheduledMatch } from './match.js';
import type { CardRecord, Correction, Dispute, MatchResult, Standings } from './results.js';
import type { LatchScope } from './robot.js';
import type { StationEntry } from './scoring.js';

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
}

export interface MatchesSlice {
  /** Every known match by key. */
  byKey: Record<string, MatchRecord>;
  /** Published order of match keys. */
  order: string[];
  /** The match currently on each field, by field id. */
  onField: Record<string, string | null>;
}

export interface ScoringSlice {
  /** Latest entry per match and station: byMatch[matchKey][stationId]. */
  entries: Record<string, Record<string, StationEntry>>;
  /** Committed results by match key (the latest score.final or score.corrected). */
  results: Record<string, MatchResult>;
  corrections: Correction[];
  disputes: Dispute[];
  cards: CardRecord[];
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
}

export interface RobotSlice {
  stations: Record<string, RobotStationState>;
  lastStopAllAt: string | null;
  setting: RobotControlSettingState;
}

export interface FieldsideState {
  meta: MetaSlice;
  mode: ModeSlice;
  matches: MatchesSlice;
  scoring: ScoringSlice;
  rankings: RankingsSlice;
  alerts: AlertsSlice;
  robot: RobotSlice;
}

export function initialState(): FieldsideState {
  return {
    meta: { stream: null, lastSeq: 0, lastEventId: null, lastAt: null, logMode: null, writerVersion: null, program: null, eventKey: null },
    mode: { fieldMode: null, fieldSystem: null, official: false, changedAt: null },
    matches: { byKey: {}, order: [], onField: {} },
    scoring: { entries: {}, results: {}, corrections: [], disputes: [], cards: [] },
    rankings: { standings: null },
    alerts: { emergency: null, statusCard: null },
    robot: { stations: {}, lastStopAllAt: null, setting: { value: 'off', transport: null, acknowledgedUnverified: false, changedAt: null } },
  };
}
