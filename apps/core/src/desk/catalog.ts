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
import demoFictionalFtc from '@openarena/schemas/data/packs/demo-fictional-ftc.json';

export const PROFILES = [ftcProfile, frcProfile, tablePlayProfile, fictionalProfile] as unknown as ProgramProfile[];
export const PACKS = [demoFictionalFtc] as unknown as SeasonPack[];

export function programChoices(): ProgramChoice[] {
  return PROFILES.map((p) => ({
    programId: p.programId,
    displayName: p.displayName,
    fieldSystems: p.fieldSystems ?? [],
    teamNumberRule: p.teamNumber.rule,
    teamNumberPattern: p.teamNumber.pattern,
  }));
}

export function packChoices(): PackChoice[] {
  return PACKS.map((p) => ({ packId: p.packId, programId: p.programId, gameName: p.gameName, seasonLabel: p.seasonLabel, fictional: p.fictional === true }));
}

export function profileFor(programId: string): ProgramProfile | null {
  return PROFILES.find((p) => p.programId === programId) ?? null;
}
