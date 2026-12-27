/**
 * Teams hold team-level fields only. No student names, contacts, school
 * details, or photos of people. Surfaces show team numbers and team
 * names, and pit locations only while the host has the pit list on.
 */

import type { TeamNumber } from '@openarena/event-log';

export type { TeamNumber };

export interface Team {
  /** A string, so labels such as "100B" work. */
  number: TeamNumber;
  programId: string;
  /** The team's name, as the team registered it. */
  displayName: string;
  shortName: string;
  /** How to say the team name, for the announcer. */
  pronunciation: string;
  city: string;
  region: string;
  pitLocation: string;
  /** Private notes for the desk; never shown on an audience surface. */
  notes: string;
}

/** The CSV columns the team importer knows. Any other column is refused by name. */
export const TEAM_CSV_COLUMNS: readonly (keyof Team)[] = [
  'number',
  'displayName',
  'shortName',
  'pronunciation',
  'city',
  'region',
  'pitLocation',
  'notes',
];

/** The columns by the names people read, on the Teams page and at the top of a list they paste. */
export const TEAM_COLUMN_LABELS: Record<Exclude<keyof Team, 'programId'>, string> = {
  number: 'Number',
  displayName: 'Team name',
  shortName: 'Short name',
  pronunciation: 'Say it as',
  city: 'City',
  region: 'Region',
  pitLocation: 'Pit',
  notes: 'Notes',
};

export function emptyTeam(number: TeamNumber, programId: string): Team {
  return { number, programId, displayName: '', shortName: '', pronunciation: '', city: '', region: '', pitLocation: '', notes: '' };
}
