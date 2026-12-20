/**
 * Season packs and program profiles the core knows. Packs are data; a new
 * season adds a file and a line here, never a code path.
 */

import type { ProgramProfile, SeasonPack } from '@fieldside/schemas';
import demoPack from '@fieldside/schemas/data/packs/demo-fictional-ftc.json';
import ftcProfile from '@fieldside/schemas/data/profiles/ftc.json';
import frcProfile from '@fieldside/schemas/data/profiles/frc.json';
import tablePlayProfile from '@fieldside/schemas/data/profiles/table-play.json';
import fictionalProfile from '@fieldside/schemas/data/profiles/fictional.json';

export const BUILTIN_PACKS: readonly SeasonPack[] = [demoPack as unknown as SeasonPack];
export const BUILTIN_PROFILES: readonly ProgramProfile[] = [ftcProfile, frcProfile, tablePlayProfile, fictionalProfile] as unknown as ProgramProfile[];

export class PackRegistry {
  #packs = new Map<string, SeasonPack>();
  #profiles = new Map<string, ProgramProfile>();

  constructor(packs: readonly SeasonPack[] = BUILTIN_PACKS, profiles: readonly ProgramProfile[] = BUILTIN_PROFILES) {
    for (const p of packs) this.#packs.set(p.packId, p);
    for (const p of profiles) this.#profiles.set(p.programId, p);
  }

  addPack(pack: SeasonPack): void {
    this.#packs.set(pack.packId, pack);
  }

  pack(id: string | null | undefined): SeasonPack | null {
    return id ? (this.#packs.get(id) ?? null) : null;
  }

  profile(id: string | null | undefined): ProgramProfile | null {
    return id ? (this.#profiles.get(id) ?? null) : null;
  }

  packs(): SeasonPack[] {
    return [...this.#packs.values()];
  }

  profiles(): ProgramProfile[] {
    return [...this.#profiles.values()];
  }
}
