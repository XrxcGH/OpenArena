import { readFileSync } from 'node:fs';
import type { ProgramProfile, SeasonPack } from '@openarena/schemas';

const load = (path: string) => JSON.parse(readFileSync(new URL(`../../schemas/data/${path}.json`, import.meta.url), 'utf8'));

/** A fresh copy of a built-in pack, by pack id. */
export const loadPack = (id: string): SeasonPack => load(`packs/${id}`);
export const loadProfile = (id: string): ProgramProfile => load(`profiles/${id}`);

/** A whole number from 0 to `max`, both included. */
export const int = (r: () => number, max: number) => Math.floor(r() * (max + 1));
