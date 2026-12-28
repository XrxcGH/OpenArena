/** The event's settings (event.json) and the machine's settings. The wizard cannot finish while a setting with no default is null. */

import type { FieldMode } from '@openarena/event-log';
import type { CrowdSettings } from './crowd.js';

/** Linked: a field system runs the field and OpenArena only reads it. All-in-one: OpenArena schedules, times, and scores. */
export type FieldSystemMode = FieldMode;

/**
 * Robot control for this event. `off` is the default and the only value until
 * every gate passes. `test` is adults only (staged safety tests); `on` is the
 * only value under which students drive under robot control.
 */
export type RobotControlSetting = 'off' | 'test' | 'on';

/** Who hosts the event. Robot control needs a Groundwork in-house event. */
export type HostKind = 'groundworkInHouse' | 'groundworkPublic' | 'teamHostedPractice' | 'otherHost';

export interface FieldDefinition {
  fieldId: string;
  label: string;
}

export interface TableDefinition {
  tableId: string;
  label: string;
}

/** Where OpenArena listens. Nothing is served beyond these interfaces. */
export type NetworkCategory = 'production' | 'venue' | 'teamFacing' | 'field';

export interface NetworkBinding {
  /** Interface address chosen in the wizard, such as 192.168.1.20. Loopback until chosen. */
  address: string;
  category: NetworkCategory;
}

export interface ScorerStationDefinition {
  stationId: string;
  label: string;
  /** Side id this station scores, or `field` for shared field elements. */
  side: string;
  /** At an event with a crew: every side it scores, and `field`. It wins over `side`. */
  sides?: string[];
  /** Scoring field ids this station enters; empty means every field for its side. */
  fields: string[];
}

export interface EventSettings {
  /** Local slug, or the official key when the event has one. */
  eventKey: string;
  name: string;
  /** At most 12 characters, used on score bars. */
  shortName: string;
  startDate: string;
  endDate: string;
  /** IANA time zone, such as America/Los_Angeles. */
  timeZone: string;
  programId: string;
  seasonPackId: string;
  /** Event tier for ranking-point thresholds; `standard` unless the pack lists others. */
  eventTier: string;
  /** No default: the wizard asks. */
  fieldSystemMode: FieldSystemMode | null;
  /** In linked mode, the field system's `source` value. */
  fieldSystemSource: string | null;
  /** An event with FIRST official status. Official events run linked only, with no robot control. */
  official: boolean;
  hostKind: HostKind;
  hostName: string;
  /** Off-air by default. */
  venueName: string | null;
  /** Where everybody goes in a storm, for the shelter plate. Absent or null: none typed, so the plate says to stay inside. */
  shelterPlace?: string | null;
  playoffFormat: string | null;
  allianceCount: number | null;
  fields: FieldDefinition[];
  tables: TableDefinition[];
  language: 'en';
  /** All-in-one: scorer stations and the backup location. */
  scorerStations: ScorerStationDefinition[];
  /** A label for the second backup location; the path itself lives in machine settings, never in a pack export. */
  backupLocationLabel: string | null;
  robotControl: RobotControlSetting;
  /** Opaque reference to the named field lead per field (the name stays in the people store). */
  fieldLeadRefs: Record<string, string>;
  /** Robot control safety test passes recorded for this release, by stage. */
  safetyTestRecords: SafetyTestRecord[];
  /**
   * The software credit on display surfaces ("OpenArena · A Groundwork
   * Robotics project" with the Groundwork mark). On unless the host turns it
   * off on the Displays page; absent counts as on.
   */
  groundworkCredit?: boolean;
  /** The event theme on display surfaces: Iris (the default) or Graphite, picked on the Displays page; absent counts as Iris. */
  eventTheme?: EventTheme;
  /** The Pit list switch: anyone may see each team's area and pit label while it is on. Absent counts as off. */
  pitList?: boolean;
  /** Seconds a result stays on the big screens. Absent counts as 30. */
  resultSec?: number;
  /** A result stays the picture of the main screen until the next match, and other things wait `resultSec` for it. Absent counts as no. */
  resultUntilNext?: boolean;
  /** Seconds before its expected start that a loaded match takes the main screen. Null or absent: as soon as it is loaded. */
  screenLeadSec?: number | null;
  /** The crowd features. Absent: the screens as they were before there were switches. */
  crowd?: CrowdSettings;
}

/** The two built-in event themes for display surfaces. Both are dark. */
export type EventTheme = 'iris' | 'graphite';

export interface SafetyTestRecord {
  stage: 1 | 2 | 3;
  release: string;
  passedAt: string;
  /** Opaque reference to who recorded it; never a name. */
  recordedBy: string;
}

/** Machine-wide settings, kept outside any event folder. */
export interface AppSettings {
  /** Interfaces to serve on. Loopback only until the wizard picks. */
  bindings: NetworkBinding[];
  port: number;
  experimental: ExperimentalSettings;
}

export interface ExperimentalSettings {
  /**
   * FTC robot control (Level 2F, Modes R and D). EXPERIMENTAL and UNVERIFIED:
   * it has not passed bench tests B0 to B16. Off by default; set only with the
   * admin code. While false, every robot-control path refuses with a sentence.
   */
  ftcRobotControlUnverified: boolean;
}

export const DEFAULT_PORT = 8720;

/** Ports OpenArena never defaults to, because systems it meets use them. */
export const RESERVED_PORTS: readonly number[] = [8080, 8000, 4455, 8088, 8099, 9910, 5800, 5810, 5811, 5812];

export function defaultAppSettings(): AppSettings {
  return {
    bindings: [{ address: '127.0.0.1', category: 'production' }],
    port: DEFAULT_PORT,
    experimental: { ftcRobotControlUnverified: false },
  };
}
