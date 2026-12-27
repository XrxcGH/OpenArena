/** The pit layout, read from the core while a page is open, and the pure helpers the Pits and Teams pages share. */

import { useCallback, useEffect, useRef, useState } from 'react';
import type { PIT_REASONS, PitArea, PitLabels, pitsView } from '@openarena/domain';
import { getOnce } from '../pages/allinone/client.js';
import { linkDown } from './link.js';

export type PitsView = { pitList: boolean; reasons: typeof PIT_REASONS } & ReturnType<typeof pitsView>;
export type PitAreaView = PitsView['areas'][number];
export type PitCellView = PitAreaView['cells'][number];

const POLL_MS = 3000;

/** The last layout that came in, and why there is none. A change answers with the new layout: give it to `setPits`. */
export function usePits() {
  const [pits, set] = useState<PitsView | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const changes = useRef(0);
  const setPits = useCallback((next: PitsView) => {
    changes.current += 1;
    set(next);
  }, []);
  useEffect(() => {
    let cancelled = false;
    // One question at a time, like usePoll.
    let asking = false;
    const tick = async () => {
      if (asking || linkDown.get()) return;
      asking = true;
      const before = changes.current;
      const r = await getOnce('/api/pits');
      asking = false;
      // A read that started before a change is out of date.
      if (cancelled || before !== changes.current || linkDown.get()) return;
      setProblem(r.ok ? null : (r.says ?? 'OpenArena could not read the pits.'));
      if (r.ok) set(r.pits as PitsView);
    };
    void tick();
    const t = setInterval(tick, POLL_MS);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, []);
  return { pits, problem, setPits };
}

/** Each placed team with its pit label. */
export function pitByTeam(pits: PitsView | null): Map<string, PitCellView> {
  return new Map((pits?.areas ?? []).flatMap((a) => a.cells.flatMap((c) => (c.team ? [[c.team, c] as const] : []))));
}

/** An area as typed. Rows, columns, and the start stay text until they are sent. */
export interface AreaDraft {
  areaId?: string;
  name: string;
  rows: string;
  columns: string;
  labels: PitLabels;
  /** The first row's letter, or the first pit's number. */
  start: string;
  cells: PitArea['cells'];
}

const LETTERS: PitLabels = { style: 'letters', startRow: 'A', startNumber: 1, skipClosed: false };

/** A first layout with a pit for each team, a little wider than it is deep. */
export function firstDraft(teams: number): AreaDraft {
  const columns = Math.min(50, Math.ceil(Math.sqrt((teams || 24) * 1.5)));
  return { name: 'Pits', rows: String(Math.ceil((teams || 24) / columns)), columns: String(columns), labels: LETTERS, start: 'A', cells: [] };
}

export function draftOf(area: PitAreaView): AreaDraft {
  const { areaId, name, rows, columns, labels } = area;
  const cells = area.cells.flatMap((c) => (c.use === 'pit' ? [] : [{ row: c.row, column: c.column, use: c.use, label: c.keptFor }]));
  return { areaId, name, rows: String(rows), columns: String(columns), labels, start: labels.style === 'letters' ? labels.startRow : String(labels.startNumber), cells };
}

/** The typed areas, with the closed cells the core has now. */
export function withCellsOf(drafts: readonly AreaDraft[], pits: PitsView): AreaDraft[] {
  const cells = new Map(pits.areas.map((a) => [a.areaId, draftOf(a).cells]));
  return drafts.map((d) => ({ ...d, cells: cells.get(d.areaId ?? '') ?? d.cells }));
}

/** The areas to send. A cell outside the new rows and columns is dropped with them. */
export function areasOf(drafts: readonly AreaDraft[]) {
  return drafts.map((d) => {
    const rows = Number(d.rows);
    const columns = Number(d.columns);
    const labels = { ...d.labels, ...(d.labels.style === 'letters' ? { startRow: d.start } : { startNumber: d.start.trim() ? Number(d.start) : null }) };
    return { ...(d.areaId ? { areaId: d.areaId } : {}), name: d.name, rows, columns, labels, cells: d.cells.filter((c) => c.row <= rows && c.column <= columns) };
  });
}

/** How many team pits the areas hold, or null while a number is missing. */
export function draftPits(drafts: readonly AreaDraft[]): number | null {
  const areas = areasOf(drafts);
  if (areas.some((a) => [a.rows, a.columns].some((n) => !Number.isInteger(n) || n < 1))) return null;
  return areas.reduce((sum, a) => sum + a.rows * a.columns - a.cells.length, 0);
}
