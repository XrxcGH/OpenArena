/**
 * The public part of the season, for screens and tablets: the program's side
 * labels, the pack's periods and clock axis, its stations, and the scoring
 * fields a scorer page lays out. Game rules only; nothing about an event,
 * a team, or a person.
 */

import type { ProgramProfile, ScoringField, SeasonPack } from '@fieldside/schemas';
import ftcProfile from '@fieldside/schemas/data/profiles/ftc.json';
import frcProfile from '@fieldside/schemas/data/profiles/frc.json';
import tablePlayProfile from '@fieldside/schemas/data/profiles/table-play.json';
import fictionalProfile from '@fieldside/schemas/data/profiles/fictional.json';
import demoFtcPack from '@fieldside/schemas/data/packs/demo-fictional-ftc.json';

export interface PublicSeason {
  pack: {
    packId: string;
    gameName: string;
    fictional: boolean;
    periods: SeasonPack['periods'];
    clockAxis: SeasonPack['clockAxis'];
    stations: string[];
    scoringFields: Array<Pick<ScoringField, 'id' | 'label' | 'scope' | 'kind' | 'min' | 'max' | 'choices' | 'instances' | 'period' | 'entry'>>;
  } | null;
  profile: { programId: string; displayName: string; sides: Array<{ id: string; label: string }> } | null;
}

const PROFILES = [ftcProfile, frcProfile, tablePlayProfile, fictionalProfile] as unknown as ProgramProfile[];
const PACKS = [demoFtcPack] as unknown as SeasonPack[];

/** Side labels for a profile: its alliances, or numbered tables for table play. */
function sidesOf(profile: ProgramProfile): Array<{ id: string; label: string }> {
  return profile.shape.kind === 'alliance' ? profile.shape.sides.map((s) => ({ id: s.id, label: s.label })) : [];
}

/** Public season data for a program, from the built-in pack with `packId`, or the program's first built-in pack. */
export function publicSeason(programId: string, packId?: string | null, packs: SeasonPack[] = PACKS): PublicSeason {
  const profile = PROFILES.find((p) => p.programId === programId) ?? null;
  const pack = (packId ? packs.find((p) => p.packId === packId) : undefined) ?? packs.find((p) => p.programId === programId) ?? null;
  return {
    pack: pack
      ? {
          packId: pack.packId,
          gameName: pack.gameName,
          fictional: pack.fictional,
          periods: pack.periods,
          clockAxis: pack.clockAxis,
          stations: pack.stations,
          scoringFields: pack.scoringSchema.fields.map((f) => ({
            id: f.id,
            label: f.label,
            scope: f.scope,
            kind: f.kind,
            period: f.period,
            entry: f.entry,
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
