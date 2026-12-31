// @ts-check
/**
 * Shared surface client. Connects to the core's live feed, resumes after a
 * drop with the last sequence number, and keeps the screen from ever being
 * blank: it always shows the last picture or a line that says why.
 */

import { READ_MS, fetchWithin } from './act.js';
import { setMoved } from './clock.js';
import { groundworkCredit } from './dom.js';
import { setEventZone } from './event-time.js';
import { EMERGENCY_LABELS, SAYS, crashLine } from './says.js';

export { SAYS };

/**
 * @typedef {{ t: 'hello', stream: string, lastSeq: number, version: string, startedAt?: string, rewrites?: number, now?: number, beatMs?: number }} Hello
 * @typedef {{ stream: string, seq: number, type: string, data: Record<string, unknown>, at?: string, result?: object }} FeedEvent
 * @typedef {{ now: number, n?: number, emergency?: { kind: string, message: string } | null, fields?: Array<{ fieldId: string, matchKey: string | null, state: string | null, startedAt: string | null }>, break?: import('./screen-order.js').PlannedBreak | null, fun?: { title: string, from: number, to: number } | null, crowd?: import('./model.js').CrowdLive, find?: { name: string, until: number }, group?: string }} Beat
 * @typedef {{
 *   onState: (state: any) => void,
 *   onEvent?: (event: FeedEvent) => void,
 *   onUrgent?: (change: (state: any) => any) => void,
 *   onStatus?: (status: 'connecting' | 'live' | 'reconnecting', silentMs?: number) => void,
 *   onClock?: (offsetMs: number) => void,
 *   onBeat?: (beat: Beat) => void,
 *   onRead?: () => void,
 *   onUpdated?: () => void,
 *   followsMatch?: boolean,
 * }} ConnectOptions
 */

const DEVICE = 'fs-screen-id';
/** A word this browser made up and keeps, so the desk can give the screen a name. New each time where nothing can be kept. */
function deviceId() {
  const made = Array.from(crypto.getRandomValues(new Uint8Array(8)), (n) => (n % 36).toString(36)).join('');
  try {
    const kept = localStorage.getItem(DEVICE) ?? '';
    if (/^[a-z0-9]{8}$/.test(kept)) return kept;
    localStorage.setItem(DEVICE, made);
  } catch {
    // The name then lasts until the page is loaded again.
  }
  return made;
}

/**
 * Reads one of the core's public answers. After a link died, a browser may send the
 * request on an old connection that never answers, so it gives up after `ms`.
 * @param {string} name @param {number} [ms] @returns {Promise<any>}
 */
function read(name, ms = READ_MS) {
  return fetchWithin(`/api/${name}`, { cache: 'no-store' }, ms, async (res) => {
    if (!res.ok) throw new Error(`${name} ${res.status}`);
    return res.json();
  });
}

/** Reads public state. @param {number} [ms] How long it may take. */
export async function fetchPublicState(ms) {
  // The desk's preview of the screen after the post needs the result that waits for it; the core gives it to the desk only.
  const q = new URLSearchParams(location.search ?? '');
  return read(q.get('preview') === '1' && q.get('as') === 'posted' ? 'public-state?unposted=1' : 'public-state', ms);
}

/** Reads the season's public timing and the program's side labels. */
export async function fetchSeason() {
  return read('public-season');
}

/**
 * Reads the season now, and again when the open event has another season
 * pack or its own lengths or points changed. Returns the function that takes each public state.
 * @param {(season: any) => void} onSeason
 * @returns {(state: any) => void}
 */
export function followSeason(onSeason) {
  /** @type {string | null} */
  let asked = null;
  /** @type {string | null} */
  let have = null;
  /** The last change to the event's own values this page has read the season for. Null: none yet. @type {number | null} */
  let rules = null;
  /** @param {string | null} packId */
  const load = (packId) => {
    asked = packId;
    fetchSeason().then(
      (s) => {
        have = s.pack?.packId ?? null;
        onSeason(s);
      },
      () => {
        // The page works without it. The next state asks again.
        asked = null;
        rules = null;
      },
    );
  };
  load(null);
  return (state) => {
    const packId = state?.event?.seasonPackId;
    const seq = state?.event?.rulesSeq ?? 0;
    // The first state may be newer than the first read, so an event with its own values is read once more.
    if (packId && ((packId !== asked && packId !== have) || seq !== (rules ?? 0))) load(packId);
    if (packId) rules = seq;
  };
}

/**
 * The difference between the core's clock and this device's, in ms, so every
 * screen counts the match clock off the same time.
 */
export async function measureClockOffset() {
  const sent = Date.now();
  const body = /** @type {{ now: number, moved?: Record<string, number> }} */ (await read('time'));
  const back = Date.now();
  setMoved(body.moved);
  return body.now - (sent + back) / 2;
}

/** The events a screen draws at once, without waiting for the state that has them. */
const URGENT = new Set(['emergency.raised', 'emergency.cleared', 'match.aborted']);

/** The ones a screen for the crowd draws from the message too, with `followsMatch`. */
const URGENT_THERE = new Set(['match.loaded', 'match.started', 'match.posted']);

/** The public events that move a stopped match on. The state that has them draws what it became. */
const PAST_STOP = new Set(['match.unloaded', 'match.loaded', 'match.started', 'score.review.started', 'score.review.decided']);

/** `state` with one urgent event in it, as the core's own reducers put it there. @param {any} state @param {FeedEvent} ev */
function withUrgent(state, ev) {
  const data = /** @type {any} */ (ev.data);
  if (ev.type === 'match.aborted') {
    const record = state.matches?.byKey?.[data.matchKey];
    if (record?.state !== 'running' && record?.state !== 'loaded') return state;
    return { ...state, matches: { ...state.matches, byKey: { ...state.matches.byKey, [data.matchKey]: { ...record, state: 'aborted', period: null } } } };
  }
  if (URGENT_THERE.has(ev.type)) return withMatch(state, ev);
  const up = state.alerts?.emergency ?? null;
  if (ev.type === 'emergency.cleared' && up && up.kind !== data.kind) return state;
  return { ...state, alerts: { ...state.alerts, emergency: ev.type === 'emergency.raised' ? { kind: data.kind, message: data.message, ...(data.place ? { place: data.place } : {}) } : null } };
}

/** `state` with a match loaded, started, or posted. The state that comes after it has the rest, such as the new rankings. @param {any} state @param {FeedEvent} ev */
function withMatch(state, ev) {
  const data = /** @type {any} */ (ev.data);
  const k = data.matchKey;
  const record = state.matches?.byKey?.[k];
  if (!record) return state;
  /** @param {object} next @param {object} onField */
  const put = (next, onField) => ({ ...state, matches: { ...state.matches, byKey: { ...state.matches.byKey, [k]: next }, onField } });
  const { onField = {} } = state.matches;
  if (ev.type === 'match.loaded') {
    const { stopped: _stopped, goalFirst: _goalFirst, savedAt: _savedAt, drivers: _drivers, ...rest } = record;
    return put({ ...rest, state: 'loaded', isReplay: data.isReplay, period: null, startedAt: null, since: ev.at, match: { ...record.match, fieldId: data.fieldId, sides: data.sides } }, { ...onField, [data.fieldId]: k });
  }
  if (ev.type === 'match.started') {
    if (record.state !== 'loaded') return state;
    const startedSeq = Math.max(0, ...Object.values(state.matches.starts ?? {}), ...Object.values(state.matches.byKey).map((r) => r.startedSeq ?? 0)) + 1;
    const next = put({ ...record, state: 'running', startedAt: ev.at, startedSeq, since: ev.at }, onField);
    const card = state.alerts?.statusCard;
    return card?.fieldId && card.fieldId === data.fieldId ? { ...next, alerts: { ...state.alerts, statusCard: null } } : next;
  }
  // An older core sends no result with the post.
  if (!ev.result || record.state === 'posted') return state;
  const from = Date.parse(ev.at ?? '');
  const postedSeq = Math.max(0, ...Object.values(state.matches.byKey).map((r) => r.postedSeq ?? 0)) + 1;
  const next = put({ ...record, state: 'posted', postedAt: ev.at, since: ev.at, postedSeq }, Object.fromEntries(Object.entries(onField).map(([f, m]) => [f, m === k ? null : m])));
  const { screens } = state;
  return {
    ...next,
    results: { ...state.results, [k]: ev.result },
    ...(screens?.results ? { screens: { ...screens, results: [{ matchKey: k, from, until: from + screens.resultSec * 1000 }, ...screens.results.filter((/** @type {{ matchKey: string }} */ r) => r.matchKey !== k)] } } : {}),
  };
}

/** A wait with jitter, between half of it and all of it, so many screens do not all ask at once. @param {number} ms */
const jittered = (ms) => ms / 2 + Math.random() * (ms / 2);

/** How often a page looks at how long the core has been silent. */
const CHECK_MS = 500;

/** A look this late means the device slept or the tab was held back, not that the core went silent. */
const SLEPT_MS = 2000;

/** The shortest silence that ends a link. With CHECK_MS, a page notices a dead link within 5 s. */
const SILENT_MS = 4000;

/** The longest wait before a new connection. The core is on the local network, and a screen shows old things until it is back. */
const LONGEST_WAIT_MS = 2000;

/** How long a new connection may take to say hello before the page tries another. */
const HELLO_MS = 8000;

/** This many links in a row that end with no hello, or one that got no answer at all, and the page reads the state itself. */
const MISSES = 3;

/** A page that opens reads the state itself when no link said hello by then. */
const FIRST_READ_MS = 3000;

/** How often it reads then, and the longest wait after reads that failed. */
const READ_EVERY_MS = 4000;
const READ_LONGEST_MS = 20_000;

/**
 * Connects to the live feed with backoff (0.5 s doubling to 2 s). A state
 * fetch that fails is tried again with backoff too, up to 10 s.
 *
 * `onUpdated` says the core is another version than the one this page's first link met, so the page has old code.
 *
 * A link can die and stay open, and a browser never says so. The core sends a
 * small message every `beatMs` (from its hello); when nothing at all comes for
 * a few of them, the page drops the link itself, says so with how long it was
 * silent, connects again, and loads the state again. A core that names no
 * `beatMs` is an older one, and is never given up on. A page that has a
 * picture is `live` again only once the state it missed has landed.
 *
 * An emergency raised or cleared, and a stopped match, never wait for a fetch:
 * `onUrgent` gets the change to make to the state on screen, at once. A state
 * fetched before such an event has it added, so an older answer undoes nothing.
 * With `followsMatch` a match that is loaded, started, or posted does the same.
 *
 * A browser can stop opening links to the core for good while its requests still
 * work: Chrome does when a page goes away in the middle of connecting. So a page
 * that gets no link reads the state every few seconds, and `onRead` says that one
 * landed. It is never `live` then, and goes on trying for a link.
 *
 * `onClock` gets the core's clock minus this device's from each hello and each
 * of the core's regular messages, a rough reading beside what
 * measureClockOffset answers. `onBeat` gets each of those messages whole. `tell` sends the core a
 * message about this screen, and says it again on every new connection.
 * @param {ConnectOptions} options
 * @returns {{ tell: (msg: { t: string, [key: string]: unknown }) => void, reload: () => void }} `reload` loads the state again.
 */
export function connect(options) {
  let stream = '';
  let lastSeq = 0;
  /** @type {string | null} The version of the core this page met first. */
  let version = null;
  /** @type {string | null} The core start the client last loaded from. */
  let startedAt = null;
  /** How often the core had changed what was already out (its hello's `rewrites`) at the last load of everything. */
  let rewrites = 0;
  let delay = 500;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let refresh = null;
  /** @type {ReturnType<typeof setTimeout> | null} The next try of a fetch that failed. */
  let retry = null;
  let retryDelay = 500;
  let up = false;
  /** Counts logs, so an answer asked of an earlier one is dropped. */
  let log = 0;
  /** The sequence of the state the screen shows; -1 before the first of this log. */
  let loadedSeq = -1;
  /** The fetch that brought that state. */
  let loadedBy = 0;
  /** True once a state has landed: the page has a picture, which may be old. */
  let drawn = false;
  /** @type {FeedEvent[]} Urgent events of this log that the state on screen was fetched without. */
  let ahead = [];
  /** @type {FeedEvent[]} Urgent events that came while more missed ones are on their way: a later one may undo them, so they wait for the last. */
  let unsettled = [];
  /** The last event that moved a stopped match on. A picture from before it would show the stopped match running. */
  let movedOnSeq = 0;
  /** How many fetches have gone out. */
  let asked = 0;
  /** True from the moment a load is wanted until the newest fetch for it answers. */
  let owed = false;
  /** @type {number | null} After a reconnect that owes a state: how many fetches had gone out before it. A later one that lands makes the page live. */
  let behind = null;
  /** @type {WebSocket | null} The link that is up. */
  let socket = null;
  /** Links in a row that ended with no hello. */
  let misses = 0;
  /** @type {ReturnType<typeof setTimeout> | null} The next read of a page that gets no link. */
  let reading = null;
  let readWait = READ_EVERY_MS;
  /** Counts these reads, so one that a link overtook asks for no more. */
  let reads = 0;
  /** The last thing this screen told the core about itself. */
  let told = '';

  const stopRetry = () => {
    if (retry) clearTimeout(retry);
    retry = null;
  };

  /** Says the page is live, once a fetch asked after the reconnect has landed. @param {number} mine */
  const caughtUp = (mine) => {
    if (behind === null || mine <= behind) return;
    behind = null;
    options.onStatus?.('live');
  };

  /** @param {any} state */
  const caughtUpState = (state) => ahead.reduce(withUrgent, state);

  /** Draws the urgent events that came, now. Missed events come in lots, so only where the last lot ends is drawn. */
  const drawUrgent = () => {
    if (unsettled.length === 0) return;
    ahead.push(...unsettled);
    unsettled = [];
    try {
      options.onUrgent?.(caughtUpState);
    } catch {
      // Keep the last picture; the next state draws again.
    }
  };

  const load = async () => {
    const from = log;
    const mine = ++asked;
    let state;
    try {
      // Longer on each try, so a slow network still gets its state.
      state = await fetchPublicState(READ_MS + retryDelay);
    } catch {
      // Keep the last picture and try again. With the socket down, the next hello asks instead.
      if (owed && up && !retry && !refresh) {
        retry = setTimeout(() => {
          retry = null;
          void load();
        }, jittered(retryDelay));
        retryDelay = Math.min(retryDelay * 2, 10_000);
      }
      return;
    }
    // An answer from an earlier log, or older than the one shown, is dropped.
    if (from !== log) return;
    // At the same sequence, the one asked first is the older one: an event may have been saved late between them.
    if (state.meta.lastSeq < loadedSeq || (state.meta.lastSeq === loadedSeq && mine < loadedBy) || (drawn && state.meta.lastSeq < movedOnSeq)) return caughtUp(mine);
    loadedSeq = state.meta.lastSeq;
    loadedBy = mine;
    ahead = ahead.filter((ev) => ev.seq > loadedSeq);
    unsettled = unsettled.filter((ev) => ev.seq > loadedSeq);
    drawn = true;
    lastSeq = Math.max(lastSeq, loadedSeq);
    if (mine === asked && !refresh) {
      owed = false;
      retryDelay = 500;
      stopRetry();
    }
    try {
      setEventZone(state.event?.timeZone);
      options.onState(caughtUpState(state));
    } catch {
      // Keep the last picture; the next state draws again.
    }
    caughtUp(mine);
  };

  const reloadState = () => {
    owed = true;
    stopRetry();
    if (refresh) return;
    refresh = setTimeout(() => {
      refresh = null;
      void load();
    }, 50);
  };

  /** Reads the state with no link, and again until there is one. */
  const readAlone = async () => {
    const mine = ++reads;
    // The newest answer is the right one, also from a log that went backwards.
    log += 1;
    loadedSeq = -1;
    ahead = [];
    unsettled = [];
    movedOnSeq = 0;
    owed = true;
    const was = loadedBy;
    await load();
    if (up || mine !== reads) return;
    const landed = loadedBy !== was;
    readWait = landed ? READ_EVERY_MS : Math.min(readWait * 2, READ_LONGEST_MS);
    reading = setTimeout(readAlone, jittered(readWait));
    if (landed) options.onRead?.();
  };

  const open = () => {
    options.onStatus?.(stream ? 'reconnecting' : 'connecting');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    // Say which surface this is, so the desk's ready check can count screens. Never a secret.
    const kind = (location.pathname ?? '/').split('/')[2] || 'front';
    const q = new URLSearchParams(location.search ?? '');
    const id = new URLSearchParams({ surface: kind });
    for (const k of ['station', 'field']) {
      const v = q.get(k);
      if (v) id.set(k, v);
    }
    // The host's own name for this screen, for the list on the desk.
    const name = q.get('name')?.trim();
    if (name) id.set('name', name.slice(0, 24));
    // The desk's projector preview says so, and the core leaves it out of the screen count.
    if (q.get('preview') === '1') id.set('preview', '1');
    else if (id.get('surface') === 'display' || id.get('surface') === 'pit') id.set('id', deviceId());
    const ws = new WebSocket(`${proto}//${location.host}/ws?${id}`);
    let over = false;
    let heard = performance.now();
    let checked = heard;
    let limit = HELLO_MS;
    let greeted = false;
    /** Ends this link once, however it ended. @param {number} [silentMs] */
    const end = (silentMs) => {
      if (over) return;
      over = true;
      clearInterval(watch);
      up = false;
      socket = null;
      behind = null;
      stopRetry();
      options.onStatus?.('reconnecting', silentMs);
      if (!greeted) misses += silentMs === undefined ? 1 : MISSES;
      if (misses >= MISSES && !reading) reading = setTimeout(readAlone, 0);
      setTimeout(open, jittered(delay));
      delay = Math.min(delay * 2, LONGEST_WAIT_MS);
    };
    const watch = setInterval(() => {
      const at = performance.now();
      if (at - checked > SLEPT_MS) heard = at;
      checked = at;
      if (at - heard < limit) return;
      // The state may have moved on while the link was dead: load it on the next hello, whatever that says.
      owed = true;
      end(at - heard);
      try {
        ws.close();
      } catch {
        // It is given up on either way.
      }
    }, CHECK_MS);
    ws.addEventListener('message', (e) => {
      if (over) return;
      heard = performance.now();
      /** @type {any} */
      let msg;
      try {
        msg = JSON.parse(String(e.data));
      } catch {
        return;
      }
      if (msg.t === 'hello') {
        delay = 500;
        retryDelay = 500;
        up = true;
        greeted = true;
        misses = 0;
        readWait = READ_EVERY_MS;
        if (reading) clearTimeout(reading);
        reading = null;
        socket = ws;
        limit = msg.beatMs > 0 ? Math.max(SILENT_MS, msg.beatMs * 4) : Infinity;
        version ??= msg.version ?? null;
        if (version !== null && msg.version !== version) options.onUpdated?.();
        if (Number.isFinite(msg.now)) options.onClock?.(msg.now - Date.now());
        if (msg.stream !== stream || msg.lastSeq < lastSeq || (msg.startedAt && msg.startedAt !== startedAt) || (msg.rewrites ?? 0) !== rewrites) {
          // A new stream (first connect, or the core started a new log): load everything.
          // A log that went backwards under the same name is another event folder: load everything too.
          // So is a core that started again: two setup events share one stream name.
          // So is one that saved an event late or gave stops a new number while this page was away: its last sequence says nothing of it.
          stream = msg.stream;
          startedAt = msg.startedAt ?? null;
          rewrites = msg.rewrites ?? 0;
          lastSeq = 0;
          log += 1;
          loadedSeq = -1;
          ahead = [];
          unsettled = [];
          movedOnSeq = 0;
          reloadState();
          ws.send(JSON.stringify({ t: 'resume', stream, afterSeq: msg.lastSeq }));
        } else {
          // The last load never landed, or the core moved on: some changes (setup) are never replayed.
          if (owed || msg.lastSeq > loadedSeq) reloadState();
          ws.send(JSON.stringify({ t: 'resume', stream, afterSeq: lastSeq }));
        }
        if (told) ws.send(told);
        // An old picture is not called live: a match on it may have been stopped since.
        if (drawn && owed) behind = asked;
        else options.onStatus?.('live');
      } else if (msg.t === 'events') {
        for (const ev of msg.events) handle(ev);
        // The core says when more missed events follow.
        if (!msg.more) drawUrgent();
      } else if (msg.t === 'event') {
        handle(msg.event);
        drawUrgent();
      } else if (msg.t === 'reload') {
        reloadState();
      } else if (msg.t === 'beat' && Number.isFinite(msg.now)) {
        // Before the clock follows it, so a message that came late is seen as old.
        options.onBeat?.(msg);
        options.onClock?.(msg.now - Date.now());
      }
    });
    ws.addEventListener('close', () => end());
  };

  /** @param {FeedEvent} ev */
  const handle = (ev) => {
    if (ev.stream !== stream || ev.seq <= lastSeq) return;
    lastSeq = ev.seq;
    if (URGENT.has(ev.type) || (options.followsMatch && URGENT_THERE.has(ev.type))) unsettled.push(ev);
    if (PAST_STOP.has(ev.type)) {
      /** @param {FeedEvent} e */
      const past = (e) => e.type === 'match.aborted' && e.data.matchKey === ev.data.matchKey;
      if (ahead.some(past)) movedOnSeq = ev.seq;
      ahead = ahead.filter((e) => !past(e));
      unsettled = unsettled.filter((e) => !past(e));
    }
    options.onEvent?.(ev);
    // A live score changes no state: screens take it from the event, so it never refetches.
    if (ev.type !== 'score.realtime') reloadState();
  };

  open();
  reading = setTimeout(readAlone, FIRST_READ_MS);
  return {
    reload: reloadState,
    tell: (msg) => {
      told = JSON.stringify(msg);
      try {
        socket?.send(told);
      } catch {
        // The next hello says it again.
      }
    },
  };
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

/** Says that a made-up event of the simulator is not real, over any page (simulation.css). The core says it is one, whatever the event's name. @param {any} state @param {boolean} [venue] A screen for the crowd, not a tablet. */
export function markSimulation(state, venue = false) {
  const on = state.simulation === true;
  document.documentElement.classList.toggle('simulation', on);
  const mark = document.getElementById('sim-mark');
  if (on && !mark) {
    const el = document.createElement('div');
    el.id = 'sim-mark';
    el.className = venue ? 'sim-mark venue' : 'sim-mark';
    el.textContent = 'SIMULATION';
    document.body.append(el);
  } else if (!on) mark?.remove();
}

/**
 * Shows or hides the latched emergency plate: who raised it, the kind word,
 * and the message. It covers the whole screen and never flashes. A shelter
 * plate with a place sends people there instead of telling them to stay.
 * @param {HTMLElement} el
 * @param {{ kind: string, message: string, place?: string } | null} emergency
 */
export function showEmergency(el, emergency) {
  if (!emergency) {
    el.classList.add('fs-hidden');
    el.replaceChildren();
    delete el.dataset.key;
    return;
  }
  const key = `${emergency.kind}|${emergency.place ?? ''}|${emergency.message}`;
  el.classList.remove('fs-hidden');
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  const kind = document.createElement('p');
  kind.className = 'fs-emergency-kind';
  const word = emergency.kind === 'custom' ? undefined : EMERGENCY_LABELS[emergency.kind];
  const storm = emergency.kind === 'shelter' && Boolean(emergency.place);
  el.dataset.kind = storm ? 'storm' : word ? emergency.kind : 'custom';
  // Each line of the word is its own box, so its letters can be centered by eye (surface.css).
  const lines = storm ? ['Go to ', 'shelter'] : emergency.kind === 'shelter' && word ? ['Shelter ', 'in place'] : [word ?? emergency.message];
  kind.append(
    ...lines.map((text) => {
      const line = document.createElement('span');
      line.textContent = text;
      return line;
    }),
  );
  const message = document.createElement('p');
  message.className = 'fs-emergency-message';
  message.textContent = word ? emergency.message : '';
  // Events from an older version can hold up to 200 letters. They stay whole, in the smaller size.
  if (emergency.message.length > 100) message.classList.add('long');
  el.replaceChildren(kind, message);
}

/** Says that a script this page asked for did not arrive, or failed while it was first read, so the page is loaded again (load-again.js). @param {unknown} why */
const scriptLost = (why) => void window.dispatchEvent(new CustomEvent('openarena:lost', { detail: why }));

/** Opens a page whose script is asked for now: load-again.js loads the page again when it fails, or when no answer comes. @param {Promise<unknown>} script */
export function opens(script) {
  window.dispatchEvent(new Event('openarena:asks'));
  script.then(() => window.dispatchEvent(new Event('openarena:here')), scriptLost);
}

/** Waits before a crashed screen reloads: 3 s, then 10 s, 30 s, and 60 s for back-to-back crashes. */
export const RESTART_STEPS_MS = [3000, 10000, 30000, 60000];

/** A screen that has not crashed for this long starts again from the first wait. */
export const RESTART_QUIET_MS = 600000;

/**
 * The next restart: how many crashes in a row, and how long to wait.
 * @param {{ count: number, at: number } | null} last
 * @param {number} nowMs
 * @returns {{ count: number, delayMs: number }}
 */
export function nextRestart(last, nowMs) {
  const count = !last || !Number.isFinite(last.count) || !Number.isFinite(last.at) || nowMs - last.at > RESTART_QUIET_MS ? 0 : last.count + 1;
  return { count, delayMs: RESTART_STEPS_MS[Math.min(count, RESTART_STEPS_MS.length - 1)] ?? 60000 };
}

/** True while the emergency plate (or the tablet's emergency band) is showing. */
function emergencyShowing() {
  const em = document.getElementById('emergency');
  return Boolean(em && !em.classList.contains('fs-hidden'));
}

let restartInstalled = false;

/**
 * A surface that throws shows a sentence over the page and reloads itself.
 * The emergency plate stays in the page and stays on top: the overlay sits
 * below it, and the page never reloads while the plate shows, so the plate
 * never blanks. It always reloads in the end; back-to-back crashes wait
 * longer each time (3 s to 60 s).
 */
export function restartOnError() {
  if (restartInstalled) return;
  restartInstalled = true;
  const key = 'openarena.restart';
  let failing = false;
  const fail = () => {
    if (failing) return;
    failing = true;
    /** @type {{ count: number, at: number } | null} */
    let last = null;
    try {
      last = JSON.parse(sessionStorage.getItem(key) ?? 'null');
    } catch {
      last = null;
    }
    const next = nextRestart(last, Date.now());
    try {
      sessionStorage.setItem(key, JSON.stringify({ count: next.count, at: Date.now() }));
    } catch {
      // A screen with no storage still restarts.
    }
    const box = document.createElement('div');
    box.id = 'fs-crash';
    box.className = 'fs-standby fs-crash';
    box.setAttribute('role', 'status');
    document.body.append(box);
    let left = Math.ceil(next.delayMs / 1000);
    const step = () => {
      if (left <= 0 && emergencyShowing()) {
        showStandby(box, crashLine(null));
        setTimeout(step, 1000);
        return;
      }
      if (left <= 0) {
        location.reload();
        return;
      }
      showStandby(box, crashLine(left));
      left -= 1;
      setTimeout(step, 1000);
    };
    step();
  };
  window.addEventListener('error', fail);
  window.addEventListener('unhandledrejection', fail);
}
