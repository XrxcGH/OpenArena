/**
 * The public part of the season, for screens and tablets: the program's side
 * labels, the pack's periods and clock axis, its stations, and the scoring
 * fields a scorer page lays out. Game rules only; nothing about an event,
 * a team, or a person.
 */

import type { ProgramProfile, ScoringField, SeasonPack } from '@openarena/schemas';
import { BUILTIN, defaultPackFor } from './packs.js';

export interface PublicSeason {
  pack: {
    packId: string;
    gameName: string;
    fictional: boolean;
    periods: SeasonPack['periods'];
    clockAxis: SeasonPack['clockAxis'];
    /** Sound cues by match time, so a timer can play them. */
    sounds: SeasonPack['sounds'];
    stations: string[];
    /**
     * Each field as a scorer page lays it out, with its points (per unit, per
     * true, or per choice award) and who the points go to (`self`, the
     * `opponent` for fouls, the `choice` it names, or the `owner` a choice
     * field names), for hints such as "5 points each" and "+5 to Red each".
     * An `owner` credit also names its `ownerField`, so a page can tell
     * that nothing scores while the owner is None.
     */
    scoringFields: Array<Pick<ScoringField, 'id' | 'label' | 'scope' | 'kind' | 'min' | 'max' | 'choices' | 'instances' | 'period' | 'entry' | 'points'> & { credit: { to: ScoringField['credit']['to']; ownerField?: string } }>;
  } | null;
  profile: { programId: string; displayName: string; sides: Array<{ id: string; label: string }> } | null;
}

const PROFILES: ProgramProfile[] = Object.values(BUILTIN.profiles);
const PACKS: SeasonPack[] = Object.values(BUILTIN.packs);

/** Side labels for a profile: its alliances, or numbered tables for table play. */
function sidesOf(profile: ProgramProfile): Array<{ id: string; label: string }> {
  return profile.shape.kind === 'alliance' ? profile.shape.sides.map((s) => ({ id: s.id, label: s.label })) : [];
}

/** Public season data for a program, from the pack with `packId`, else the program's default pack, else its first pack. */
export function publicSeason(programId: string, packId?: string | null, packs: SeasonPack[] = PACKS): PublicSeason {
  const profile = PROFILES.find((p) => p.programId === programId) ?? null;
  const fallbackId = defaultPackFor(programId)?.packId;
  const pack =
    (packId ? packs.find((p) => p.packId === packId) : undefined) ??
    (fallbackId ? packs.find((p) => p.packId === fallbackId) : undefined) ??
    packs.find((p) => p.programId === programId) ??
    null;
  return {
    pack: pack
      ? {
          packId: pack.packId,
          gameName: pack.gameName,
          fictional: pack.fictional,
          periods: pack.periods,
          clockAxis: pack.clockAxis,
          sounds: pack.sounds,
          stations: pack.stations,
          scoringFields: pack.scoringSchema.fields.map((f) => ({
            id: f.id,
            label: f.label,
            scope: f.scope,
            kind: f.kind,
            period: f.period,
            entry: f.entry,
            points: f.points,
            credit: f.credit.to === 'owner' ? { to: f.credit.to, ownerField: f.credit.ownerField } : { to: f.credit.to },
            ...(f.min !== undefined ? { min: f.min } : {}),
            ...(f.max !== undefined ? { max: f.max } : {}),
            ...(f.choices !== undefined ? { choices: f.choices } : {}),
            ...(f.instances !== undefined ? { instances: f.instances } : {}),
          })),
        }
      : null,
    profile: profile ? { programId: profile.programId, displayName: profile.displayName, sides: sidesOf(profile) } : null,
  };
}
