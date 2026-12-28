/**
 * The Reports menu: schedule, results with breakdowns, rankings, the
 * corrections report, held entries, the alliances and the playoff bracket, pits,
 * and a JSON bundle with the log segment
 * that produced them, without pit locks and their reasons. Written to the event folder's exports/ and served for
 * download. Never carries codes or machine settings.
 */

import type { AnyEnvelope, DeskPitsSet } from '@openarena/event-log';
import {
  RECORD_LINE,
  alliancesCsv,
  bracketView,
  correctionsCsv,
  isPlayoffLevel,
  isPracticeMatch,
  heldEntriesCsv,
  matchName,
  pitsCsv,
  playoffsCsv,
  publicPlayoffs,
  rankingsCsv,
  resultsCsv,
  scheduleChangesCsv,
  scheduleCsv,
  sidesPlayed,
  selectionView,
  shapeFromProfile,
  teamLabel,
  teamsCsv,
} from '@openarena/domain';
import { asking } from '../answers.js';
import { atomicWriteLater, Line, type EventFolder } from '../folder.js';
import type { Engine } from './engine.js';

export interface ExportFile {
  name: string;
  contentType: string;
  body: string;
}

export const EXPORT_NAMES = ['teams.csv', 'schedule.csv', 'schedule-changes.csv', 'results.csv', 'rankings.csv', 'corrections.csv', 'held.csv', 'alliances.csv', 'playoffs.csv', 'pits.csv', 'bundle.json'] as const;
export type ExportName = (typeof EXPORT_NAMES)[number];

export function buildExport(engine: Engine, name: ExportName, events: () => AnyEnvelope[]): ExportFile | null {
  const state = engine.state;
  const pack = engine.pack();
  const profile = engine.profile();
  // A made-up event of the simulator says so in the first line. The team list stays as it is, so it can be imported.
  const note = name !== 'teams.csv' && engine.simulation ? 'SIMULATION. A made-up event. Nothing in this file is real.\r\n' : '';
  // The mark at the front tells Excel on Windows that the text is UTF-8, so accented names read right. The team import drops it.
  const csv = (body: string): ExportFile => ({ name, contentType: 'text/csv; charset=utf-8', body: `\ufeff${note}${body}` });
  // Practice matches are never the event's record, so no export carries them.
  const order = state.matches.order.filter((k) => !isPracticeMatch(state.matches.byKey[k]!.match));
  const matches = order.map((k) => state.matches.byKey[k]!.match);
  const results = order.map((k) => state.scoring.results[k]).filter((r) => r !== undefined);
  const shape = profile ? shapeFromProfile(profile, (state.event.settings?.tables ?? []).map((t) => t.tableId)) : { sideIds: [], teamsPerSide: 0 };
  const teams = state.teams.order.map((n) => state.teams.byNumber[n]!);
  const names: Record<string, string> = Object.fromEntries(order.map((k) => [k, matchName(state.matches.byKey[k]!.match)]));
  const teamNames: Record<string, string> = Object.fromEntries(teams.map((t) => [t.number, teamLabel(t, 'full')]));
  const asOf = state.rankings.standings?.asOfMatch ?? null;
  switch (name) {
    case 'teams.csv':
      return csv(teamsCsv(teams, state.pits));
    case 'schedule.csv':
      return csv(scheduleCsv(matches.map((m) => ({ ...m, sides: sidesPlayed(m.sides, state.scoring.results[m.matchKey]) })), shape.sideIds, shape.teamsPerSide, new Set((state.schedule.edits ?? []).flatMap((e) => e.matchKeys)), state.event.settings?.timeZone));
    case 'schedule-changes.csv':
      return csv(scheduleChangesCsv(state.schedule.edits ?? [], names));
    case 'results.csv':
      return pack ? csv(resultsCsv(pack, results, shape.sideIds, names, new Set(matches.filter((m) => isPlayoffLevel(m.level)).map((m) => m.matchKey)))) : null;
    case 'rankings.csv':
      return pack ? csv(rankingsCsv(pack, state.rankings.standings, { teamNames, asOfName: asOf ? (names[asOf] ?? asOf) : null })) : null;
    case 'corrections.csv':
      return csv(correctionsCsv(state.scoring.corrections, state.scoring.disputes, names));
    case 'held.csv':
      return csv(heldEntriesCsv(state.scoring.held));
    // Header only before playoffs, never null: a null export reads as an event not set up.
    case 'alliances.csv': {
      const view = selectionView(state.playoffs);
      return csv(alliancesCsv(view, teamNames, view ? state.playoffs.selection.picksPerAlliance : (pack?.alliances?.picksPerAlliance ?? undefined)));
    }
    case 'playoffs.csv':
      return csv(playoffsCsv(bracketView(state), names, state.scoring.results));
    case 'pits.csv':
      return csv(pitsCsv(state.pits, state.teams.order, teamNames));
    case 'bundle.json':
      return {
        name,
        contentType: 'application/json; charset=utf-8',
        body: `${JSON.stringify(
          {
            ...(engine.simulation ? { simulation: true } : {}),
            recordLine: RECORD_LINE,
            event: state.event.settings,
            mode: state.mode,
            packId: pack?.packId ?? null,
            teams,
            schedule: matches,
            scheduleChanges: state.schedule.edits ?? [],
            results,
            rankings: state.rankings.standings,
            corrections: state.scoring.corrections,
            disputes: state.scoring.disputes,
            held: state.scoring.held,
            playoffs: publicPlayoffs(state) ?? null,
            log: withoutPitLocks(events()),
          },
          null,
          2,
        )}\n`,
      };
  }
}

/**
 * The log with pit locks and their reasons left at the desk. What was done,
 * and to whom, would show a lock. So would the seed of a draw, or where teams
 * were before it: only a locked team stays. Only the last change says where
 * each team is.
 */
function withoutPitLocks(log: AnyEnvelope[]): AnyEnvelope[] {
  const last = log.filter((e) => e.type === 'desk.pits.set').at(-1);
  return log.map((e) => {
    if (e.type !== 'desk.pits.set') return e;
    const { areas, placements, byRole } = e.data as unknown as DeskPitsSet;
    return { ...e, data: { areas, ...(e === last ? { placements: placements.map(({ team, areaId, row, column }) => ({ team, areaId, row, column })) } : {}), byRole } } as unknown as AnyEnvelope;
  });
}

const line = new Line();

/**
 * Writes every export to exports/; returns the names written. The files stay, so they are made once all that is
 * logged is saved, in one go, and of nothing that came since. Rejects, with no file written, when the disk refused it.
 */
export function writeExports(engine: Engine, folder: EventFolder, events: () => AnyEnvelope[], saved: () => Promise<void>): Promise<string[]> {
  return line.add(async () => {
    await saved();
    const files = asking.run({ reads: true, saves: [] }, () => EXPORT_NAMES.map((name) => buildExport(engine, name, events)).filter((f) => f !== null));
    for (const f of files) await atomicWriteLater(folder.path('exports', f.name), f.body);
    return files.map((f) => f.name);
  });
}
