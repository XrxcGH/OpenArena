import { guardFormula, unguardFormula } from './allinone/csv.js';
import { TEAM_COLUMN_LABELS, TEAM_CSV_COLUMNS, emptyTeam, type Team } from './team.js';

/** Splits one CSV line, honoring double quotes. */
export function splitCsvLine(line: string, between = ','): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const c = line[i]!;
    if (quoted) {
      if (c === '"' && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else if (c === '"') quoted = false;
      else cur += c;
    } else if (c === '"') quoted = true;
    else if (c === between) {
      out.push(cur);
      cur = '';
    } else cur += c;
  }
  out.push(cur);
  return out.map((s) => s.trim());
}

const plain = (head: string) => head.toLowerCase().replace(/[^a-z0-9]/g, '');
/** Each column by its own name and by the name people read. */
const COLUMN_OF = new Map(TEAM_CSV_COLUMNS.flatMap((c) => [[plain(c), c], [plain(TEAM_COLUMN_LABELS[c as keyof typeof TEAM_COLUMN_LABELS]), c]] as const));

export interface TeamImport {
  teams: Team[];
  problems: string[];
  /** The columns the list has. An import leaves the others as they were. */
  columns: Array<keyof Team>;
}

/** Reads a team CSV with a header row. A column OpenArena does not know is refused by name. */
export function parseTeamsCsv(csv: string, programId: string, numberPattern: string, numberRule: string): TeamImport {
  const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { teams: [], problems: ['The file is empty.'], columns: [] };
  // Rows copied from a spreadsheet have tabs between the cells.
  const between = lines[0]!.includes('\t') ? '\t' : ',';
  const typed = splitCsvLine(lines[0]!, between);
  // A spreadsheet can save empty columns at the end.
  while (typed.length > 1 && typed.at(-1) === '') typed.pop();
  const header = typed.map((h) => COLUMN_OF.get(plain(h)));
  const unknown = typed.filter((_h, i) => !header[i]);
  if (unknown.length > 0) {
    return { teams: [], problems: [`OpenArena does not know the column${unknown.length > 1 ? 's' : ''} ${unknown.map((u) => `"${u}"`).join(', ')}. Use only: ${Object.values(TEAM_COLUMN_LABELS).join(', ')}.`], columns: [] };
  }
  const twice = typed.filter((_h, i) => header.indexOf(header[i]) !== i);
  if (twice.length > 0) return { teams: [], problems: [`The first line names the same column twice: ${twice.map((h) => `"${h}"`).join(', ')}.`], columns: [] };
  if (!header.includes('number')) return { teams: [], problems: ['The first line must name the columns, and one must be Number.'], columns: [] };
  const teams: Team[] = [];
  const problems: string[] = [];
  lines.slice(1).forEach((line, i) => {
    const cells = splitCsvLine(line, between);
    if (cells.slice(typed.length).some((c) => c !== '')) problems.push(`Line ${i + 2}: there are more values than named columns. Put double quotes around a name with a comma in it.`);
    const team = emptyTeam('', programId);
    header.forEach((h, j) => {
      (team as unknown as Record<string, string>)[h!] = unguardFormula(cells[j] ?? '');
    });
    const p = teamProblems(team, numberPattern, numberRule);
    if (p.length > 0) problems.push(`Line ${i + 2}: ${p.join(' ')}`);
    else teams.push(team);
  });
  const dup = duplicateNumbers(teams);
  if (dup.length > 0) problems.push(`Team ${dup.join(', ')} appear${dup.length > 1 ? '' : 's'} more than once.`);
  return { teams, problems, columns: header as Array<keyof Team> };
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
