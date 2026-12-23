/**
 * Asks for the admin code when the core refuses an action because nobody is
 * signed in for it (sessions end at midnight, or another device signs this one
 * out). Both POST helpers (desk.tsx and allinone/client.ts) send through
 * withSignIn, and the shell draws the one dialog (SignInAsk in
 * shell/AdminGate.tsx), so every page and dialog keeps what was typed and goes
 * on after the sign-in. Stop All never comes through here.
 */

import { createStore } from './store.js';

/** The roles this dialog signs in. Official and Field lead have their own sign-in on their pages. */
export type AskRole = 'admin' | 'desk';

/** The role the dialog asks for now, or null while it is closed. */
export const signInAskStore = createStore<AskRole | null>(null);

let hosts = 0;
let waiting: Array<{ role: AskRole; done: (signedIn: boolean) => void }> = [];

/** Answers every action that waits for this role, then shows the next role, if any. */
export function answerSignInAsk(role: AskRole, signedIn: boolean): void {
  const now = waiting.filter((w) => w.role === role);
  waiting = waiting.filter((w) => w.role !== role);
  signInAskStore.set(waiting[0]?.role ?? null);
  for (const w of now) w.done(signedIn);
}

/** The dialog is on the page. Returns the clean-up. With no dialog, a refusal goes straight back to its page. */
export function hostSignInAsk(): () => void {
  hosts += 1;
  return () => {
    hosts -= 1;
    if (hosts > 0) return;
    answerSignInAsk('admin', false);
    answerSignInAsk('desk', false);
  };
}

function ask(role: AskRole): Promise<boolean> {
  if (hosts === 0) return Promise.resolve(false);
  return new Promise((done) => {
    waiting.push({ role, done });
    signInAskStore.set(waiting[0]!.role);
  });
}

/** Sends once. When the refusal names a role to sign in as, asks for the code and sends once more; on Cancel the refusal stands. */
export async function withSignIn<T extends { status: number; signIn?: unknown }>(send: () => Promise<T>): Promise<T> {
  const r = await send();
  if ((r.status !== 401 && r.status !== 403) || (r.signIn !== 'admin' && r.signIn !== 'desk')) return r;
  return (await ask(r.signIn)) ? send() : r;
}
