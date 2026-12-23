/** The crews the Crew page offers, kept pure so tests read them. The core checks every one again. */

import { crewSetupProblems, startingCrew, type CrewSetup, type SeatView } from '@openarena/domain';
import type { SeasonPack } from '@openarena/schemas';

export interface CrewPreset {
  id: string;
  label: string;
  fields: CrewSetup['fields'];
}

/** Desk only, then every size this program allows. A size its rules refuse is not offered. */
export function crewPresets(programId: string, pack: SeasonPack, sideIds: readonly string[], fieldIds: readonly string[]): CrewPreset[] {
  const full = startingCrew(programId, pack, fieldIds);
  const tail = (i: number) => (i === 0 ? '' : `-${i + 1}`);
  const options: Array<CrewSetup['fields']> = [
    // One scorer counts for both sides.
    full.fields.map((f, i) => ({
      ...f,
      scorers: f.scorers.length > 1 ? [{ stationId: `scorer${tail(i)}`, label: 'SCORER', sides: [...new Set(f.scorers.flatMap((s) => s.sides))], boxes: [...new Set(f.scorers.flatMap((s) => s.boxes))] }] : f.scorers,
    })),
    full.fields,
    // A second referee for each side.
    full.fields.map((f, i) => ({
      ...f,
      referees: [...f.referees, ...f.places.map((_p, n) => ({ refereeId: `ref${f.places.length + n + 1}${tail(i)}` }))],
      places: [...f.places, ...f.places.map((p) => ({ ...p, placeId: `${p.placeId.replace(/-\d+$/, '')}2${tail(i)}`, label: `${p.label} 2`, boxes: [] }))],
    })),
  ];
  const good = options.filter((fields) => crewSetupProblems({ ...full, fields }, { programId, pack, sideIds, fieldIds }).length === 0);
  return [
    { id: 'desk', label: 'Desk only', fields: fieldIds.map((fieldId) => ({ fieldId, referees: [], places: [], scorers: [] })) },
    ...good.map((fields) => {
      const size = fields[0]!.places.length + fields[0]!.scorers.length;
      return { id: String(size), label: String(size), fields };
    }),
  ];
}

export const isDeskOnly = (setup: Pick<CrewSetup, 'fields'>): boolean => setup.fields.every((f) => f.places.length === 0 && f.scorers.length === 0);

/** The preset an event uses now, or null when its crew was changed by hand. */
export function presetOf(setup: Pick<CrewSetup, 'fields'>, presets: readonly CrewPreset[]): string | null {
  const shape = (fields: CrewSetup['fields']) => JSON.stringify([...fields].sort((a, b) => a.fieldId.localeCompare(b.fieldId)).map((f) => [f.fieldId, f.places.map((p) => [p.label, p.sides, [...p.boxes].sort()]), f.scorers.map((s) => [s.label, [...s.sides].sort(), [...s.boxes].sort()])]));
  const now = shape(setup.fields);
  return presets.find((p) => shape(p.fields) === now)?.id ?? null;
}

/** The setup with another crew size. Desk only has no tablets, so the head referee is at the desk. */
export function withPreset(setup: CrewSetup, preset: CrewPreset): CrewSetup {
  return { ...setup, fields: preset.fields, headReferee: preset.id === 'desk' ? 'desk' : isDeskOnly(setup) ? 'tablet' : setup.headReferee };
}

export function seatWords(s: Pick<SeatView, 'link' | 'lastSeenMsAgo'>): { text: string; tone: 'ok' | 'warn' | 'off' } {
  if (s.link === 'here') return { text: 'HERE', tone: 'ok' };
  if (s.link === 'lost') return { text: `NO LINK, SEEN ${Math.round((s.lastSeenMsAgo ?? 0) / 1000)} S AGO`, tone: 'warn' };
  return { text: 'NOT JOINED YET', tone: 'off' };
}

/** "MOVE AFTER 2 MATCHES". */
export const moveWords = (n: number): string => (n === 0 ? 'NEVER' : n === 1 ? 'EVERY MATCH' : `EVERY ${n} MATCHES`);
