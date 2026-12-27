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
/** A poll asks again after this, so one question that is never answered is not the last one. */
const POLL_READ_MS = 10_000;

export const linkDown = createStore(false);
/** Down only for this page: the core answers, but it does not let this second desk in. A sign-in and an emergency still go out. */
export const deskShut = createStore(false);
let cut = new AbortController();
/** A save on its way when the link broke gets its answer soon after the link is back, or never. */
const LATE_MS = 5000;
let late = new AbortController();

export function setLinkDown(down: boolean, shut = false): void {
  deskShut.set(down && shut);
  if (down === linkDown.get()) return;
  if (down) cut.abort();
  else {
    cut = new AbortController();
    const old = late;
    late = new AbortController();
    setTimeout(() => old.abort(), LATE_MS);
  }
  // A dialog can stand outside the page's own part (Hold.tsx), so the style sheet has to know too.
  globalThis.document?.documentElement?.toggleAttribute?.('data-link-lost', down);
  linkDown.set(down);
}

/** Ends after this long, or with one of `others`. By hand: a browser from before 2024 has no AbortSignal.any. */
export function endAfter(ms: number, ...others: AbortSignal[]): AbortSignal {
  const end = new AbortController();
  const stop = () => end.abort();
  setTimeout(stop, ms);
  for (const s of others) {
    if (s.aborted) stop();
    else s.addEventListener('abort', stop, { signal: end.signal });
  }
  return end.signal;
}

/** For every read: it ends when the link is lost, and at once while it is. */
export const readSignal = (own?: AbortSignal): AbortSignal => endAfter(READ_MS, cut.signal, ...(own ? [own] : []));

/** For a read that is asked again and again. */
export const pollSignal = (): AbortSignal => readSignal(endAfter(POLL_READ_MS));

/** For every save: its fate is unknown when no answer came by then, and the page goes on. Not for Stop All. */
export const saveSignal = (): AbortSignal => late.signal;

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
