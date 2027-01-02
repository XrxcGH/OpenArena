/** The built-in programs and season packs the wizard offers. */

import type { PackChoice, ProgramChoice } from '@openarena/domain';
import type { ProgramProfile, SeasonPack } from '@openarena/schemas';
import ftcProfile from '@openarena/schemas/data/profiles/ftc.json';
import frcProfile from '@openarena/schemas/data/profiles/frc.json';
import tablePlayProfile from '@openarena/schemas/data/profiles/table-play.json';
import fictionalProfile from '@openarena/schemas/data/profiles/fictional.json';
import { BUILTIN } from '../packs.js';

export const PROFILES = [ftcProfile, frcProfile, tablePlayProfile, fictionalProfile] as unknown as ProgramProfile[];
/** Every built-in pack but the made-up one of the made-up program. */
export const PACKS: SeasonPack[] = Object.values(BUILTIN.packs).filter((p) => p.packId !== 'fictional-demo');

/** Whether this program's own rules let OpenArena offer FTC robot control. The core's robot gate and the UI both read it. */
export function offersFtcRobotControl(p: ProgramProfile): boolean {
  return p.robotControl.allowed && (p.robotControl.links as string[]).includes('ftcDs');
}

/** `notOffered` is the profile's text for a program that never offers robot control, or null. */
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
      offered: offersFtcRobotControl(p),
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
