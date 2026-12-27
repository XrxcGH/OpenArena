import { guardFormula, readCsv, unguardFormula } from './allinone/csv.js';
import { TEAM_COLUMN_LABELS, TEAM_CSV_COLUMNS, emptyTeam, type Team } from './team.js';

export interface TeamImport {
  teams: Team[];
  problems: string[];
  /** The columns in the file. An import changes nothing else of a team that is on the list. */
  columns: Array<keyof Team>;
}

/** "Display Name", "displayname" and "displayName" are the same column. */
const plain = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
/** Each column by its own name and by the name people read. */
const COLUMN_BY_NAME = new Map(TEAM_CSV_COLUMNS.flatMap((c) => [[plain(c), c], [plain(TEAM_COLUMN_LABELS[c as keyof typeof TEAM_COLUMN_LABELS]), c]] as const));
const columnOf = (name: string): keyof Team | undefined => COLUMN_BY_NAME.get(plain(name));

/** A comma, or the semicolon or tab a spreadsheet writes in other countries: the one the first line has most of. */
function separatorOf(csv: string): string {
  const first = csv.split(/[\r\n]/).find((l) => l.trim() !== '') ?? '';
  const count = (c: string) => first.split(c).length;
  return [',', ';', '\t'].reduce((best, c) => (count(c) > count(best) ? c : best));
}

/**
 * Whether a comma in a name may have moved the rest of a row one column on, which a spare column would hide. The row
 * then has another number of values than the first line and than `usual`, or a value behind the name has a space before
 * it and the name has none. A name in quotes is whole.
 */
function mayBeCut(raw: readonly string[], inQuotes: readonly boolean[], header: ReadonlyArray<keyof Team | undefined>, usual: number): boolean {
  const name = header.indexOf('displayName');
  const behind = raw.slice(name + 1).filter((c) => c.trim() !== '');
  if (name < 0 || inQuotes[name] || behind.length === 0) return false;
  return (raw.length !== header.length && raw.length !== usual) || (/^\s/.test(behind[0]!) && /^\S/.test(raw[name]!));
}

/** How many values most lines have, at least three of them: a program may leave the last empty columns out of every line. */
function usualLength(lengths: readonly number[]): number {
  const most = [...lengths].sort((a, b) => a - b)[Math.floor(lengths.length / 2)] ?? 0;
  const same = lengths.filter((n) => n === most).length;
  return same >= 3 && same > lengths.length / 2 ? most : 0;
}

/**
 * Reads a team CSV with a header row. A column OpenArena does not know is refused by name. `max`: the highest team
 * number of the program. Teams in `listed` are on the list already, so an earlier version took their number.
 */
export function parseTeamsCsv(csv: string, programId: string, numberPattern: string, numberRule: string, max?: number, listed: readonly string[] = []): TeamImport {
  const none = (problem: string): TeamImport => ({ teams: [], problems: [problem], columns: [] });
  // Excel may name its separator in a line of its own.
  const text = csv.replace(/^\uFEFF/, '').replace(/^sep=.(?=\r?\n)/i, '');
  const separator = separatorOf(text);
  const { rows, open } = readCsv(text, separator);
  if (open !== null) return none(`Line ${open} opens a quote (") that never closes. Close it, then import again.`);
  const [first, ...rest] = rows.map((r) => ({ line: r.line, inQuotes: r.inQuotes, raw: r.cells, cells: r.cells.map((c) => c.trim().replace(/\s*[\r\n]+\s*/g, ' ')) })).filter((r) => r.cells.some((c) => c !== ''));
  if (!first) return none('The file is empty.');
  const header = first.cells.map(columnOf);
  if (header.every((h) => h === undefined)) return none(`The first line must name the columns, for example "Number,Team name". It is ${first.cells.map((c) => `"${c}"`).join(', ')}. The columns are: ${Object.values(TEAM_COLUMN_LABELS).join(', ')}.`);
  const unknown = first.cells.filter((c, i) => c !== '' && !header[i]);
  if (unknown.length > 0) return none(`OpenArena does not know the column${unknown.length > 1 ? 's' : ''} ${unknown.map((u) => `"${u}"`).join(', ')}. Use only: ${Object.values(TEAM_COLUMN_LABELS).join(', ')}.`);
  if (!header.includes('number')) return none('The first line must name the columns, and one must be Number.');
  const twice = first.cells.filter((_c, i) => header[i] && header.indexOf(header[i]) !== header.lastIndexOf(header[i]));
  if (twice.length > 0) return none(`The first line names the same column twice: ${twice.map((h) => `"${h}"`).join(', ')}. Leave one out.`);
  const noName = header.findIndex((h, i) => !h && rest.some((r) => r.cells[i]));
  if (noName >= 0) return none(`Column ${noName + 1} has values and no name. Name it, or leave it out.`);
  if (rest.length === 0) return none('The file names the columns and has no teams, so nothing was imported.');
  const teams: Team[] = [];
  const problems: string[] = [];
  const usual = usualLength(rest.map((r) => r.raw.length));
  for (const { line, raw, inQuotes, cells } of rest) {
    if (cells.slice(header.length).some((c) => c !== '')) {
      problems.push(`Line ${line} has more values than columns: ${cells.map((c) => `"${c}"`).join(', ')}. Put a name with a comma in quotes, such as "Smith, Jones and Co".`);
      continue;
    }
    if (separator === ',' && mayBeCut(raw, inQuotes, header, usual)) {
      problems.push(`Line ${line} may have a comma inside a name: ${cells.map((c) => `"${c}"`).join(', ')}. Put a name with a comma in quotes, such as "Smith, Jones and Co". If these are separate values, use as many commas as the first line and no space after them.`);
      continue;
    }
    const team = emptyTeam('', programId);
    header.forEach((h, j) => {
      if (h) team[h] = unguardFormula(cells[j] ?? '');
    });
    const p = [...teamProblems(team, numberPattern, numberRule), ...numberTooHigh(team.number, max, listed)];
    if (p.length > 0) problems.push(`Line ${line}: ${p.join(' ')}`);
    else teams.push(team);
  }
  const dup = duplicateNumbers(teams);
  if (dup.length > 0) problems.push(`Team ${dup.join(', ')} appear${dup.length > 1 ? '' : 's'} more than once.`);
  return { teams, problems, columns: header.filter((h) => h !== undefined) };
}

/** A sentence for a number above the program's highest, unless the team is on the list already. */
export function numberTooHigh(number: string, max: number | undefined, listed: readonly string[]): string[] {
  return max !== undefined && Number(number) > max && !listed.includes(number) ? [`Team ${number} is above the highest number this program allows (${max}).`] : [];
}

export function duplicateNumbers(teams: Team[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const t of teams) {
    if (seen.has(t.number)) dup.add(t.number);
    seen.add(t.number);
  }
  return [...dup];
}

export function teamProblems(team: Team, numberPattern: string, numberRule: string): string[] {
  const p: string[] = [];
  if (!new RegExp(`^(?:${numberPattern})$`).test(team.number)) p.push(numberRule);
  if (team.displayName.length > 80) p.push(`Team ${team.number}: the name is at most 80 characters.`);
  if (team.shortName.length > 16) p.push(`Team ${team.number}: the short name is at most 16 characters.`);
  for (const k of ['pronunciation', 'city', 'region', 'pitLocation', 'notes'] as const) {
    if (team[k].length > 200) p.push(`Team ${team.number}: ${k} is at most 200 characters.`);
  }
  return p;
}

export function teamsToCsv(teams: Team[]): string {
  const esc = (v: string) => (/[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const rows = teams.map((t) => TEAM_CSV_COLUMNS.map((c) => esc(guardFormula(String(t[c] ?? '')))).join(','));
  return `${[TEAM_CSV_COLUMNS.join(','), ...rows].join('\n')}\n`;
}
