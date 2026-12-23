/**
 * The programs and season packs the wizard offers. Profiles and packs are
 * data; this file only lists the built-in ones the core bundles. A lane that
 * adds a season pack adds one import line here.
 */

import type { PackChoice, ProgramChoice } from '@openarena/domain';
import type { ProgramProfile, SeasonPack } from '@openarena/schemas';
import ftcProfile from '@openarena/schemas/data/profiles/ftc.json';
import frcProfile from '@openarena/schemas/data/profiles/frc.json';
import tablePlayProfile from '@openarena/schemas/data/profiles/table-play.json';
import fictionalProfile from '@openarena/schemas/data/profiles/fictional.json';
import ftc202627Pack from '@openarena/schemas/data/packs/ftc-2026-27-biobuzz.json';
import demoFictionalFtc from '@openarena/schemas/data/packs/demo-fictional-ftc.json';
import frc2026Rebuilt from '@openarena/schemas/data/packs/frc-2026-rebuilt.json';
import frc2026AllianceScore from '@openarena/schemas/data/packs/frc-2026-alliance-score.json';

export const PROFILES = [ftcProfile, frcProfile, tablePlayProfile, fictionalProfile] as unknown as ProgramProfile[];
export const PACKS = [ftc202627Pack, demoFictionalFtc, frc2026Rebuilt, frc2026AllianceScore] as unknown as SeasonPack[];

/**
 * What the UI reads to gate robot pages. `offered` mirrors the core's own
 * robot gate (allowed and an ftcDs link); `notOffered` is the profile's text
 * for a program that never offers robot control, or null.
 */
export interface ProgramChoiceOut extends ProgramChoice {
  robotControl: { offered: boolean; notOffered: { title: string; body: string[] } | null };
}

/** `scoreOrder` means the pack has no ranking points, so teams list by plain score. */
export interface PackChoiceOut extends PackChoice {
  rankedBy: 'rankingPoints' | 'scoreOrder';
}

export function programChoices(): ProgramChoiceOut[] {
  return PROFILES.map((p) => ({
    programId: p.programId,
    displayName: p.displayName,
    fieldSystems: p.fieldSystems ?? [],
    teamNumberRule: p.teamNumber.rule,
    teamNumberPattern: p.teamNumber.pattern,
    robotControl: {
      offered: Boolean(p.robotControl.allowed && (p.robotControl.links as string[]).includes('ftcDs')),
      notOffered: p.robotControl.notOffered ?? null,
    },
  }));
}

export function packChoices(): PackChoiceOut[] {
  return PACKS.map((p) => ({
    packId: p.packId,
    programId: p.programId,
    gameName: p.gameName,
    seasonLabel: p.seasonLabel,
    fictional: p.fictional === true,
    rankedBy: p.ranking.rankingPointRules.length > 0 ? 'rankingPoints' : 'scoreOrder',
  }));
}

export function profileFor(programId: string): ProgramProfile | null {
  return PROFILES.find((p) => p.programId === programId) ?? null;
}
