/**
 * The pit layout: areas of rows and columns, and which team has which pit.
 *
 * Pure: each command takes the layout as it is and answers with the new one,
 * or a plain sentence saying why not. Teams placed by hand are locked, so a
 * shuffle never moves them; the rest are drawn from a seed. A placement names
 * its cell, not its label, so new labels never move a team.
 *
 * Private: locks, reasons, and the seed never leave the desk. Viewers get
 * only `publicPits`, and only while the host has the pit list on.
 */

import type { TeamNumber } from '@openarena/event-log';
import type { ScheduleEdit } from '../schedule.js';
import type { OpenArenaState } from '../state.js';
import { seededRandom, shuffled } from './random.js';
import { compareTeamNumbers } from './teams.js';

/** `blocked`: a pillar, a door, or an aisle. `reserved`: kept for something else, such as the pit desk. */
export type PitUse = 'pit' | 'blocked' | 'reserved';

/** A cell that is not a team pit. Rows and columns count from 1. */
export interface PitCell {
  row: number;
  column: number;
  use: Exclude<PitUse, 'pit'>;
  /** A short label, such as "Pillar" or "Inspection". */
  label: string;
}

export interface PitLabels {
  /** `letters`: A1, by row letter and number. `numbers`: 1, 2, 3 along the rows. */
  style: 'letters' | 'numbers';
  /** The first row's letter, with `letters`. */
  startRow: string;
  startNumber: number;
  /** With `numbers`: cells that are not team pits get no number, so the numbers have no gaps. */
  skipClosed: boolean;
}

export interface PitArea {
  areaId: string;
  name: string;
  rows: number;
  columns: number;
  labels: PitLabels;
  /** Only the cells that are not team pits. */
  cells: PitCell[];
}

/** Why a team is locked to its pit. A fixed list, so no text about a person reaches the log. */
export const PIT_REASONS = { host: 'Host team', pick: 'Earned a pick', powerOrAccess: 'Needs power or access', other: 'Other' } as const;
export type PitReason = keyof typeof PIT_REASONS;

export interface PitPlacement {
  team: TeamNumber;
  areaId: string;
  row: number;
  column: number;
  /** A shuffle never moves a locked team. */
  locked: boolean;
  reason: PitReason | null;
}

export interface PitsSlice {
  areas: PitArea[];
  /** In team number order, one per team and one per cell. */
  placements: PitPlacement[];
  /** The seed of the last random draw. */
  seed: string | null;
  /** The pits of teams that withdrew, so a team that comes back gets its own again. Absent when there are none. */
  freed?: FreedPit[];
}

/** A pit a withdrawal freed, with its label at that time. */
export interface FreedPit extends PitPlacement {
  pit: string;
}

export type PitPlan =
  | { ok: true; pits: PitsSlice; teams: TeamNumber[]; says: string }
  | { ok: false; status: 409 | 422; says: string; problems?: string[]; code?: 'confirm' };

/** One cell as drawn: its label, its use, and where it is. */
export interface PitSpot {
  areaId: string;
  area: string;
  row: number;
  column: number;
  label: string;
  use: PitUse;
  keptFor: string;
}

const MAX_AREAS = 20;
const MAX_LINES = 50;
const MAX_CELLS = 1000;
const MAX_NAME = 40;
const MAX_CELL_LABEL = 20;

const NO_LAYOUT = 'Make a pit layout first.';
const ALL_TAKEN = 'Every pit is taken. Add a pit, or free one first.';

type Refusal = Extract<PitPlan, { ok: false }>;
const no = (says: string, status: 409 | 422 = 409, problems?: string[]): Refusal => ({ ok: false, status, says, ...(problems ? { problems } : {}) });

export function emptyPits(): PitsSlice {
  return { areas: [], placements: [], seed: null };
}

// ---------------------------------------------------------------------------
// Cells and labels
// ---------------------------------------------------------------------------

/** A is 1, Z is 26, AA is 27. */
export function pitRowNumber(letters: string): number {
  return [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0);
}

export function pitRowLetters(n: number): string {
  let out = '';
  for (let left = n; left > 0; left = Math.floor((left - 1) / 26)) out = String.fromCharCode(65 + ((left - 1) % 26)) + out;
  return out;
}

const cellKey = (c: { areaId: string; row: number; column: number }): string => `${c.areaId} ${c.row} ${c.column}`;

/** Every cell of the areas, along the rows. */
export function pitSpots(areas: readonly PitArea[]): PitSpot[] {
  const out: PitSpot[] = [];
  for (const a of areas) {
    const closed = new Map(a.cells.map((c) => [`${c.row} ${c.column}`, c]));
    let next = a.labels.startNumber;
    for (let row = 1; row <= a.rows; row += 1) {
      for (let column = 1; column <= a.columns; column += 1) {
        const cell = closed.get(`${row} ${column}`);
        let label: string;
        if (a.labels.style === 'letters') label = `${pitRowLetters(pitRowNumber(a.labels.startRow) + row - 1)}${a.labels.startNumber + column - 1}`;
        else if (cell && a.labels.skipClosed) label = '';
        else label = String(next++);
        out.push({ areaId: a.areaId, area: a.name, row, column, label, use: cell?.use ?? 'pit', keptFor: cell?.label ?? '' });
      }
    }
  }
  return out;
}

const freeSpots = (pits: PitsSlice, spots = pitSpots(pits.areas)): PitSpot[] => {
  const taken = new Set(pits.placements.map(cellKey));
  return spots.filter((s) => s.use === 'pit' && !taken.has(cellKey(s)));
};

/** Each placed team with its area name and pit label. */
export function addPitLabels(pits: PitsSlice): Array<PitPlacement & { area: string; pit: string }> {
  const spots = new Map(pitSpots(pits.areas).map((s) => [cellKey(s), s]));
  return pits.placements.flatMap((p) => {
    const s = spots.get(cellKey(p));
    return s ? [{ ...p, area: s.area, pit: s.label }] : [];
  });
}

// ---------------------------------------------------------------------------
// Making a layout
// ---------------------------------------------------------------------------

const whole = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;
/** A message on the desk names at most this many teams, so it never covers the page. */
const MAX_NAMED = 8;
const named = (list: string[]): string => (list.length > MAX_NAMED ? `${list.slice(0, MAX_NAMED).join(', ')}, and ${list.length - MAX_NAMED} more` : list.join(', '));

/** Reads areas from a page. `taken` holds ids a new area may not get, so it never inherits an old area's teams. */
function readAreas(input: unknown, taken: readonly string[]): { areas: PitArea[]; problems: string[] } {
  if (!Array.isArray(input) || input.length > MAX_AREAS) return { areas: [], problems: [`Send the pit areas. A layout has at most ${MAX_AREAS}.`] };
  const problems: string[] = [];
  const raws = input.map((v) => (v && typeof v === 'object' ? (v as Record<string, unknown>) : {}));
  const used = new Set([...taken, ...raws.map((r) => text(r.areaId))]);
  const newId = (): string => {
    let n = 1;
    while (used.has(`area-${n}`)) n += 1;
    used.add(`area-${n}`);
    return `area-${n}`;
  };
  const areas = raws.flatMap((raw): PitArea[] => {
    const name = text(raw.name);
    if (!name || name.length > MAX_NAME) {
      problems.push(`Give each area a name of at most ${MAX_NAME} characters.`);
      return [];
    }
    const { rows, columns } = raw;
    if (!whole(rows, 1, MAX_LINES) || !whole(columns, 1, MAX_LINES)) {
      problems.push(`${name} needs 1 to ${MAX_LINES} rows and 1 to ${MAX_LINES} columns.`);
      return [];
    }
    const areaId = text(raw.areaId) || newId();
    if (!/^[A-Za-z0-9-]{1,24}$/.test(areaId)) problems.push(`${name} needs a short id (letters, digits, dashes).`);
    const l = (raw.labels && typeof raw.labels === 'object' ? raw.labels : {}) as Record<string, unknown>;
    const labels: PitLabels = { style: l.style === 'numbers' ? 'numbers' : 'letters', startRow: (text(l.startRow) || 'A').toUpperCase(), startNumber: whole(l.startNumber, 0, 9999) ? l.startNumber : 1, skipClosed: l.skipClosed === true };
    if (l.style !== undefined && l.style !== 'letters' && l.style !== 'numbers') problems.push(`Choose letters or numbers for the pit labels in ${name}.`);
    if (!/^[A-Z]{1,2}$/.test(labels.startRow)) problems.push(`The first row of ${name} starts at a letter, such as A.`);
    if (l.startNumber !== undefined && l.startNumber !== labels.startNumber) problems.push(`The first pit number in ${name} is a whole number from 0 to 9999.`);
    const area: PitArea = { areaId, name, rows, columns, labels, cells: [] };
    readCells(raw.cells, area, problems);
    return [area];
  });
  if (problems.length > 0) return { areas, problems };

  const twice = (list: string[]): string | undefined => list.find((x, i) => list.indexOf(x) !== i);
  if (twice(areas.map((a) => a.areaId)) !== undefined) problems.push('Two areas share an id.');
  const sameName = twice(areas.map((a) => a.name.toLowerCase()));
  if (sameName !== undefined) problems.push(`Two areas are both called ${sameName}.`);
  if (areas.reduce((n, a) => n + a.rows * a.columns, 0) > MAX_CELLS) problems.push(`A layout has at most ${MAX_CELLS} cells.`);
  if (problems.length > 0) return { areas, problems };
  // A team told "A1" must find one A1.
  const byLabel = new Map<string, PitSpot>();
  for (const s of pitSpots(areas)) {
    if (s.use !== 'pit') continue;
    const other = byLabel.get(s.label);
    if (other) {
      problems.push(`Two pits are both called ${s.label}, in ${other.area} and ${s.area}. Start one area at another letter or number.`);
      break;
    }
    byLabel.set(s.label, s);
  }
  return { areas, problems };
}

/** Reads the cells that are not team pits into `area`. */
function readCells(input: unknown, area: PitArea, problems: string[]): void {
  if (input === undefined) return;
  if (!Array.isArray(input) || input.length > MAX_CELLS) return void problems.push(`Send the cells of ${area.name} that are not team pits as a list.`);
  const spots = new Map(pitSpots([area]).map((s) => [`${s.row} ${s.column}`, s.label]));
  const seen = new Set<string>();
  for (const v of input) {
    const c = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
    const key = `${c.row} ${c.column}`;
    const label = text(c.label);
    if (!spots.has(key)) problems.push(`${area.name} has no row ${String(c.row)}, column ${String(c.column)}.`);
    else if (seen.has(key)) problems.push(`${spots.get(key)} in ${area.name} is marked twice.`);
    else if (c.use !== 'blocked' && c.use !== 'reserved') problems.push(`Mark ${spots.get(key)} in ${area.name} as not usable or kept for something else.`);
    else if (c.use === 'reserved' && !label) problems.push(`Say what ${spots.get(key)} in ${area.name} is kept for.`);
    else if (label.length > MAX_CELL_LABEL) problems.push(`The label of ${spots.get(key)} in ${area.name} is longer than ${MAX_CELL_LABEL} characters.`);
    else area.cells.push({ row: c.row as number, column: c.column as number, use: c.use, label });
    seen.add(key);
  }
}

/** A pit typed or imported with the team list. */
export interface TypedPit {
  team: TeamNumber;
  pit: string;
}

const sameLabel = (a: string, b: string): boolean => a.replace(/\s+/g, '').toUpperCase() === b.replace(/\s+/g, '').toUpperCase();

/** Gives teams with no pit the one typed for them, locked as any pit given by hand. `left` says why for each team whose pit is not free or not in the layout. */
export function placeTyped(pits: PitsSlice, typed: readonly TypedPit[]): { pits: PitsSlice; placed: TeamNumber[]; left: Array<{ team: TeamNumber; why: string }> } {
  const spots = pitSpots(pits.areas).filter((s) => s.label !== '');
  const placements = [...pits.placements];
  const placed: TeamNumber[] = [];
  const left: Array<{ team: TeamNumber; why: string }> = [];
  for (const { team, pit } of [...typed].sort((a, b) => compareTeamNumbers(a.team, b.team))) {
    const named = spots.filter((s) => sameLabel(s.label, pit));
    const spot = named.find((s) => s.use === 'pit');
    const mine = placements.find((p) => p.team === team);
    const there = spot && placements.find((p) => cellKey(p) === cellKey(spot));
    if (there?.team === team) continue;
    const why = mine
      ? `it already has pit ${spots.find((s) => cellKey(s) === cellKey(mine))?.label ?? ''}`
      : there
        ? `team ${there.team} has it`
        : spot
          ? null
          : named.length > 0
            ? 'it is not a team pit in the layout'
            : 'the layout has no such pit';
    if (why !== null) left.push({ team, why: `Team ${team} would not get pit ${pit}, because ${why}.` });
    else {
      placements.push({ team, areaId: spot!.areaId, row: spot!.row, column: spot!.column, locked: true, reason: null });
      placed.push(team);
    }
  }
  return { pits: { ...pits, placements: sorted(placements) }, placed, left };
}

/** What became of typed pits, as sentences with a space before each, or nothing. */
export function typedPitWords({ placed, left }: Pick<ReturnType<typeof placeTyped>, 'placed' | 'left'>): string {
  return `${placed.length > 0 ? ` ${plural(placed.length, 'team has', 'teams have')} the pit from the team list.` : ''}${left.length > 0 ? ` These teams did not get the pit from the team list: ${named(left.map((l) => l.team))}. Place them on Pits.` : ''}`;
}

/**
 * Sets the areas. Teams stay in their cells. The first layout also places the
 * teams whose pit was typed or imported before; one that does not fit is asked
 * about like a pit that is lost. A change that takes a pit away
 * from a team, drops one kept for something else, or gives a team's pit a new label, is refused with `code: 'confirm'`
 * and names each one, until `allowLosing` says yes. With `draw`, everyone who
 * is not locked is placed again at random, so only locked teams count.
 */
export function planPitLayout(pits: PitsSlice, input: unknown, opts: { allowLosing?: boolean; draw?: { teams: readonly TeamNumber[]; seed: string }; typed?: readonly TypedPit[] } = {}): PitPlan {
  const { areas, problems } = readAreas(input, pits.areas.map((a) => a.areaId));
  if (problems.length > 0) return no('The pit layout was not changed.', 422, problems);
  const open = new Map(pitSpots(areas).filter((s) => s.use === 'pit').map((s) => [cellKey(s), s.label]));
  const told = addPitLabels(pits).filter((p) => !opts.draw || p.locked);
  const lost = told.filter((p) => !open.has(cellKey(p)));
  const relabeled = told.flatMap((p) => {
    const now = open.get(cellKey(p));
    return now === undefined || now === p.pit ? [] : [{ team: p.team, was: p.pit, now }];
  });
  // Outside the new rows and columns, or in an area that goes. One opened for a team is still there.
  const inside = new Set(pitSpots(areas).map(cellKey));
  const kept = pitSpots(pits.areas).flatMap((s) => (s.use === 'reserved' && !inside.has(cellKey(s)) ? [{ pit: s.label || `Row ${s.row}, column ${s.column} in ${s.area}`, keptFor: s.keptFor }] : []));
  if (lost.length + relabeled.length + kept.length > 0 && !opts.allowLosing) {
    const parts = [
      ...(lost.length > 0 ? [`takes away the pit of ${plural(lost.length, 'team', 'teams')}`] : []),
      ...(kept.length > 0 ? [`takes away ${plural(kept.length, 'pit', 'pits')} kept for something else`] : []),
      ...(relabeled.length > 0 ? [`gives ${plural(relabeled.length, 'team', 'teams')} a new pit label`] : []),
    ];
    const next = relabeled.length > 0 || lost.length === 0 ? 'Confirm the change to go on.' : 'Move them first, or confirm the change.';
    const each = [...lost.map((p) => `Team ${p.team} would lose pit ${p.pit}.`), ...kept.map((k) => `${k.pit}, kept for ${k.keptFor}, would be gone.`), ...relabeled.map((p) => `Team ${p.team} would go from pit ${p.was} to pit ${p.now}.`)];
    return { ...no(`This change ${parts.length > 2 ? `${parts.slice(0, -1).join(', ')}, and ${parts.at(-1)}` : parts.join(' and ')}. ${next}`, 409, each), code: 'confirm' };
  }
  // Later on, a team without a pit was taken out of it on purpose.
  const typed = placeTyped({ ...pits, areas, placements: pits.placements.filter((p) => open.has(cellKey(p))) }, pits.areas.length === 0 ? (opts.typed ?? []) : []);
  if (typed.left.length > 0 && !opts.allowLosing) {
    return { ...no(`The team list has ${plural(typed.left.length, 'pit that does', 'pits that do')} not fit this layout. Change the layout, or confirm to go on without ${typed.left.length === 1 ? 'it' : 'them'}.`, 409, typed.left.map((l) => l.why)), code: 'confirm' };
  }
  const next = typed.pits;
  const gone = lost.map((p) => p.team);
  const losing = gone.length > 0 ? ` These teams have no pit now: ${named(gone)}.` : '';
  const unkept = kept.length > 0 ? ` These kept pits are gone: ${named(kept.map((k) => `${k.pit} (${k.keptFor})`))}.` : '';
  const renamed = relabeled.length > 0 ? ` These teams have a new pit label: ${named(relabeled.map((p) => `${p.team} (${p.now})`))}.` : '';
  if (!opts.draw) return { ok: true, pits: next, teams: [...gone, ...relabeled.map((p) => p.team), ...typed.placed], says: `The layout has ${plural(open.size, 'pit', 'pits')} for teams.${losing}${unkept}${renamed}${typedPitWords(typed)}` };
  // A locked team that lost its pit joins the draw like any other.
  return shufflePits(next, opts.draw.teams, opts.draw.seed);
}

// ---------------------------------------------------------------------------
// Random draws
// ---------------------------------------------------------------------------

const sorted = (placements: PitPlacement[]): PitPlacement[] => placements.sort((a, b) => compareTeamNumbers(a.team, b.team));

/** Draws a free pit for each team, every free pit as likely as the next. Null when there are too few. */
function draw(pits: PitsSlice, teams: readonly TeamNumber[], seed: string): PitsSlice | null {
  const free = freeSpots(pits);
  if (free.length < teams.length) return null;
  const pool = shuffled(free, seededRandom(seed));
  const drawn = [...teams].sort(compareTeamNumbers).map((team, i): PitPlacement => ({ team, areaId: pool[i]!.areaId, row: pool[i]!.row, column: pool[i]!.column, locked: false, reason: null }));
  return { ...pits, placements: sorted([...pits.placements, ...drawn]), seed };
}

function tooFew(teams: number, pits: number): Refusal {
  const missing = teams - pits;
  return no(`There ${teams === 1 ? 'is' : 'are'} ${plural(teams, 'team', 'teams')} and ${plural(pits, 'pit', 'pits')}, so ${plural(missing, 'pit is', 'pits are')} missing. Add pits, or open some that are marked not usable or kept for something else.`);
}

/** Places `teams` in the free pits, on top of the placements in `pits`. */
function drawAll(pits: PitsSlice, teams: readonly TeamNumber[], seed: string): PitPlan {
  const next = draw(pits, teams, seed);
  if (!next) return tooFew(pits.placements.length + teams.length, pits.placements.length + freeSpots(pits).length);
  return { ok: true, pits: next, teams: [...teams], says: `${plural(teams.length, 'team was', 'teams were')} placed at random.${pits.placements.length > 0 ? ` ${plural(pits.placements.length, 'team', 'teams')} stayed in place.` : ''}` };
}

/** Places every team that is not locked at random. The same layout, locks, teams, and seed give the same pits. */
export function shufflePits(pits: PitsSlice, teams: readonly TeamNumber[], seed: string): PitPlan {
  if (pits.areas.length === 0) return no(NO_LAYOUT);
  const locked = pits.placements.filter((p) => p.locked);
  const stay = new Set(locked.map((p) => p.team));
  // A withdrawn team is not in `teams`, but one with a pit given by hand keeps its place in the draw.
  const rest = [...new Set([...teams, ...pits.placements.map((p) => p.team)])].filter((t) => !stay.has(t));
  if (rest.length === 0) return no(stay.size > 0 ? 'Every team is locked to its pit, so there is no one to place.' : 'No teams are in the list yet. Add them on Teams first.');
  return drawAll({ ...pits, placements: locked }, rest, seed);
}

/** Places only the teams with no pit. No one else moves. */
export function fillPits(pits: PitsSlice, teams: readonly TeamNumber[], seed: string): PitPlan {
  if (pits.areas.length === 0) return no(NO_LAYOUT);
  const placed = new Set(pits.placements.map((p) => p.team));
  const rest = teams.filter((t) => !placed.has(t));
  return rest.length === 0 ? no('Every team has a pit.') : drawAll(pits, rest, seed);
}

// ---------------------------------------------------------------------------
// Changes by hand
// ---------------------------------------------------------------------------

export interface PlaceInput {
  team: TeamNumber;
  /** The pit's label. Absent: a random free pit. */
  pit?: string;
  /** Locked by default when the pit is named, not when it is drawn. */
  lock?: boolean;
  reason?: unknown;
  /** Moves a team that already has a pit. */
  move?: boolean;
}

const isReason = (v: unknown): v is PitReason => typeof v === 'string' && Object.hasOwn(PIT_REASONS, v);
const reasonProblem = (v: unknown): Refusal | null =>
  v === undefined || v === null || isReason(v) ? null : no(`Choose a reason from the list: ${Object.values(PIT_REASONS).join(', ')}.`, 422);

const labelOf = (pits: PitsSlice, team: TeamNumber): string => addPitLabels(pits).find((p) => p.team === team)?.pit ?? '';

/** Puts one team in a named pit, or in a random free one. */
export function placeInPit(pits: PitsSlice, teamList: readonly TeamNumber[], input: PlaceInput, seed = ''): PitPlan {
  const { team } = input;
  if (pits.areas.length === 0) return no(NO_LAYOUT);
  if (!teamList.includes(team)) return no(`Team ${team} is not on the team list. Add it on Teams first.`, 422);
  const badReason = reasonProblem(input.reason);
  if (badReason) return badReason;
  const now = pits.placements.find((p) => p.team === team);
  if (now && !input.move) return no(`Team ${team} already has pit ${labelOf(pits, team)}. Move it, or choose another team.`);
  const others = pits.placements.filter((p) => p.team !== team);

  let spot: PitSpot | undefined;
  if (input.pit === undefined) {
    // Drawn with its own pit still taken, so a move goes somewhere else.
    spot = shuffled(freeSpots(pits), seededRandom(seed))[0];
    if (!spot) return no(ALL_TAKEN);
  } else {
    const label = input.pit.trim().toUpperCase();
    const named = pitSpots(pits.areas).filter((s) => s.label !== '' && s.label === label);
    // A closed cell may share its label with a pit in another area.
    spot = named.find((s) => s.use === 'pit') ?? named[0];
    if (!spot) return no(`There is no pit ${label} in the layout.`, 422);
    if (spot.use === 'blocked') return no(`${label} is not usable${spot.keptFor ? ` (${spot.keptFor})` : ''}. Choose another pit.`);
    if (spot.use === 'reserved') return no(`${label} is kept for ${spot.keptFor}. Choose another pit.`);
    const key = cellKey(spot);
    const there = pits.placements.find((p) => cellKey(p) === key);
    if (there) return no(there.team === team ? `Team ${team} is already in pit ${label}.` : `Pit ${label} has team ${there.team}. Swap the two teams, or choose a free pit.`);
  }
  const reason = isReason(input.reason) ? input.reason : (now?.reason ?? null);
  const locked = input.lock ?? (input.pit !== undefined || reason !== null || now?.locked === true);
  const placement: PitPlacement = { team, areaId: spot.areaId, row: spot.row, column: spot.column, locked, reason: locked ? reason : null };
  return { ok: true, pits: { ...pits, placements: sorted([...others, placement]) }, teams: [team], says: `Team ${team} has pit ${spot.label}.` };
}

/** Two teams trade pits. Both are locked, as any team placed by hand, unless `lock` is false; then each keeps its lock as it was. */
export function swapPits(pits: PitsSlice, first: TeamNumber, second: TeamNumber, lock = true): PitPlan {
  if (first === second) return no('Choose two different teams.', 422);
  const a = pits.placements.find((p) => p.team === first);
  const b = pits.placements.find((p) => p.team === second);
  if (!a || !b) return no(`Team ${a ? second : first} has no pit.`);
  const into = (p: PitPlacement, at: PitPlacement): PitPlacement => ({ ...p, areaId: at.areaId, row: at.row, column: at.column, locked: lock || p.locked });
  const next = { ...pits, placements: pits.placements.map((p) => (p === a ? into(a, b) : p === b ? into(b, a) : p)) };
  return { ok: true, pits: next, teams: [first, second], says: `Team ${first} has pit ${labelOf(next, first)}, and team ${second} has pit ${labelOf(next, second)}.` };
}

/** Frees a team's pit. */
export function removeFromPit(pits: PitsSlice, team: TeamNumber): PitPlan {
  const pit = labelOf(pits, team);
  if (!pit) return no(`Team ${team} has no pit.`);
  return { ok: true, pits: { ...pits, placements: pits.placements.filter((p) => p.team !== team) }, teams: [team], says: `Pit ${pit} is free.` };
}

/** The layout with these freed pits, without the key when there are none. */
export function withFreed(pits: PitsSlice, freed: FreedPit[]): PitsSlice {
  const { freed: _was, ...rest } = pits;
  return freed.length > 0 ? { ...rest, freed } : rest;
}

/** A withdrawal frees the pit of the team, and keeps which one it was. `says` is null for a team with no pit. */
export function freePitOf(pits: PitsSlice, team: TeamNumber): { pits: PitsSlice; says: string | null } {
  const now = pits.placements.find((p) => p.team === team);
  if (!now) return { pits, says: null };
  const pit = labelOf(pits, team);
  const freed = [...(pits.freed ?? []).filter((p) => p.team !== team), { ...now, pit }];
  return { pits: withFreed({ ...pits, placements: pits.placements.filter((p) => p !== now) }, freed), says: `This frees its pit ${pit}.` };
}

/** Gives a team that comes back the pit its withdrawal freed, with its lock and reason, or says why not. `says` is null for a team that lost none. */
export function givePitBack(pits: PitsSlice, team: TeamNumber): { pits: PitsSlice; says: string | null } {
  const was = pits.freed?.find((p) => p.team === team);
  if (!was) return { pits, says: null };
  const next = withFreed(pits, pits.freed!.filter((p) => p !== was));
  const { pit, ...placement } = was;
  const spot = pitSpots(pits.areas).find((s) => cellKey(s) === cellKey(was));
  const there = pits.placements.find((p) => cellKey(p) === cellKey(was));
  if (there) return { pits: next, says: `Pit ${pit}, which it had, has team ${there.team} now. Give it another pit on Pits.` };
  if (spot?.use !== 'pit') return { pits: next, says: `Pit ${pit}, which it had, is not a team pit any more. Give it another pit on Pits.` };
  return { pits: { ...next, placements: sorted([...next.placements, placement]) }, says: `It has pit ${spot.label} again${was.locked ? ', locked as before' : ''}.` };
}

/**
 * The pits a new team list frees. Pits of locked teams were chosen by hand, so
 * `refusal` asks first; the rest can be drawn again. With `askAll` it asks for
 * every pit.
 */
export function pitsFreedBy(pits: PitsSlice, teamList: readonly TeamNumber[], askAll = false) {
  const listed = new Set(teamList);
  const freed = addPitLabels(pits).filter((p) => !listed.has(p.team)).map(({ team, area, pit, locked, reason }) => ({ team, area, pit, locked, reason }));
  const asked = askAll ? freed : freed.filter((p) => p.locked);
  const refusal: Refusal | null =
    asked.length === 0 ? null : { ...no(`This list takes away the ${askAll ? '' : 'locked '}pit of ${plural(asked.length, 'team', 'teams')}. Free the pit first, or confirm the change.`, 409, asked.map((p) => `Team ${p.team} would lose pit ${p.pit}.`)), code: 'confirm' };
  return { freed, refusal, says: `These teams lost their pits: ${named(freed.map((p) => `${p.team} (${p.pit})`))}.` };
}

/** Locks a team to its pit, with a reason if given, or unlocks it. */
export function lockPit(pits: PitsSlice, team: TeamNumber, locked: boolean, reason?: unknown): PitPlan {
  const pit = labelOf(pits, team);
  if (!pit) return no(`Team ${team} has no pit.`);
  const badReason = reasonProblem(reason);
  if (badReason) return badReason;
  const change = (p: PitPlacement): PitPlacement => ({ ...p, locked, reason: !locked ? null : reason === undefined ? p.reason : isReason(reason) ? reason : null });
  return { ok: true, pits: { ...pits, placements: pits.placements.map((p) => (p.team === team ? change(p) : p)) }, teams: [team], says: `Team ${team} is ${locked ? 'locked to' : 'no longer locked to'} pit ${pit}.` };
}

// ---------------------------------------------------------------------------
// Readers
// ---------------------------------------------------------------------------

/** The layout for the desk: every cell with its team, and who still needs a pit. Private. */
export function pitsView(pits: PitsSlice, teamList: readonly TeamNumber[], withdrawn: readonly TeamNumber[] = []) {
  const byCell = new Map(pits.placements.map((p) => [cellKey(p), p]));
  const placed = new Set(pits.placements.map((p) => p.team));
  const spots = pitSpots(pits.areas);
  const count = spots.filter((s) => s.use === 'pit').length;
  const unplaced = teamList.filter((t) => !placed.has(t) && !withdrawn.includes(t));
  const teams = placed.size + unplaced.length;
  return {
    seed: pits.seed,
    counts: { teams, pits: count, taken: placed.size, free: count - placed.size, missing: Math.max(0, teams - count) },
    areas: pits.areas.map((a) => ({
      areaId: a.areaId,
      name: a.name,
      rows: a.rows,
      columns: a.columns,
      labels: a.labels,
      cells: spots
        .filter((s) => s.areaId === a.areaId)
        .map((s) => {
          const p = byCell.get(cellKey(s));
          return { row: s.row, column: s.column, label: s.label, use: s.use, keptFor: s.keptFor, team: p?.team ?? null, locked: p?.locked ?? false, reason: p?.reason ?? null };
        }),
    })),
    unplaced,
    withdrawn: withdrawn.filter((t) => teamList.includes(t) && !placed.has(t)),
  };
}

/** Pits as anyone may see them: each team's area and pit label. Null unless the host turned the pit list on. */
export function publicPits(state: OpenArenaState): { byTeam: Record<TeamNumber, { area: string; pit: string }> } | null {
  if (state.event.settings?.pitList !== true) return null;
  return { byTeam: Object.fromEntries(addPitLabels(state.pits ?? emptyPits()).map((p) => [p.team, { area: p.area, pit: p.pit }])) };
}
