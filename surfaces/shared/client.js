// @ts-check
/**
 * Shared surface client. Connects to the core's live feed, resumes after a
 * drop with the last sequence number, and keeps the screen from ever being
 * blank: it always shows the last picture or a line that says why.
 */

/** Plain lines, matching the message catalog in @fieldside/domain. */
export const SAYS = {
  connecting: { what: 'Connecting to Fieldside.', todo: 'This screen joins on its own. If it stays here, check that this device is on the event network.' },
  reconnecting: { what: 'Reconnecting to the desk.', todo: 'The last picture stays up while this screen reconnects on its own.' },
  restarted: { what: 'This screen hit an error and restarted.', todo: 'Nothing to do. If it keeps happening, tell the desk.' },
  noMatch: { what: 'No match is loaded yet.', todo: 'The desk loads the next match from the console.' },
};

const EMERGENCY_LABELS = /** @type {Record<string, string>} */ ({
  evacuate: 'Evacuate',
  shelter: 'Shelter in place',
  medical: 'Medical',
  hold: 'Hold',
  custom: 'Message',
});

/**
 * @typedef {{ t: 'hello', stream: string, lastSeq: number, version: string }} Hello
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

/**
 * Connects to the live feed with backoff (0.5 s doubling to 10 s).
 * @param {ConnectOptions} options
 */
export function connect(options) {
  let stream = '';
  let lastSeq = 0;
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
        if (msg.stream !== stream) {
          // A new stream (first connect, or the core started a new log): load everything.
          stream = msg.stream;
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
 * Shows a says-why line in a standby element.
 * @param {HTMLElement} el
 * @param {{ what: string, todo: string }} line
 */
export function showStandby(el, line) {
  el.classList.remove('fs-hidden');
  el.replaceChildren();
  const h = document.createElement('h1');
  h.textContent = line.what;
  const p = document.createElement('p');
  p.textContent = line.todo;
  el.append(h, p);
}

/**
 * Shows or hides the latched emergency banner.
 * @param {HTMLElement} el
 * @param {{ kind: string, message: string } | null} emergency
 */
export function showEmergency(el, emergency) {
  if (!emergency) {
    el.classList.add('fs-hidden');
    el.textContent = '';
    return;
  }
  el.classList.remove('fs-hidden');
  el.textContent = `${EMERGENCY_LABELS[emergency.kind] ?? 'Message'}: ${emergency.message}`;
}

/** A surface that throws shows a sentence and reloads itself, at most once a minute. */
export function restartOnError() {
  const key = 'fieldside.lastRestart';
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
