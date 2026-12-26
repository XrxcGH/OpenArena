// @ts-check
/**
 * EMERGENCY on the referee and scorer tablets: a strip at the foot of the
 * screen, outside the page, so it is in the same place on every page and over
 * every question. One press calls the desk and stops nothing. A call that did
 * not get through is sent again until it does, also after a reload.
 */

import { get, post } from './act.js';
import { h } from './dom.js';

/** The strip's height, taken off the room for the page (crew-parts.js, fitStage). */
export const CALL_STRIP_PX = 56;
export const CALL_WORDS = {
  button: 'EMERGENCY',
  idle: 'CALLS THE DESK. DOES NOT STOP THE MATCH.',
  sending: 'CALLING THE DESK. DOES NOT STOP THE MATCH.',
  called: 'THE DESK IS CALLED. THE MATCH GOES ON.',
  answered: 'THE DESK ANSWERED.',
  noLink: 'NO LINK. GO TO THE DESK. IT KEEPS TRYING.',
  signIn: 'NOT SIGNED IN. GO TO THE DESK.',
};
const KEPT = 'openarena.call';
const ANSWER_SHOWN_MS = 15_000;

/** @typedef {{ callId: string, at: number, sent: boolean }} Call */

/** @returns {Call | null} */
function kept() {
  try {
    const c = JSON.parse(localStorage.getItem(KEPT) ?? 'null');
    // An old one is over: somebody went to the desk long ago.
    return c && typeof c.callId === 'string' && Date.now() - c.at < 3_600_000 ? c : null;
  } catch {
    return null;
  }
}

/** @param {Call | null} c */
function keep(c) {
  try {
    if (c) localStorage.setItem(KEPT, JSON.stringify(c));
    else localStorage.removeItem(KEPT);
  } catch {
    // The call still goes out from this page.
  }
}

/** @type {{ el: HTMLElement, show: (on: boolean) => void } | null} */
let strip = null;

/**
 * Puts the strip on the screen, once per page load.
 * @param {() => string | null} station the scorer station this tablet says it is; a crew seat is known to the desk
 */
export function callStrip(station = () => null) {
  if (strip) return strip;
  /** @type {Call | null} */
  let call = kept();
  let busy = false;
  let answeredAt = 0;
  const says = h('span', { class: 'cs-says', role: 'status', 'aria-live': 'polite' }, CALL_WORDS.idle);
  const button = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', class: 'cs-call' }, CALL_WORDS.button));
  const el = h('div', { id: 'call-strip', class: 'call-strip', role: 'group', 'aria-label': 'Emergency' }, button, says);
  /** @param {string} text @param {string} tone */
  const paint = (text, tone) => {
    if (says.textContent !== text) says.textContent = text;
    el.dataset.tone = tone;
  };
  const send = async () => {
    if (!call || busy) return;
    busy = true;
    const now = call;
    const r = now.sent
      ? await get(`/api/emergency/call?call=${encodeURIComponent(now.callId)}`)
      : await post('/api/emergency/call', { callId: now.callId, agoMs: Date.now() - now.at, stationId: station() });
    busy = false;
    if (r.ok) {
      if (r.answered) {
        call = null;
        answeredAt = Date.now();
      } else call = { callId: r.callId ?? now.callId, at: now.at, sent: r.saved !== false }; // Not saved yet: a core that stops now has not kept it, so it goes out again.
      keep(call);
      return call ? paint(CALL_WORDS.called, 'called') : paint(CALL_WORDS.answered, 'answered');
    }
    if (r.status === 404 && now.sent) {
      // Another event is open now, or the desk answered long ago.
      call = null;
      keep(null);
      return paint(CALL_WORDS.idle, '');
    }
    paint(r.status === 401 || r.status === 403 ? CALL_WORDS.signIn : now.sent ? CALL_WORDS.called : CALL_WORDS.noLink, now.sent ? 'called' : 'bad');
  };
  button.addEventListener('click', () => {
    if (!call) {
      answeredAt = 0;
      const id = globalThis.crypto?.randomUUID?.() ?? `call-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
      call = { callId: id, at: Date.now(), sent: false };
      keep(call);
      paint(CALL_WORDS.sending, 'called');
    }
    void send();
  });
  setInterval(() => {
    if (call) void send();
    else if (answeredAt && Date.now() - answeredAt > ANSWER_SHOWN_MS) {
      answeredAt = 0;
      paint(CALL_WORDS.idle, '');
    }
  }, 2000);
  document.body.append(el);
  document.documentElement.classList.add('has-call-strip');
  if (call) void send();
  strip = {
    el,
    show(on) {
      el.classList.toggle('fs-hidden', !on);
      document.documentElement.classList.toggle('has-call-strip', on);
    },
  };
  return strip;
}
