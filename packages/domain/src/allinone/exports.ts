/**
 * Result exports as CSV. Every file carries the record line so a copy never
 * reads as a FIRST official result.
 */

import type { SeasonPack } from '@fieldside/schemas';
import type { ScheduledMatch } from '../match.js';
import { RECORD_LINE, type Correction, type CorrectionChange, type Dispute, type MatchResult, type Standings } from '../results.js';
import type { StationEntry } from '../scoring.js';
import { toCsv, type CsvCell } from './csv.js';
import { flattenBreakdown, type FlatValues } from './review.js';
import type { TeamRecord } from './teams.js';

const head = (title: string): CsvCell[][] => [[title], [RECORD_LINE], []];

export function teamsCsv(teams: TeamRecord[]): string {
  return toCsv([
    ['number', 'displayName', 'shortName', 'pronunciation', 'city', 'region', 'pitLocation'],
    ...teams.map((t) => [t.number, t.displayName, t.shortName, t.pronunciation, t.city, t.region, t.pitLocation]),
  ]);
}

export function scheduleCsv(matches: ScheduledMatch[], sideIds: string[], teamsPerSide: number): string {
  const cols: string[] = [];
  for (const s of sideIds) for (let i = 1; i <= teamsPerSide; i += 1) cols.push(`${s}${i}`);
  return toCsv([
    ...head('Schedule'),
    ['match', 'level', 'number', 'field', 'scheduledStart', ...cols, 'surrogates'],
    ...matches.map((m) => {
      const cells: CsvCell[] = [m.matchKey, m.level, m.number, m.fieldId, m.scheduledStart];
      for (const s of sideIds) {
        const side = m.sides.find((x) => x.id === s);
        for (let i = 0; i < teamsPerSide; i += 1) cells.push(side?.teams[i] ?? '');
      }
      cells.push(m.sides.flatMap((s) => s.surrogates ?? []).join(' '));
      return cells;
    }),
  ]);
}

export function resultsCsv(pack: SeasonPack, results: MatchResult[], sideIds: string[]): string {
  const paths = new Set<string>();
  const flats = results.map((r) => {
    const flat = flattenBreakdown(r.breakdown);
    Object.keys(flat).forEach((p) => paths.add(p));
    return flat;
  });
  const pathList = [...paths].sort();
  const aggIds = pack.scoringSchema.aggregates.map((a) => a.id);
  const header: string[] = ['match', 'committedAt', 'source', 'official', 'corrected', 'winner', 'tie'];
  for (const s of sideIds) header.push(`${s}Teams`, `${s}Score`, ...aggIds.map((a) => `${s}.${a}`), `${s}RP`, `${s}Disqualified`);
  header.push(...pathList);
  return toCsv([
    ...head(`Match results: ${pack.gameName}`),
    header,
    ...results.map((r, i) => {
      const flat: FlatValues = flats[i]!;
      const cells: CsvCell[] = [r.matchKey, r.committedAt, r.source, r.official, r.supersedes !== undefined, r.result?.winner ?? '', r.result?.tie ?? ''];
      for (const s of sideIds) {
        const side = r.sides.find((x) => x.id === s);
        cells.push(side?.teams.join(' ') ?? '', side?.score ?? '');
        for (const a of aggIds) cells.push(side?.aggregates[a] ?? '');
        cells.push(side ? Object.values(side.rankingPoints).reduce((x, y) => x + y, 0) : '', side?.disqualified.join(' ') ?? '');
      }
      for (const p of pathList) cells.push(flat[p] ?? '');
      return cells;
    }),
  ]);
}

export function rankingsCsv(pack: SeasonPack, standings: Standings | null): string {
  const tbs = pack.ranking.tiebreakers;
  return toCsv([
    ...head(`Rankings${standings?.asOfMatch ? ` after ${standings.asOfMatch}` : ''}`),
    ['rank', 'team', 'matchesCounted', 'wins', 'losses', 'ties', 'rankingScore', ...tbs.map((t) => t.id)],
    ...(standings?.rows ?? []).map((r) => [r.rank, r.team, r.matchesCounted, r.wins, r.losses, r.ties, r.rankingScore, ...tbs.map((t) => r.tiebreakers[t.id] ?? '')]),
  ]);
}

const changeValue = (v: CorrectionChange['before']): string => (v === null || v === '' ? 'none' : String(v));

export function correctionsCsv(corrections: Correction[], disputes: Dispute[]): string {
  return toCsv([
    ...head('Corrections and disputes'),
    ['kind', 'match', 'at', 'role', 'reason', 'before', 'after', 'changes', 'team', 'state', 'secondConfirmation'],
    ...corrections.map((c) => [
      'correction',
      c.matchKey,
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
    ...disputes.map((d) => ['dispute', d.matchKey, d.at, '', '', '', '', '', d.team, d.state, '']),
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
