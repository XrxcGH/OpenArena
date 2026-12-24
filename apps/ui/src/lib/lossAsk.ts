/**
 * The question before a match starts while results are lost (apps/core/src/log-loss.ts). Every start goes through the
 * POST helper, from the page, a key, or a gamepad, so it asks wherever the start came from. The shell draws the one
 * dialog (shell/LogLoss.tsx). Stop All never comes through here.
 */

import { createStore } from './store.js';

/** The question that is open, or null. */
export const lossAskStore = createStore<{ says: string; answer: (start: boolean) => void } | null>(null);

let hosts = 0;
/** The dialog is on the page. Returns the clean-up. With no dialog, the refusal goes straight back to its page. */
export function hostLossAsk(): () => void {
  hosts += 1;
  return () => {
    hosts -= 1;
    if (hosts === 0) lossAskStore.get()?.answer(false);
  };
}

/** Sends once. When the start asks about lost results, a person chooses: `goOn` records the choice, and then it sends once more. */
export async function withLossAsk<T extends { code?: unknown; says?: string }>(send: () => Promise<T>, goOn: () => Promise<{ ok: boolean }>): Promise<T> {
  const r = await send();
  if (r.code !== 'lostResults' || hosts === 0 || lossAskStore.get()) return r;
  const start = await new Promise<boolean>((done) => {
    lossAskStore.set({
      says: r.says ?? '',
      answer: (yes) => {
        lossAskStore.set(null);
        done(yes);
      },
    });
  });
  if (!start || !(await goOn()).ok) return r;
  return send();
}
