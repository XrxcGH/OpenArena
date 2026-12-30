/**
 * Sends an emergency banner until the core answers, as Stop All does (stopSend.ts). Every copy carries the same id, so
 * the core raises it once. Only one copy waits for an answer at a time: the other connections of the browser stay free
 * for Stop All. The bar at the top (BannerWaiting in shell/alerts.tsx) shows while there is no answer, and can take the
 * banner back: the core then refuses each copy that was still on its way.
 */

import { EMERGENCY_LABELS, type EmergencyKind } from '@openarena/domain';
import { SEND_TIMEOUT_MS } from '../../../desktop/src/stopLoop.js';
import { STATE_NOW_EVENT } from '../api.js';
import { LINK_MS, deskShut, endAfter } from './link.js';
import { withSignIn } from './signInAsk.js';
import { createStore } from './store.js';

const RETRY_MS = 500;
/** Kept for this window: a core that starts again loads the page again. */
const KEPT = 'openarena.banner';
/** A window that was gone for longer does not go on by itself: people may not want the banner any more. */
const KEPT_MS = 10 * 60_000;

export interface Banner {
  kind: EmergencyKind;
  message: string;
  /** Shelter in a storm, and the place this page knows for it. */
  storm?: boolean;
  place?: string;
}
interface Sending extends Banner {
  id: string;
  /** Earlier banners with no answer. This one goes in their place. */
  instead: string[];
  back: boolean;
}
export type BannerAnswer = { ok: true; back: boolean } & Record<string, unknown> | { ok: false; says: string; problems?: string[] };

/** The banner that has no answer yet, or that is being taken back. */
export const bannerWaiting = createStore<Sending | null>(null);

let last: { what: Sending; end: AbortController } | null = null;

function keep(what: Sending | null): void {
  try {
    if (what) sessionStorage.setItem(KEPT, JSON.stringify({ ...what, at: Date.now() }));
    else sessionStorage.removeItem(KEPT);
  } catch {
    // It lasts until the page loads again.
  }
}

/** Null when another banner, or taking it back, went out in its place. */
async function send(what: Sending, onWaiting: () => void = () => {}): Promise<BannerAnswer | null> {
  last?.end.abort();
  const end = new AbortController();
  last = { what, end };
  // The bar never goes on speaking of the one before.
  if (bannerWaiting.get()) bannerWaiting.set(what);
  const wait = () => {
    if (end.signal.aborted) return;
    bannerWaiting.set(what);
    onWaiting();
  };
  const body = JSON.stringify(what.back ? { takeBack: [what.id, ...what.instead] } : { kind: what.kind, message: what.message, ...(what.storm ? { storm: true, place: what.place } : {}), confirm: true, press: what.id, instead: what.instead });
  const untilAnswered = async () => {
    const timer = setTimeout(wait, SEND_TIMEOUT_MS);
    while (!end.signal.aborted) {
      keep(what);
      try {
        const res = await fetch('/api/emergency/raise', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body, signal: endAfter(LINK_MS, end.signal) });
        const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        // The core failed at it: send another copy. A plain refusal is an answer.
        if (res.status < 500 && !end.signal.aborted) {
          clearTimeout(timer);
          bannerWaiting.set(null);
          return { status: res.status, data, signIn: data.signIn };
        }
      } catch {
        // No answer: another copy.
      }
      wait();
      await new Promise((done) => setTimeout(done, RETRY_MS));
    }
    clearTimeout(timer);
    return { status: 0, data: {} as Record<string, unknown>, signIn: undefined };
  };
  // Behind the door of a second desk (shell/SecondDoor.tsx) no dialog could ask.
  const { status, data } = await (deskShut.get() ? untilAnswered() : withSignIn(untilAnswered));
  if (end.signal.aborted) return null;
  last = null;
  keep(null);
  // The strip shows what the core raised together with the message about it, not at its next turn.
  globalThis.window?.dispatchEvent?.(new Event(STATE_NOW_EVENT));
  if (status === 200 && data.ok === true) return { ...data, ok: true, back: what.back };
  return { ok: false, says: typeof data.says === 'string' ? data.says : `OpenArena refused that (${status}).` };
}

/** `onWaiting`: it has no answer yet, and the bar shows it. */
export function raiseBanner(banner: Banner, onWaiting?: () => void): Promise<BannerAnswer | null> {
  // A page on plain http has no randomUUID.
  const id = crypto.randomUUID?.() ?? `${Date.now()}-${Math.random()}`;
  return send({ ...banner, id, instead: last ? [last.what.id, ...last.what.instead].slice(0, 20) : [], back: false }, onWaiting);
}

export async function takeBannerBack(): Promise<BannerAnswer | null> {
  return last ? send({ ...last.what, back: true }) : null;
}

/** Goes on with what this window was sending when its page was loaded again. */
export async function resumeBanner(): Promise<BannerAnswer | null> {
  let kept: (Sending & { at?: number }) | null = null;
  try {
    kept = JSON.parse(sessionStorage.getItem(KEPT) ?? 'null') as (Sending & { at?: number }) | null;
  } catch {
    // Nothing was kept.
  }
  if (!kept || last) return null;
  const { at = 0, ...what } = kept;
  if (!what.back && Date.now() - at > KEPT_MS) {
    keep(null);
    return { ok: false, says: `The ${EMERGENCY_LABELS[what.kind]} banner this window sent earlier was never confirmed. Raise it again if it is still needed.` };
  }
  bannerWaiting.set(what);
  return send(what);
}
