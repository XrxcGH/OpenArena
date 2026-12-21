/**
 * Asks the Matches page to open the practice match dialog, from the Event
 * menu, Ctrl+Shift+P, or a console button. The page may mount after the ask
 * (the menu switches pages first), so an ask stays pending until it is taken
 * or goes stale.
 */

import { createStore, useStore } from './store.js';

/** An ask older than this is dropped, so a stale one never opens the dialog later by surprise. */
const STALE_MS = 5000;

const ask = createStore<{ n: number; at: number }>({ n: 0, at: 0 });
let taken = 0;

export function requestPractice(): void {
  ask.set((prev) => ({ n: prev.n + 1, at: Date.now() }));
}

/** The latest ask's number; changes on every ask. */
export function usePracticeAsk(): number {
  return useStore(ask).n;
}

/** True once per fresh ask: the caller opens the dialog. */
export function takePracticeAsk(): boolean {
  const { n, at } = ask.get();
  if (n <= taken) return false;
  taken = n;
  return Date.now() - at < STALE_MS;
}
