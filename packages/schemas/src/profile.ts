/** Program profiles: one data file per program, never a code branch. */

export type MatchLevel = 'practice' | 'qualification' | 'playoff' | 'final' | 'test' | 'scrimmage';
export const MATCH_LEVELS: readonly MatchLevel[] = ['practice', 'qualification', 'playoff', 'final', 'test', 'scrimmage'];

export interface SideDefinition {
  /** Side id used on every envelope, such as `red`. */
  id: string;
  label: string;
}

/** Head-to-head play. */
export interface AllianceShape {
  kind: 'alliance';
  sides: SideDefinition[];
  /** Teams on the field per side in a qualification match. */
  teamsPerSide: number;
  /** True when playoff alliances carry a backup robot. */
  playoffBackup: boolean;
}

/** Table play: one team per table, scored separately. */
export interface TableShape {
  kind: 'tables';
  /** Label prefix, such as "Table". */
  tableLabel: string;
  teamsPerTable: 1;
}

export type PlayShape = AllianceShape | TableShape;

export type RobotLink = 'cue' | 'presence' | 'frcDs' | 'ftcDs' | 'hook';

export interface FieldSystemOption {
  /** The adapter's `source` value, such as `ftclive`. */
  source: string;
  /** Name shown in the linked-mode badge: "Linked: <label> runs the field". */
  label: string;
}

export interface ProgramProfile {
  /** Lowercase id, the same value the envelope's `program` carries. */
  programId: string;
  displayName: string;
  shape: PlayShape;
  matchLevels: MatchLevel[];
  /** The match key adapter id. `openarena-v0` is the draft form in @openarena/event-log. */
  matchKeyFormat: string;
  teamNumber: {
    /** Regular expression source a team number must match. */
    pattern: string;
    /** Highest numeric part allowed, when the program has one. */
    max?: number;
    /** Plain sentence shown when a number fails. */
    rule: string;
  };
  /** Reserved fictional team numbers for demo, fixture, and preview data. */
  fixtureTeamRange: { min: number; max: number };
  /** Field systems this program can link to, in preference order. */
  fieldSystems: FieldSystemOption[];
  /** How many matches ahead the queue display calls teams. */
  queueLeadMatches: number;
  /** "number" when a yellow card colors the team number itself (FTC game manual section 10). Without it, a card stands beside the number. */
  cardOn?: 'number';
  robotControl: {
    /** False means the robot-control setting is absent for this program. */
    allowed: boolean;
    links: RobotLink[];
    /** Shown in place of the robot pages when the program never offers robot control. Only when allowed is false. */
    notOffered?: { title: string; body: string[] };
  };
  /** Rule citations shown on approval sheets, in Groundwork's own words. */
  ruleNotes: string[];
  /** The season pack a new event starts with. */
  defaultPackId?: string;
}
