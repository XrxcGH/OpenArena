/**
 * Result exports as CSV. Every file carries the record line so a copy never
 * reads as a FIRST official result.
 */

import type { SeasonPack } from '@openarena/schemas';
import { matchName, type ScheduledMatch } from '../match.js';
import { DISPUTE_WORDS, DRAW_NOTE, outcomeWords, rankingColumns, rankingValue } from '../labels.js';
import { RECORD_LINE, type Correction, type CorrectionChange, type Dispute, type MatchResult, type Standings } from '../results.js';
import type { StationEntry } from '../scoring.js';
import { isValidTimeZone } from '../desk.js';
import { toCsv, type CsvCell } from './csv.js';
import { flattenBreakdown, type FlatValues } from './review.js';
import type { TeamRecord } from './teams.js';
import type { ScheduleEdit } from '../schedule.js';
import { NO_SHOW_WORDS, SCHEDULE_EDIT_WORDS } from './schedule-edit.js';
import { addPitLabels, pitSpots, type PitsSlice } from './pits.js';
import { PLAYOFF_SAYS, type BracketView, type SelectionView } from './playoffs.js';

const head = (title: string): CsvCell[][] => [[title], [RECORD_LINE], []];

/** With a pit layout, the pit is the one from it, or empty for a team without one. The typed pit counts only while there is none. */
export function teamsCsv(teams: TeamRecord[], pits?: PitsSlice): string {
  const placed = pits && pits.areas.length > 0 ? new Map(addPitLabels(pits).map((p) => [p.team, p.pit])) : null;
  return toCsv([
    ['number', 'displayName', 'shortName', 'pronunciation', 'city', 'region', 'pitLocation'],
    ...teams.map((t) => [t.number, t.displayName, t.shortName, t.pronunciation, t.city, t.region, placed ? (placed.get(t.number) ?? '') : t.pitLocation]),
  ]);
}

/**
 * One row per pit, then the teams with no pit. Cells kept for something else
 * say what for; cells that are not usable are left out. No locks, reasons, or
 * seed, so a copy can go on the wall.
 */
export function pitsCsv(pits: PitsSlice, teams: readonly string[], teamNames: Record<string, string> = {}): string {
  const placed = addPitLabels(pits);
  const byCell = new Map(placed.map((p) => [`${p.areaId} ${p.row} ${p.column}`, p.team]));
  const row = (area: string, pit: string, team: string, keptFor = ''): CsvCell[] => [area, pit, team, teamNames[team] ?? '', keptFor];
  return toCsv([
    ...head('Pits'),
    ['area', 'pit', 'team', 'teamName', 'keptFor'],
    ...pitSpots(pits.areas)
      .filter((s) => s.use !== 'blocked')
      .map((s) => row(s.area, s.label, byCell.get(`${s.areaId} ${s.row} ${s.column}`) ?? '', s.keptFor)),
    ...teams.filter((t) => !placed.some((p) => p.team === t)).map((t) => row('', '', t)),
  ]);
}

/** A start by the event's clock (this computer's when no zone is set): the date, the time, and the zone. Empty cells when there is none. */
function localStart(iso: string, timeZone: string | undefined): CsvCell[] {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return ['', '', ''];
  const zone = timeZone && isValidTimeZone(timeZone) ? timeZone : Intl.DateTimeFormat().resolvedOptions().timeZone;
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(ms);
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return [`${p.year}-${p.month}-${p.day}`, `${p.hour}:${p.minute}`, zone];
}

/** `scheduledStart` is the exact instant, for programs. The last three columns say the same by the event's clock, for people. */
export function scheduleCsv(matches: ScheduledMatch[], sideIds: string[], teamsPerSide: number, changed: ReadonlySet<string> = new Set(), timeZone?: string): string {
  const cols: string[] = [];
  for (const s of sideIds) for (let i = 1; i <= teamsPerSide; i += 1) cols.push(`${s}${i}`);
  return toCsv([
    ...head('Schedule'),
    ['match', 'matchName', 'level', 'number', 'field', 'scheduledStart', ...cols, 'surrogates', 'noShows', 'changed', 'localDate', 'localTime', 'timeZone'],
    ...matches.map((m) => {
      const cells: CsvCell[] = [m.matchKey, matchName(m), m.level, m.number, m.fieldId, m.scheduledStart];
      for (const s of sideIds) {
        const side = m.sides.find((x) => x.id === s);
        for (let i = 0; i < teamsPerSide; i += 1) cells.push(side?.teams[i] ?? '');
      }
      cells.push(m.sides.flatMap((s) => s.surrogates ?? []).join(' '));
      cells.push(m.sides.flatMap((s) => (s.noShows ?? []).map((n) => n.team)).join(' '));
      cells.push(changed.has(m.matchKey) ? 'yes' : '');
      cells.push(...localStart(m.scheduledStart, timeZone));
      return cells;
    }),
  ]);
}

/** Every change to the published schedule, oldest first, with who made it and why. */
export function scheduleChangesCsv(edits: ScheduleEdit[], names: Record<string, string>): string {
  return toCsv([
    ...head('Schedule changes'),
    ['at', 'change', 'matches', 'matchNames', 'team', 'replacement', 'counts', 'surrogate', 'role', 'reason'],
    ...edits.map((e) => [
      e.at,
      SCHEDULE_EDIT_WORDS[e.kind] ?? e.kind,
      e.matchKeys.join(' '),
      e.matchKeys.map((k) => names[k] ?? k).join('; '),
      e.team,
      e.replacement ?? '',
      e.counts ? NO_SHOW_WORDS[e.counts] : '',
      e.surrogate ? 'yes' : '',
      e.byRole,
      e.reason,
    ]),
  ]);
}

/** `playoffs` holds the playoff match keys: those earn no ranking points, so their cells stay empty. */
export function resultsCsv(pack: SeasonPack, results: MatchResult[], sideIds: string[], names: Record<string, string> = {}, playoffs: ReadonlySet<string> = new Set()): string {
  const paths = new Set<string>();
  const flats = results.map((r) => {
    const flat = flattenBreakdown(r.breakdown);
    Object.keys(flat).forEach((p) => paths.add(p));
    return flat;
  });
  const pathList = [...paths].sort();
  const aggIds = pack.scoringSchema.aggregates.map((a) => a.id);
  const header: string[] = ['match', 'matchName', 'committedAt', 'source', 'official', 'corrected', 'winner', 'tie', 'decidedBy'];
  for (const s of sideIds) header.push(`${s}Teams`, `${s}Score`, ...aggIds.map((a) => `${s}.${a}`), `${s}RP`, `${s}Disqualified`);
  header.push(...pathList);
  return toCsv([
    ...head(`Match results: ${pack.gameName}`),
    header,
    ...results.map((r, i) => {
      const flat: FlatValues = flats[i]!;
      const flag = r.outcome ?? r.result;
      const cells: CsvCell[] = [r.matchKey, names[r.matchKey] ?? r.matchKey, r.committedAt, r.source, r.official, r.supersedes !== undefined, flag?.winner ?? '', flag?.tie ?? '', r.outcome?.criterion ? `tiebreak: ${r.outcome.criterion}` : (r.outcome?.reason ?? '')];
      for (const s of sideIds) {
        const side = r.sides.find((x) => x.id === s);
        cells.push(side?.teams.join(' ') ?? '', side?.score ?? '');
        for (const a of aggIds) cells.push(side?.aggregates[a] ?? '');
        cells.push(side && !playoffs.has(r.matchKey) ? Object.values(side.rankingPoints).reduce((x, y) => x + y, 0) : '', side?.disqualified.join(' ') ?? '');
      }
      for (const p of pathList) cells.push(flat[p] ?? '');
      return cells;
    }),
  ]);
}

export function rankingsCsv(pack: SeasonPack, standings: Standings | null, opts: { teamNames?: Record<string, string>; asOfName?: string | null } = {}): string {
  const layout = rankingColumns(pack.ranking);
  const cols = [layout.score, ...layout.tiebreakers];
  const asOf = opts.asOfName ?? standings?.asOfMatch;
  return toCsv([
    [`Rankings${asOf ? ` after ${asOf}` : ''}`],
    [RECORD_LINE],
    ...(layout.draw ? [[DRAW_NOTE]] : []),
    [],
    ['Rank', 'Team', 'Team name', 'Played', 'Wins', 'Losses', 'Ties', ...cols.map((c) => c.label)],
    ...(standings?.rows ?? []).map((r) => [
      r.rank,
      r.team,
      opts.teamNames?.[r.team] ?? '',
      r.matchesCounted,
      r.wins,
      r.losses,
      r.ties,
      ...cols.map((c) => Number(rankingValue(r, c))),
    ]),
  ]);
}

const changeValue = (v: CorrectionChange['before']): string => (v === null || v === '' ? 'none' : String(v));

export function correctionsCsv(corrections: Correction[], disputes: Dispute[], names: Record<string, string> = {}): string {
  return toCsv([
    ...head('Corrections and requests for review'),
    ['kind', 'match', 'matchName', 'at', 'role', 'reason', 'before', 'after', 'changes', 'team', 'state', 'secondConfirmation'],
    ...corrections.map((c) => [
      'correction',
      c.matchKey,
      names[c.matchKey] ?? c.matchKey,
      c.at,
      c.byRole,
      c.reason,
      Object.entries(c.beforeScores).map(([k, v]) => `${k} ${v}`).join(' '),
      Object.entries(c.afterScores).map(([k, v]) => `${k} ${v}`).join(' '),
      (c.changes ?? []).map((x) => `${x.path}: ${changeValue(x.before)} to ${changeValue(x.after)}`).join('; '),
      '',
      '',
      c.secondConfirmation,
    ]),
    ...disputes.map((d) => ['dispute', d.matchKey, names[d.matchKey] ?? d.matchKey, d.at, '', '', '', '', '', d.team, DISPUTE_WORDS[d.state], '']),
  ]);
}

export function heldEntriesCsv(held: StationEntry[]): string {
  return toCsv([
    ['Held entries: not committed, never aired'],
    [],
    ['match', 'station', 'side', 'rev', 'enteredAt', 'values'],
    ...held.map((e) => [e.matchKey, e.stationId, e.side, e.rev, e.enteredAt, JSON.stringify(e.flat ?? {})]),
  ]);
}

/**
 * The alliances, one row each: captain, picks, any backup, and the lineup that
 * plays. Before selection starts it is the header alone. `picks` sets the
 * pick columns; it defaults to the most picks any alliance has.
 */
export function alliancesCsv(view: SelectionView | null, teamNames: Record<string, string> = {}, picks?: number): string {
  const alliances = view?.alliances ?? [];
  const count = Math.max(picks ?? 0, ...alliances.map((a) => a.picks.length), 1);
  const named = (t: string): string => (teamNames[t] ? `${t} ${teamNames[t]}` : t);
  const pickCols = Array.from({ length: count }, (_, i) => `pick ${i + 1}`);
  return toCsv([
    ...head('Alliances'),
    ['alliance', 'captain', ...pickCols, 'backup', 'lineup'],
    ...alliances.map((a) => [
      a.alliance,
      named(a.captain),
      ...pickCols.map((_, i) => (a.picks[i] !== undefined ? named(a.picks[i]!) : '')),
      a.backup ? `${named(a.backup)}${a.replaced ? ` (replaces ${a.replaced})` : ''}` : '',
      a.lineup.join(' '),
    ]),
  ]);
}

type PlayoffResult = Pick<MatchResult, 'sides' | 'outcome'>;

/**
 * The playoff bracket, one row per series in the format's order: the
 * alliances (or where a waiting slot comes from), each match with its score
 * (and the disqualification or tiebreaker, when that decided it), the winner, and the status. Before the bracket is published it is the
 * header alone.
 */
export function playoffsCsv(bracket: BracketView | null, names: Record<string, string> = {}, results: Record<string, PlayoffResult | undefined> = {}): string {
  const score = (k: string): string => {
    const r = results[k];
    if (!r) return 'not played';
    const of = (id: string) => r.sides.find((x) => x.id === id)?.score ?? 0;
    const how = outcomeWords(r);
    return `Red ${of('red')}, Blue ${of('blue')}${how ? ` (${how})` : ''}`;
  };
  return toCsv([
    ...head(bracket ? `Playoffs: ${bracket.label}` : 'Playoffs'),
    ['series', 'name', 'red alliance', 'blue alliance', 'matches', 'matchNames', 'results', 'winner', 'status'],
    ...(bracket?.series ?? []).map((s) => [
      s.short,
      s.title,
      s.red ?? s.redFrom,
      s.blue ?? s.blueFrom,
      s.matchKeys.join(' '),
      s.matchKeys.map((k) => names[k] ?? k).join('; '),
      s.matchKeys.map(score).join('; '),
      s.winner === null ? '' : PLAYOFF_SAYS.fromSeed(s.winner),
      PLAYOFF_SAYS.status[s.status],
    ]),
  ]);
}
