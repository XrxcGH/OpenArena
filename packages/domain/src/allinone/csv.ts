/** Reads RFC 4180 CSV (CRLF or LF, an optional byte order mark). Writes CRLF CSV. */

export type CsvCell = string | number | boolean | null | undefined;

export const parseCsv = (text: string): string[][] => readCsv(text).rows.map((r) => r.cells);

/** The rows with the line of the file each starts on, and which cells stood in quotes. `open`: the line of a quote that never closes, or null. */
export function readCsv(text: string, separator = ','): { rows: Array<{ line: number; cells: string[]; inQuotes: boolean[] }>; open: number | null } {
  const src = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
  const rows: Array<{ line: number; cells: string[]; inQuotes: boolean[] }> = [];
  let line = 1;
  let rowLine = 1;
  let quoteLine = 1;
  let row: string[] = [];
  let inQuotes: boolean[] = [];
  let cell = '';
  let quoted = false;
  let i = 0;
  const endCell = () => {
    row.push(cell);
    inQuotes[row.length - 1] ??= false;
    cell = '';
  };
  const endRow = () => {
    endCell();
    if (!(row.length === 1 && row[0] === '')) rows.push({ line: rowLine, cells: row, inQuotes });
    row = [];
    inQuotes = [];
  };
  while (i < src.length) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') {
          cell += '"';
          i += 2;
          continue;
        }
        quoted = false;
        i += 1;
        continue;
      }
      if (ch === '\n' || (ch === '\r' && src[i + 1] !== '\n')) line += 1;
      cell += ch;
      i += 1;
      continue;
    }
    if (ch === '"' && cell.trim() === '') {
      cell = '';
      quoted = true;
      inQuotes[row.length] = true;
      quoteLine = line;
      i += 1;
    } else if (ch === separator) {
      endCell();
      i += 1;
    } else if (ch === '\r' || ch === '\n') {
      endRow();
      line += 1;
      rowLine = line;
      i += ch === '\r' && src[i + 1] === '\n' ? 2 : 1;
    } else {
      cell += ch;
      i += 1;
    }
  }
  if (cell !== '' || row.length > 0) endRow();
  return { rows, open: quoted ? quoteLine : null };
}

const isFormula = (text: string): boolean => /^[=+@\t\r]/.test(text) || (text.startsWith('-') && !/^-\d+(\.\d+)?$/.test(text));

/** A text cell a spreadsheet would treat as a formula gets a leading apostrophe. */
export function guardFormula(text: string): string {
  return isFormula(text) ? `'${text}` : text;
}

/** Takes off the apostrophe an export put before such a cell, so its own file imports back unchanged. */
export function unguardFormula(text: string): string {
  return text.startsWith("'") && isFormula(text.slice(1)) ? text.slice(1) : text;
}

function cellText(value: CsvCell): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : '';
  if (typeof value === 'boolean') return value ? 'yes' : 'no';
  const guarded = guardFormula(value);
  return /[",\r\n]/.test(guarded) || /^\s|\s$/.test(guarded) ? `"${guarded.replace(/"/g, '""')}"` : guarded;
}

export function toCsv(rows: readonly (readonly CsvCell[])[]): string {
  return rows.map((r) => r.map(cellText).join(',')).join('\r\n') + '\r\n';
}
