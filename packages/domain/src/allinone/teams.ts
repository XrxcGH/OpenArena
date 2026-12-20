/**
 * Team list import from CSV. Team-level fields only: no people, contacts, or
 * photos. The free-text notes column is not imported in the beta, so no text
 * written about a person can reach the event log.
 */

import type { ProgramProfile } from '@fieldside/schemas';
import { TEAM_CSV_COLUMNS, emptyTeam, type Team } from '../team.js';
import { parseCsv } from './csv.js';

/** Team fields written to the event log. */
export const LOGGED_TEAM_FIELDS = ['number', 'displayName', 'shortName', 'pronunciation', 'city', 'region', 'pitLocation'] as const;

export type TeamRecord = Pick<Team, (typeof LOGGED_TEAM_FIELDS)[number]>;

export interface TeamImportResult {
  teams: TeamRecord[];
  /** Plain sentences; the import is refused while any exist. */
  problems: string[];
  /** Plain sentences that do not stop the import. */
  notes: string[];
}

const MAX_LENGTH: Record<(typeof LOGGED_TEAM_FIELDS)[number], number> = {
  number: 8,
  displayName: 80,
  shortName: 12,
  pronunciation: 80,
  city: 60,
  region: 60,
  pitLocation: 20,
};

/** A sentence when the number does not fit the program's rule, else null. */
export function teamNumberProblem(number: string, profile: Pick<ProgramProfile, 'teamNumber'>): string | null {
  const re = new RegExp(`^(?:${profile.teamNumber.pattern})$`);
  if (!re.test(number)) return `"${number}" is not a team number here. ${profile.teamNumber.rule}`;
  const numeric = Number.parseInt(number, 10);
  if (profile.teamNumber.max !== undefined && Number.isFinite(numeric) && numeric > profile.teamNumber.max) {
    return `Team ${number} is above the highest number this program allows (${profile.teamNumber.max}).`;
  }
  return null;
}

export function toTeamRecord(team: Team): TeamRecord {
  const out = {} as TeamRecord;
  for (const k of LOGGED_TEAM_FIELDS) out[k] = team[k];
  return out;
}

export function fromTeamRecord(record: TeamRecord, programId: string): Team {
  return { ...emptyTeam(record.number, programId), ...record };
}

/** Sorts team numbers numerically, then as text (so 100B follows 100). */
export function compareTeamNumbers(a: string, b: string): number {
  const na = Number.parseInt(a, 10);
  const nb = Number.parseInt(b, 10);
  if (Number.isFinite(na) && Number.isFinite(nb) && na !== nb) return na - nb;
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Reads a team CSV with a header row. `number` is required; the other known
 * columns are optional; any other column is refused by name.
 */
export function importTeamsCsv(text: string, profile: Pick<ProgramProfile, 'teamNumber'>): TeamImportResult {
  const problems: string[] = [];
  const notes: string[] = [];
  const rows = parseCsv(text);
  if (rows.length === 0) return { teams: [], problems: ['The file is empty. It needs a header row and one row per team.'], notes };
  const header = rows[0]!.map((h) => h.trim());
  const known = new Set<string>(TEAM_CSV_COLUMNS);
  const columns: Array<(typeof LOGGED_TEAM_FIELDS)[number] | null> = [];
  for (const h of header) {
    if (h === 'notes') {
      notes.push('The notes column was skipped: the beta keeps free text out of the event log.');
      columns.push(null);
    } else if (known.has(h)) columns.push(h as (typeof LOGGED_TEAM_FIELDS)[number]);
    else {
      problems.push(`The column "${h}" is not one Fieldside knows. Use: ${TEAM_CSV_COLUMNS.join(', ')}.`);
      columns.push(null);
    }
  }
  if (!header.includes('number')) problems.push('The header needs a "number" column.');
  if (new Set(header).size !== header.length) problems.push('A column name appears twice in the header.');
  if (problems.length > 0) return { teams: [], problems, notes };

  const seen = new Set<string>();
  const teams: TeamRecord[] = [];
  rows.slice(1).forEach((row, i) => {
    const line = i + 2;
    const rec: TeamRecord = { number: '', displayName: '', shortName: '', pronunciation: '', city: '', region: '', pitLocation: '' };
    columns.forEach((col, c) => {
      if (col) rec[col] = (row[c] ?? '').trim();
    });
    if (rec.number === '') {
      problems.push(`Row ${line} has no team number.`);
      return;
    }
    const numberProblem = teamNumberProblem(rec.number, profile);
    if (numberProblem) problems.push(`Row ${line}: ${numberProblem}`);
    if (seen.has(rec.number)) problems.push(`Row ${line}: team ${rec.number} is already in the list.`);
    seen.add(rec.number);
    for (const k of LOGGED_TEAM_FIELDS) {
      if (rec[k].length > MAX_LENGTH[k]) problems.push(`Row ${line}: ${k} is longer than ${MAX_LENGTH[k]} characters.`);
    }
    if (rec.shortName === '') rec.shortName = rec.displayName.slice(0, MAX_LENGTH.shortName);
    teams.push(rec);
  });
  if (teams.length === 0 && problems.length === 0) problems.push('The file has a header but no teams.');
  teams.sort((a, b) => compareTeamNumbers(a.number, b.number));
  return { teams: problems.length === 0 ? teams : [], problems, notes };
}
