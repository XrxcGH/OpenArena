/**
 * The built-in program profiles and season packs, checked once at load. Game
 * rules come only from these packs: the timer, scorer pages, review, rankings,
 * and exports look a pack up here and never carry rules of their own.
 */

import {
  validatePackForProfile,
  validateProfile,
  type ProgramProfile,
  type SeasonPack,
} from '@openarena/schemas';
import ftcProfile from '@openarena/schemas/data/profiles/ftc.json';
import frcProfile from '@openarena/schemas/data/profiles/frc.json';
import tablePlayProfile from '@openarena/schemas/data/profiles/table-play.json';
import fictionalProfile from '@openarena/schemas/data/profiles/fictional.json';
import ftc202627Pack from '@openarena/schemas/data/packs/ftc-2026-27-biobuzz.json';
import fictionalDemoPack from '@openarena/schemas/data/packs/fictional-demo.json';
import demoFictionalFtcPack from '@openarena/schemas/data/packs/demo-fictional-ftc.json';
import frc2026RebuiltPack from '@openarena/schemas/data/packs/frc-2026-rebuilt.json';
import frc2026AllianceScorePack from '@openarena/schemas/data/packs/frc-2026-alliance-score.json';

export interface BuiltinData {
  profiles: Record<string, ProgramProfile>;
  packs: Record<string, SeasonPack>;
}

/** Validates profiles and packs; a pack or profile that fails never loads, and the reason says why. */
export function loadBuiltinData(profiles: unknown[], packs: unknown[]): BuiltinData & { refused: string[] } {
  const out: BuiltinData & { refused: string[] } = { profiles: {}, packs: {}, refused: [] };
  for (const raw of profiles) {
    const problems = validateProfile(raw);
    const id = (raw as { programId?: string }).programId ?? '(no id)';
    if (problems.length > 0) out.refused.push(`Program profile ${id}: ${problems[0]!.path} ${problems[0]!.message}`);
    else out.profiles[id] = raw as ProgramProfile;
  }
  for (const raw of packs) {
    const pack = raw as SeasonPack;
    const profile = out.profiles[pack.programId];
    const problems = profile ? validatePackForProfile(pack, profile) : [{ path: 'programId', message: `No program profile "${pack.programId}" is loaded.` }];
    if (problems.length > 0) out.refused.push(`Season pack ${pack.packId}: ${problems[0]!.path} ${problems[0]!.message}`);
    else out.packs[pack.packId] = pack;
  }
  return out;
}

export const BUILTIN = loadBuiltinData(
  [ftcProfile, frcProfile, tablePlayProfile, fictionalProfile],
  [ftc202627Pack, fictionalDemoPack, demoFictionalFtcPack, frc2026RebuiltPack, frc2026AllianceScorePack],
);

/** The pack a new event of this program starts with, or null when the program has none yet. */
export function defaultPackFor(programId: string, data: BuiltinData = BUILTIN): SeasonPack | null {
  const id = data.profiles[programId]?.defaultPackId;
  return id ? (data.packs[id] ?? null) : null;
}
