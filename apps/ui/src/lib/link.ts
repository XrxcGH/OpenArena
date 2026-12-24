/**
 * Whether this page reaches the core. A cable that is pulled past a switch closes nothing, so a request on it waits for
 * ever, and a browser has only six connections to one core: reads that hang would leave none for Stop All. So every read
 * ends when the link is lost, and none starts before it is back. Stop All never asks here: it keeps trying.
 */

import { createStore } from './store.js';

/** The state poll has no answer for this long: the link is lost. */
export const LINK_MS = 4000;
/** A read on a link that works has its answer long before this. */
const READ_MS = 30_000;

export const linkDown = createStore(false);
let cut = new AbortController();

export function setLinkDown(down: boolean): void {
  if (down === linkDown.get()) return;
  if (down) cut.abort();
  else cut = new AbortController();
  // A dialog can stand outside the page's own part (Hold.tsx), so the style sheet has to know too.
  globalThis.document?.documentElement?.toggleAttribute?.('data-link-lost', down);
  linkDown.set(down);
}

/** For every read: it ends when the link is lost, and at once while it is. */
export const readSignal = (own?: AbortSignal): AbortSignal => AbortSignal.any([cut.signal, AbortSignal.timeout(READ_MS), ...(own ? [own] : [])]);

/** Resolves once the link is back. */
export function linkBack(): Promise<void> {
  if (!linkDown.get()) return Promise.resolve();
  return new Promise((done) => {
    const off = linkDown.subscribe(() => {
      if (linkDown.get()) return;
      off();
      done();
    });
  });
}
