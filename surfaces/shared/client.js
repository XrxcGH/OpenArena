// @ts-check
/**
 * Shared surface client. Connects to the core's live feed, resumes after a
 * drop with the last sequence number, and keeps the screen from ever being
 * blank: it always shows the last picture or a line that says why.
 */

import { groundworkCredit } from './dom.js';
import { EMERGENCY_LABELS, FROM_THE_EVENT, SAYS } from './says.js';

export { SAYS };

/**
 * @typedef {{ t: 'hello', stream: string, lastSeq: number, version: string, startedAt?: string }} Hello
 * @typedef {{ stream: string, seq: number, type: string, data: Record<string, unknown> }} FeedEvent
 * @typedef {{
 *   onState: (state: any) => void,
 *   onEvent?: (event: FeedEvent) => void,
 *   onStatus?: (status: 'connecting' | 'live' | 'reconnecting') => void,
 * }} ConnectOptions
 */

/** Reads public state. */
export async function fetchPublicState() {
  const res = await fetch('/api/public-state', { cache: 'no-store' });
  if (!res.ok) throw new Error(`public-state ${res.status}`);
  return res.json();
}

/** Reads the season's public timing and the program's side labels. */
export async function fetchSeason() {
  const res = await fetch('/api/public-season', { cache: 'no-store' });
  if (!res.ok) throw new Error(`public-season ${res.status}`);
  return res.json();
}

/**
 * The difference between the core's clock and this device's, in ms, so every
 * screen counts the match clock off the same time.
 */
export async function measureClockOffset() {
  const sent = Date.now();
  const res = await fetch('/api/time', { cache: 'no-store' });
  if (!res.ok) throw new Error(`time ${res.status}`);
  const body = /** @type {{ now: number }} */ (await res.json());
  const back = Date.now();
  return body.now - (sent + back) / 2;
}

/**
 * Connects to the live feed with backoff (0.5 s doubling to 10 s).
 * @param {ConnectOptions} options
 */
export function connect(options) {
  let stream = '';
  let lastSeq = 0;
  /** @type {string | null} The core start the client last loaded from. */
  let startedAt = null;
  let delay = 500;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let refresh = null;

  const reloadState = () => {
    if (refresh) return;
    refresh = setTimeout(async () => {
      refresh = null;
      try {
        const state = await fetchPublicState();
        lastSeq = Math.max(lastSeq, state.meta.lastSeq);
        options.onState(state);
      } catch {
        // Keep the last picture; the socket reconnect handles recovery.
      }
    }, 50);
  };

  const open = () => {
    options.onStatus?.(stream ? 'reconnecting' : 'connecting');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const ws = new WebSocket(`${proto}//${location.host}/ws`);
    ws.addEventListener('message', (e) => {
      /** @type {any} */
      let msg;
      try {
        msg = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (msg.t === 'hello') {
        delay = 500;
        if (msg.stream !== stream || msg.lastSeq < lastSeq || (msg.startedAt && msg.startedAt !== startedAt)) {
          // A new stream (first connect, or the core started a new log): load everything.
          // A log that went backwards under the same name is another event folder: load everything too.
          // So is a core that started again: two setup events share one stream name.
          stream = msg.stream;
          startedAt = msg.startedAt ?? null;
          lastSeq = 0;
          reloadState();
          ws.send(JSON.stringify({ t: 'resume', stream, afterSeq: msg.lastSeq }));
        } else {
          ws.send(JSON.stringify({ t: 'resume', stream, afterSeq: lastSeq }));
        }
        options.onStatus?.('live');
      } else if (msg.t === 'events') {
        for (const ev of msg.events) handle(ev);
      } else if (msg.t === 'event') {
        handle(msg.event);
      } else if (msg.t === 'reload') {
        reloadState();
      }
    });
    ws.addEventListener('close', () => {
      options.onStatus?.('reconnecting');
      setTimeout(open, delay);
      delay = Math.min(delay * 2, 10_000);
    });
  };

  /** @param {FeedEvent} ev */
  const handle = (ev) => {
    if (ev.stream !== stream || ev.seq <= lastSeq) return;
    lastSeq = ev.seq;
    options.onEvent?.(ev);
    reloadState();
  };

  open();
}

/**
 * Shows a says-why line in a standby element. A full-screen standby plate
 * carries the software credit at the bottom right when `credit` is on.
 * @param {HTMLElement} el
 * @param {{ what: string, todo: string }} line
 * @param {boolean} [credit]
 */
export function showStandby(el, line, credit = false) {
  el.classList.remove('fs-hidden');
  const key = JSON.stringify([line.what, line.todo, credit]);
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  el.replaceChildren();
  const h = document.createElement('h1');
  h.textContent = line.what;
  el.append(h);
  if (line.todo) {
    const p = document.createElement('p');
    p.textContent = line.todo;
    el.append(p);
  }
  if (credit) el.append(groundworkCredit());
}

/**
 * Shows or hides the latched emergency plate: who raised it, the kind word,
 * and the message. It covers the whole screen and never flashes.
 * @param {HTMLElement} el
 * @param {{ kind: string, message: string } | null} emergency
 */
export function showEmergency(el, emergency) {
  if (!emergency) {
    el.classList.add('fs-hidden');
    el.replaceChildren();
    delete el.dataset.key;
    return;
  }
  const key = `${emergency.kind}|${emergency.message}`;
  el.classList.remove('fs-hidden');
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  const from = document.createElement('p');
  from.className = 'fs-emergency-from';
  from.textContent = FROM_THE_EVENT;
  const kind = document.createElement('p');
  kind.className = 'fs-emergency-kind';
  kind.textContent = `! ${EMERGENCY_LABELS[emergency.kind] ?? 'Message'}`;
  const message = document.createElement('p');
  message.className = 'fs-emergency-message';
  message.textContent = emergency.message;
  el.replaceChildren(from, kind, message);
}

/** A surface that throws shows a sentence and reloads itself, at most once a minute. */
export function restartOnError() {
  const key = 'openarena.lastRestart';
  const fail = () => {
    const last = Number(sessionStorage.getItem(key) ?? '0');
    const body = document.body;
    body.replaceChildren();
    const box = document.createElement('div');
    box.className = 'fs-standby';
    body.append(box);
    showStandby(box, SAYS.restarted);
    if (Date.now() - last > 60_000) {
      sessionStorage.setItem(key, String(Date.now()));
      setTimeout(() => location.reload(), 3000);
    }
  };
  window.addEventListener('error', fail);
  window.addEventListener('unhandledrejection', fail);
}
