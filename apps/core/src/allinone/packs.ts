/**
 * Season packs and program profiles the core knows. Packs are data; a new
 * season adds a file and a line here, never a code path.
 */

import type { ProgramProfile, SeasonPack } from '@fieldside/schemas';
import { BUILTIN } from '../packs.js';

/** Built-in packs and profiles, validated once by ../packs.ts; a pack that fails validation never loads. */
export const BUILTIN_PACKS: readonly SeasonPack[] = Object.values(BUILTIN.packs);
export const BUILTIN_PROFILES: readonly ProgramProfile[] = Object.values(BUILTIN.profiles);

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
