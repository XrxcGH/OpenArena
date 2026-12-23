/**
 * What the crew's calls add up to: who stands where next, what a card is now,
 * the foul counts, and what a yellow card leaves behind. Pure: the core reads
 * the state through these and stores none of it.
 */

import type { SeasonPack } from '@openarena/schemas';
import type { CardKind, FoulKind } from '@openarena/event-log';
import type { ScorerStationDefinition } from '../event.js';
import { isPlayoffLevel } from '../match.js';
import type { OpenArenaState } from '../state.js';
import type { StationEntry } from '../scoring.js';
import type { PublicCards } from './crew-views.js';
import type { CrewCard, CrewField, CrewFoul, CrewRotation, CrewSetup, FoulCounts } from './crew.js';
import { FIELD_STATION_SIDE, HEAD_REFEREE_STATION, type FlatValues } from './review.js';

export const crewField = (setup: CrewSetup | null | undefined, fieldId: string): CrewField | null => setup?.fields.find((f) => f.fieldId === fieldId) ?? null;

/** The scorer stations of one field: each place with boxes, then each scorer. A side scores its own boxes, `field` the shared ones. */
export function crewStations(field: CrewField): ScorerStationDefinition[] {
  return [...field.places.map((p) => ({ ...p, stationId: p.placeId })), ...field.scorers]
    .filter((t) => t.boxes.length > 0)
    .map((t) => ({ stationId: t.stationId, label: t.label, side: t.sides[0] ?? FIELD_STATION_SIDE, sides: [...t.sides], fields: [...t.boxes] }));
}

/** Who stands where when a crew starts: in order, and with too few referees the places that also score come first. */
export function startPlaces(field: CrewField): Record<string, string | null> {
  const first = field.referees.length < field.places.length ? [...field.places].sort((a, b) => Number(b.boxes.length > 0) - Number(a.boxes.length > 0)) : field.places;
  const who = new Map(first.map((p, i) => [p.placeId, field.referees[i]?.refereeId ?? null]));
  return Object.fromEntries(field.places.map((p) => [p.placeId, who.get(p.placeId) ?? null]));
}

/** After a move: each referee stands at the next place around the field. Empty places stay empty and are skipped. */
export function movedPlaces(field: CrewField, now: Readonly<Record<string, string | null>>, direction: CrewRotation['direction'] = 'clockwise'): Record<string, string | null> {
  const used = field.places.map((p) => p.placeId).filter((id) => now[id] != null);
  const from = new Map(used.map((id, i) => [id, used[(i + (direction === 'clockwise' ? used.length - 1 : 1)) % used.length]!]));
  return Object.fromEntries(field.places.map((p) => [p.placeId, from.has(p.placeId) ? now[from.get(p.placeId)!]! : null]));
}

/** Which of the two rotation numbers a match counts for, or null. */
export const rotationKind = (level: string): 'qualification' | 'playoff' | null => (level === 'qualification' ? 'qualification' : isPlayoffLevel(level) ? 'playoff' : null);

// ---------------------------------------------------------------------------
// Fouls
// ---------------------------------------------------------------------------

export function noFouls(sideIds: readonly string[]): FoulCounts {
  return Object.fromEntries(sideIds.map((id) => [id, { minor: 0, major: 0 }]));
}

export function foulCounts(fouls: readonly CrewFoul[], sideIds: readonly string[]): FoulCounts {
  const out = noFouls(sideIds);
  for (const f of fouls) if (!f.removed && out[f.side]) out[f.side]![f.kind] += 1;
  return out;
}

const foulField = (pack: SeasonPack, kind: FoulKind) => pack.scoringSchema.fields.find((f) => f.entry === 'headReferee' && f.scope === 'side' && f.id === `${kind}Fouls`);

/** The counts as the head referee's values, which the season's scoring reads. */
export function foulFlat(pack: SeasonPack, counts: FoulCounts): FlatValues {
  const out: FlatValues = {};
  for (const kind of ['minor', 'major'] as const) {
    const f = foulField(pack, kind);
    if (f) for (const [side, n] of Object.entries(counts)) out[`s.${side}.${f.id}`] = n[kind];
  }
  return out;
}

export function foulPoints(pack: SeasonPack | null): { minor: number; major: number } {
  return { minor: (pack && foulField(pack, 'minor')?.points) ?? 0, major: (pack && foulField(pack, 'major')?.points) ?? 0 };
}

/**
 * The first side where more robots have a box than the season allows, over
 * every station and the head referee, or null. `own` leaves a side alone that
 * the new values did not add to.
 */
export function overLimit(limits: Readonly<Record<string, number>>, entries: Record<string, Pick<StationEntry, 'flat'>>, own: Readonly<Record<string, unknown>>): { side: string; count: number } | null {
  const flat: Record<string, unknown> = {};
  for (const [id, e] of Object.entries(entries)) if (id !== HEAD_REFEREE_STATION) for (const [p, v] of Object.entries(e.flat ?? {})) flat[p] = flat[p] === true || v;
  Object.assign(flat, entries[HEAD_REFEREE_STATION]?.flat ?? {}, own);
  for (const [box, count] of Object.entries(limits)) {
    const has = (m: Readonly<Record<string, unknown>>) => Object.entries(m).filter(([p, v]) => p.startsWith('r.') && p.endsWith(`.${box}`) && v === true).map(([p]) => p.split('.')[1]!);
    for (const side of new Set(has(own))) if (has(flat).filter((s) => s === side).length > count) return { side, count };
  }
  return null;
}

// ---------------------------------------------------------------------------
// Cards
// ---------------------------------------------------------------------------

/** A card that counts, with what it is now. */
export interface CardNow extends CrewCard {
  now: CardKind;
  /** A yellow made it red. */
  second: boolean;
  /** Who has it: a team, or in playoffs an alliance. */
  holder: string;
  part: string;
}

const holderOf = (c: CrewCard): string => (c.team !== null ? `team ${c.team}` : c.alliance !== null ? `alliance ${c.alliance}` : `${c.matchKey} ${c.side}`);

/**
 * Every card that was not taken back, in the order given. A yellow is red when its holder has a yellow already in the
 * same part of the event. A yellow and a red each leave a yellow for later matches.
 */
export function cardsNow(cards: Readonly<Record<string, CrewCard>>, levelOf: (matchKey: string) => string | undefined): CardNow[] {
  const out: CardNow[] = [];
  for (const c of Object.values(cards).filter((x) => !x.withdrawn).sort((a, b) => a.order - b.order)) {
    const level = levelOf(c.matchKey) ?? 'other';
    const part = isPlayoffLevel(level) ? 'playoff' : level;
    const holder = holderOf(c);
    const second = c.card === 'yellow' && out.some((p) => p.part === part && p.holder === holder && (p.matchKey === c.matchKey ? p.card === 'yellow' : p.card !== 'warning'));
    out.push({ ...c, now: second ? 'red' : c.card, second, holder, part });
  }
  return out;
}

/** The yellow cards that posted results left. Those of qualification end when the bracket is published. */
export function publicCards(state: OpenArenaState): PublicCards | null {
  if (!state.crew?.setup) return null;
  const record = (k: string) => state.matches.byKey[k];
  const part = state.playoffs?.bracket.published ? 'playoff' : 'qualification';
  const carried = cardsNow(state.crew.cards, (k) => record(k)?.match.level).filter((c) => c.part === part && c.now !== 'warning' && record(c.matchKey)?.state === 'posted');
  return {
    teams: Object.fromEntries(carried.filter((c) => c.team !== null).map((c) => [c.team!, 'yellow' as const])),
    alliances: Object.fromEntries(carried.filter((c) => c.alliance !== null).map((c) => [String(c.alliance), 'yellow' as const])),
  };
}
