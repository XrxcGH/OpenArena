/** The public part of the season, for screens and tablets. Game rules only; nothing about an event, a team, or a person. */

import type { GoalShifts, ProgramProfile, ScoringField, SeasonPack } from '@openarena/schemas';
import { BUILTIN, defaultPackFor } from './packs.js';
import { pieceCounter, rpGoals, scoreCards, type PieceCounter, type RpGoal, type ScoreCard } from './score-cards.js';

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
     * Points and credit give the scorer page its hints, such as "+5 to Red
     * each". An `owner` credit names its `ownerField`, so the page can tell
     * that nothing scores while the owner is None.
     */
    scoringFields: Array<Pick<ScoringField, 'id' | 'label' | 'scope' | 'kind' | 'min' | 'max' | 'choices' | 'instances' | 'period' | 'entry' | 'points'> & { credit: { to: ScoringField['credit']['to']; ownerField?: string } }>;
    /** The score cards of a posted result, in the order of each side's `cards` points. */
    cards: ScoreCard[];
    /** What a side needs for each ranking point beside the win, at this event's tier. */
    rpGoals: RpGoal[];
    /** The game piece the live score counts, or null. */
    pieces: PieceCounter | null;
    /** The rule for goals that take turns, or null when every goal always counts. */
    goalShifts: GoalShifts | null;
  } | null;
  profile: { programId: string; displayName: string; sides: Array<{ id: string; label: string }>; cardOn: 'number' | null } | null;
}

const PROFILES: ProgramProfile[] = Object.values(BUILTIN.profiles);
const PACKS: SeasonPack[] = Object.values(BUILTIN.packs);

/** A profile's alliances; none for table play. */
function sidesOf(profile: ProgramProfile): Array<{ id: string; label: string }> {
  return profile.shape.kind === 'alliance' ? profile.shape.sides.map((s) => ({ id: s.id, label: s.label })) : [];
}

/** Public season data for a program, from the pack with `packId`, else the program's default pack, else its first pack. */
export function publicSeason(programId: string, packId?: string | null, packs: SeasonPack[] = PACKS, tier = 'standard'): PublicSeason {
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
          cards: scoreCards(pack),
          rpGoals: rpGoals(pack, tier),
          pieces: pieceCounter(pack),
          goalShifts: pack.goalShifts ?? null,
        }
      : null,
    profile: profile ? { programId: profile.programId, displayName: profile.displayName, sides: sidesOf(profile), cardOn: profile.cardOn ?? null } : null,
  };
}
