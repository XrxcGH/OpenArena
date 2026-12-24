/** Asks the Results page to open the correction of one match. The page may mount after the ask, so it waits here until it is taken. */

import { createStore, useStore } from './store.js';

const ask = createStore<string | null>(null);

export function requestCorrection(matchKey: string): void {
  ask.set(matchKey);
}

/** The match somebody wants to correct, until `correctionOpened`. */
export const useCorrectionAsk = (): string | null => useStore(ask);

export function correctionOpened(): void {
  ask.set(null);
}
