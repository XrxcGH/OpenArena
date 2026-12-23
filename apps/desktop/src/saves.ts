/**
 * Where the desktop app saves a file: straight into a folder, with no window
 * to answer. A native Save window turns the main window off, and Stop All
 * with it. Pure, so it is tested without Electron.
 */

import { existsSync, mkdirSync } from 'node:fs';
import { basename, extname, join } from 'node:path';

/** A file name Windows accepts, with no folder in it. */
export function safeName(name: string): string {
  const clean = name
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-')
    .replace(/[. ]+$/, '')
    .trim();
  return clean || 'export';
}

/** `name` in `dir`, or `name (2)` and on when it is taken: a save never writes over a file. */
export function freePath(dir: string, name: string, taken: (path: string) => boolean = existsSync): string {
  const file = safeName(name);
  const ext = extname(file);
  const stem = basename(file, ext);
  for (let n = 1; ; n += 1) {
    const path = join(dir, n === 1 ? file : `${stem} (${n})${ext}`);
    if (!taken(path)) return path;
  }
}

/** The countries that print on Letter (Unicode CLDR), and the US territories. */
const LETTER = new Set(['US', 'CA', 'MX', 'BZ', 'CR', 'GT', 'NI', 'PA', 'SV', 'CL', 'CO', 'VE', 'PH', 'PR', 'AS', 'GU', 'MP', 'VI']);

/** The paper of a saved PDF, for the two-letter country of this computer's region ('' when it is not known). */
export function paperFor(country: string): 'Letter' | 'A4' {
  return LETTER.has(country) ? 'Letter' : 'A4';
}

/** The first of these folders that is there or can be made; the last one when none can. */
export function saveFolder(dirs: readonly string[], make: (dir: string) => void = (dir) => void mkdirSync(dir, { recursive: true })): string {
  for (const dir of dirs) {
    try {
      make(dir);
      return dir;
    } catch {
      // Try the next one.
    }
  }
  return dirs.at(-1)!;
}
