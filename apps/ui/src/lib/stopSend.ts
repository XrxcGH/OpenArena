/**
 * Sends one press of the Stop All button until the core answers, like the desktop Stop All key
 * (apps/desktop/src/stopLoop.ts). In the desktop app the app gets the press too and goes on with it when the core
 * restarts, because this page is taken away then. In a browser this page keeps sending by itself.
 */

import { sendPress } from '../../../desktop/src/stopLoop.js';
import { coreNow, coreTimeKnown } from './coreClock.js';
import { createStore } from './store.js';

/** How many presses of this page have no answer yet. The bar at the top (shell/StopWaiting.tsx) shows while there is one. */
export const stopsWaiting = createStore(0);
/** The presses of this page, whose answers this page says by itself. */
export const ownPresses = new Set<string>();

/** The core's answer. */
export async function sendStopAll(): Promise<unknown> {
  const app = globalThis.window?.openarena?.desktop?.stopAll;
  // In the core's time, which it compares with its own start and with the starts of the matches. The desktop app runs on
  // the core's computer. Another computer's own clock could make this press look older than the match it must stop.
  const at = Math.round(coreNow());
  // A page on plain http has no randomUUID.
  const press = { id: crypto.randomUUID?.() ?? `${at}-${Math.random()}`, at };
  ownPresses.add(press.id);
  void app?.press(press).catch(() => undefined);
  let waited = false;
  try {
    return await sendPress<unknown>(app || coreTimeKnown() ? press : { ...press, at: null }, {
      origin: () => '',
      gone: () => false,
      read: (status, body) => {
        // The core failed at it: send another copy. A plain refusal is an answer.
        if (!body && status >= 500) throw new Error('no answer');
        return body ?? { ok: false };
      },
      lost: () => null,
      waiting: () => {
        waited = true;
        stopsWaiting.set((n) => n + 1);
      },
    });
  } finally {
    if (waited) stopsWaiting.set((n) => n - 1);
    void app?.done(press.id).catch(() => undefined);
  }
}
