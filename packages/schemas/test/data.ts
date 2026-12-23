import { readFileSync } from 'node:fs';
import { BUILTIN_PROFILE_FILES, type ProgramProfile } from '../src/index.js';

export const text = (path: string) => readFileSync(new URL(`../data/${path}`, import.meta.url), 'utf8');
export const load = (path: string) => JSON.parse(text(path));

export const profiles = Object.fromEntries(
  BUILTIN_PROFILE_FILES.map((f) => {
    const p = load(`profiles/${f}`) as ProgramProfile;
    return [p.programId, p];
  }),
) as Record<string, ProgramProfile>;
