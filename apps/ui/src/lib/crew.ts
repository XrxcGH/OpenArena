/** The crews the Crew page offers, kept pure so tests read them. The core checks every one again. */

import { crewSetupProblems, startingCrew, type CrewRotation, type CrewSetup, type SeatView } from '@openarena/domain';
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

const SECOND = ' 2';

/** The same crew with one or two scorers for each alliance. The second one has the same boxes, so OpenArena shows where the two differ. */
export function withScorers(fields: CrewSetup['fields'], each: 1 | 2): CrewSetup['fields'] {
  return fields.map((f) => {
    const first = f.scorers.filter((s) => !s.label.endsWith(SECOND));
    // A scorer for both alliances stays alone.
    const twins = each === 1 ? [] : first.filter((s) => s.sides.length === 1).map((s) => ({ ...s, stationId: s.stationId.replace(/^([A-Za-z]+)/, '$12'), label: `${s.label}${SECOND}` }));
    return { ...f, scorers: first.flatMap((s) => [s, ...twins.filter((t) => t.label === `${s.label}${SECOND}`)]) };
  });
}

/** How many scorers each alliance has now, or null when the crew has no scorer of its own for each. */
export function scorersEach(setup: Pick<CrewSetup, 'fields'>): 1 | 2 | null {
  const all = setup.fields.flatMap((f) => f.scorers);
  if (all.length === 0 || all.some((s) => s.sides.length !== 1)) return null;
  return all.some((s) => s.label.endsWith(SECOND)) ? 2 : 1;
}

export const isDeskOnly = (setup: Pick<CrewSetup, 'fields'>): boolean => setup.fields.every((f) => f.places.length === 0 && f.scorers.length === 0);

/** The preset an event uses now, or null when its crew was changed by hand. */
export function presetOf(setup: Pick<CrewSetup, 'fields'>, presets: readonly CrewPreset[]): string | null {
  const shape = (fields: CrewSetup['fields']) => JSON.stringify([...fields].sort((a, b) => a.fieldId.localeCompare(b.fieldId)).map((f) => [f.fieldId, f.places.map((p) => [p.label, p.sides, [...p.boxes].sort()]), f.scorers.map((s) => [s.label, [...s.sides].sort(), [...s.boxes].sort()])]));
  // A second scorer for each alliance is a choice of its own, not another crew.
  const now = shape(withScorers(setup.fields, 1));
  return presets.find((p) => shape(p.fields) === now)?.id ?? null;
}

/** The setup with another crew size. Desk only has no tablets, so the head referee is at the desk. */
export function withPreset(setup: CrewSetup, preset: CrewPreset): CrewSetup {
  const two = scorersEach(setup) === 2;
  return { ...setup, fields: two ? withScorers(preset.fields, 2) : preset.fields, headReferee: preset.id === 'desk' ? 'desk' : isDeskOnly(setup) ? 'tablet' : setup.headReferee };
}

export function seatWords(s: Pick<SeatView, 'link' | 'lastSeenMsAgo'>): { text: string; tone: 'ok' | 'warn' | 'off' } {
  if (s.link === 'here') return { text: 'HERE', tone: 'ok' };
  if (s.link === 'lost') return { text: `NO LINK, SEEN ${Math.round((s.lastSeenMsAgo ?? 0) / 1000)} S AGO`, tone: 'warn' };
  return { text: 'NOT JOINED YET', tone: 'off' };
}

/** "MOVE AFTER 2 MATCHES". */
export const moveWords = (n: number): string => (n === 0 ? 'NEVER' : n === 1 ? 'EVERY MATCH' : `EVERY ${n} MATCHES`);

/** The way around the field, from the red side: "RED NEAR, RED FAR, BLUE FAR, BLUE NEAR". */
export function moveOrder(places: ReadonlyArray<{ label: string }>, direction: CrewRotation['direction']): string {
  const names = places.map((p) => p.label);
  const first = names[names.length - 1]!;
  return (direction === 'counterclockwise' ? names.reverse() : [first, ...names.slice(0, -1)]).join(', ');
}
