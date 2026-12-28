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

/** A save on a link that works has its answer long before this. After it the button comes back. */
const SAVE_MS = 10_000;
/** The core gives the backup drive 10 s of its own before it answers these. */
const BACKUP_SAVE_MS = 15_000;
const WITH_BACKUP = new Set(['/api/review/commit', '/api/review/post', '/api/correction', '/api/agree/yes']);
/** These may take long and still work: making a schedule, backups and exports, another event, an update, and a sign-in that waits for its turn. */
const SLOW = /^\/api\/(schedule\/(generate|fit|edit)$|day\/schedule$|backup\/|export\/|events\/|core\/restart$|update\/|session$)/;

/** After many wrong ones the core keeps a PIN or a code up to 50 s for its turn, and a backup can follow. */
const CODE_SAVE_MS = 65_000;
const hasCode = (body: unknown): boolean => ['pin', 'code', 'adminCode'].some((k) => typeof (body as Record<string, unknown> | null | undefined)?.[k] === 'string');

/** How long a save waits for its answer, or undefined for as long as it takes. */
export const saveLimit = (path: string, body: unknown): number | undefined => (SLOW.test(path) ? undefined : hasCode(body) ? CODE_SAVE_MS : WITH_BACKUP.has(path) ? BACKUP_SAVE_MS : SAVE_MS);

/** Whether a request ended because its answer did not come in time. */
export const isLate = (err: unknown): boolean => (err as Error | null)?.name === 'AbortError';

/** What a page says then. Nothing is sent again by itself. */
export const unsure = (path: string): string =>
  `OpenArena did not answer. It is not known whether this worked. ${/^\/api\/(match|review|practice)\//.test(path) ? 'Look at the match first' : 'Look at what the page shows first'}, then press again only if it did not.`;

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
