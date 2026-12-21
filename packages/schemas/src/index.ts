export * from './profile.js';
export * from './pack.js';
export * from './validate.js';
export { sha256Hex } from './sha256.js';

/** File names of the built-in data under data/ (loaded by the core and by tests). */
export const BUILTIN_PROFILE_FILES = ['ftc.json', 'frc.json', 'table-play.json', 'fictional.json'] as const;
export const BUILTIN_PACK_FILES = [
  'ftc-2026-27-biobuzz.json',
  'fictional-demo.json',
  'demo-fictional-ftc.json',
  'frc-2026-rebuilt.json',
  'frc-2026-alliance-score.json',
] as const;
