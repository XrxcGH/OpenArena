/**
 * State that outlives a page load: a core restart loads the operator UI again,
 * and setup must still have what was typed. It lasts for this window only
 * (sessionStorage). Never give it a code.
 */

import { useEffect, useState } from 'react';
import type { DeskInfo } from '@openarena/domain';

const PREFIX = 'openarena.kept.';

/** The name a setup field is kept under: one set per event folder. Null outside setup, where nothing is kept. */
export const setupKey = (desk: DeskInfo, part: string): string | null => (desk.wizard.needed ? `${desk.dataDir}|${part}` : null);

export function readKept<T>(name: string | null): T | null {
  if (!name) return null;
  try {
    return JSON.parse(sessionStorage.getItem(PREFIX + name) ?? 'null') as T | null;
  } catch {
    return null;
  }
}

/** Forgets everything kept, once setup is done or another event opens. */
export function clearKept(): void {
  try {
    for (const k of Object.keys(sessionStorage)) if (k.startsWith(PREFIX)) sessionStorage.removeItem(k);
  } catch {
    // Nothing was kept.
  }
}

/** useState, kept under `name`. With no name it is plain useState. */
export function useKept<T>(name: string | null, initial: () => T) {
  const [value, setValue] = useState<T>(() => readKept<T>(name) ?? initial());
  useEffect(() => {
    if (!name) return;
    try {
      sessionStorage.setItem(PREFIX + name, JSON.stringify(value));
    } catch {
      // It lasts until the page loads again.
    }
  }, [name, value]);
  return [value, setValue] as const;
}
