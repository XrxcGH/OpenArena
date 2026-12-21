// @ts-check
/**
 * Scorer tablet. One station enters its own side's end-of-match breakdown.
 * Every change is saved on the tablet first, then sent in order with a
 * per-station sequence number, so a dropped connection loses nothing and a
 * resend is never counted twice.
 */
import { restartOnError } from '../shared/client.js';
import { get, h, post, signInForm } from '../shared/act.js';
import { onTabletState, setBar, setStripSide, tabletState, yesNoControl } from '../shared/tablet.js';
import { countBox, countHeld, typedCount } from '../shared/count.js';
import { PRACTICE_LINE } from '../shared/says.js';
import { wallClock } from '../shared/dom.js';
import { matchTitle, sideLabel } from '../shared/model.js';
import { DRAFTS_KEY, STATION_LOCKED, attemptOf, reconcileDrafts, sameAttempt, unknownStationLine, waitingLine } from './drafts.js';
import { DISCARD, DISCARD_CONFIRM, EARLIER_RUN_SAYS, HELD_HEAD, HELD_KEY, HELD_NOTE, OTHER_EVENT, SEND_AGAIN, afterSend, canRetry, discardHeld, entryStatus, heldKey, holdInto, makeHeld, retryHeld, valueLines } from './queue.js';

restartOnError();

const OFFLINE = 'This tablet is offline. Entries are kept here and sent when it reconnects.';
const app = /** @type {HTMLElement} */ (document.getElementById('app'));

/** @param {string} key @param {any} fallback */
function load(key, fallback) {
  try {
    const v = localStorage.getItem(`openarena.score.${key}`);
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}
/** @param {string} key @param {any} value */
function save(key, value) {
  localStorage.setItem(`openarena.score.${key}`, JSON.stringify(value));
}

/** A random id for this tablet, made once and kept. */
const device = load('device', null) ?? (() => {
  const id = Array.from(crypto.getRandomValues(new Uint8Array(8)), (b) => b.toString(16).padStart(2, '0')).join('');
  save('device', id);
  return id;
})();

const urlStation = new URLSearchParams(location.search).get('station');
/** @type {string | null} A ?station= link wins when it names a station; refresh() checks it. */
let station = urlStation ?? load('station', null);
/** @type {boolean} True while `station` came from the link and has not been checked yet. */
let stationFromUrl = urlStation !== null;
/** @type {string} Says why the link's station was not used. */
let stationProblem = '';
/** @type {Array<import('./drafts.js').Queued>} */
let queue = load('queue', []);
// Version 1 drafts carry no attempt, so they cannot be told from a replay's: the desk's own entry reseeds them.
try {
  localStorage.removeItem('openarena.score.drafts');
} catch {
  // Nothing to clear.
}
/** @type {Record<string, import('./drafts.js').Draft>} values by match key, each for one attempt */
let drafts = load(DRAFTS_KEY, {});
let offline = false;
/** @type {Array<import('./queue.js').Held>} Entries the desk refused, kept until sent again or discarded. */
let held = load(HELD_KEY, []);
/** @type {string} Why the queue is waiting (another tablet holds the station, signed out), or ''. */
let waitWhy = '';
/** @type {string} The desk's sentence when another tablet holds this station, or ''. */
let stationSays = '';
/** @type {string | null} The match whose tap is saved but not yet queued (the 800 ms wait). */
let pendingKey = null;
/** @type {string | null} The held entry whose Discard was tapped once. */
let confirmDiscard = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let confirmTimer = null;
/** @type {Record<string, string>} Path to label, from every match the desk has sent, for the held card. */
const labelCache = {};
let heartbeatSent = false;
/** @type {any} */
let context = null;
/** @type {ReturnType<typeof setTimeout> | null} */
let sendTimer = null;
let signingIn = false;

/** @param {string} stationId */
function nextSeq(stationId) {
  const key = `seq.${stationId}`;
  const n = Number(load(key, 0)) + 1;
  save(key, n);
  return n;
}

/** Queues the whole draft for a match; the newest entry wins at the desk. */
function queueEntry(/** @type {string} */ matchKey) {
  if (!station) return;
  queue = queue.filter((q) => q.matchKey !== matchKey || q.stationId !== station);
  const d = drafts[matchKey];
  // The run this entry belongs to: the core refuses it if the match was set for replay since.
  const bar = d ? d.attempt.indexOf('|') : -1;
  const startedAt = d && bar >= 0 ? d.attempt.slice(bar + 1) : '';
  queue.push({ matchKey, stationId: station, device, seq: nextSeq(station), values: { ...(d?.values ?? {}) }, enteredAt: new Date().toISOString(), ...(startedAt ? { startedAt } : {}) });
  // A new entry for this run replaces a refused one; an earlier run's card stays until the scorer reads it.
  const st = station;
  held = held.filter((x) => !(x.item.matchKey === matchKey && x.item.stationId === st && x.code !== 'earlierRun'));
  save(HELD_KEY, held);
  save('queue', queue);
  void flush();
}

/** @param {any} m an open match from the context */
function titleOf(m) {
  return matchTitle({ level: m.level, number: m.number, fieldId: m.fieldId ?? '', matchKey: m.matchKey, scheduledStart: '', sides: m.sides, ...(m.set !== undefined ? { set: m.set } : {}) });
}

/** What the held card shows for an entry: the event, when, the match name, and the values in words. @param {import('./drafts.js').Queued} item */
function metaFor(item) {
  const m = (context?.matches ?? []).find((/** @type {any} */ x) => x.matchKey === item.matchKey);
  return { eventKey: tabletState()?.meta?.eventKey ?? '', nowIso: new Date().toISOString(), title: m ? titleOf(m) : item.matchKey, lines: valueLines(item.values, labelCache) };
}

let flushing = false;
async function flush() {
  if (flushing) return;
  flushing = true;
  let sent = false;
  try {
    while (queue.length > 0) {
      const item = /** @type {typeof queue[number]} */ (queue[0]);
      const r = await post('/api/score/entry', item);
      // Only the desk taking it drops an entry; a refusal goes to the held list with its reason.
      const a = afterSend({ queue, held }, item, r, metaFor(item));
      queue = a.queue;
      held = a.held;
      offline = a.outcome === 'offline';
      waitWhy = a.stop ? a.why : '';
      if (r.code === 'stationTaken') stationSays = r.says ?? '';
      save('queue', queue);
      save(HELD_KEY, held);
      if (a.outcome === 'signIn') void refresh();
      if (a.outcome === 'sent') sent = true;
      if (a.stop) break;
    }
  } finally {
    flushing = false;
    // The desk's entry shows at once, not on the next poll.
    if (sent) void refresh();
    render();
  }
}

async function refresh() {
  if (signingIn) return;
  const r = await get(`/api/score/context?station=${encodeURIComponent(station ?? '')}`);
  if (r.status === 401 || r.status === 403) {
    context = null;
    signingIn = true;
    signInForm(app, [['scorer', 'Scorer']], () => {
      signingIn = false;
      void refresh();
    });
    return;
  }
  if (r.status === 0) {
    offline = true;
    render();
    return;
  }
  offline = false;
  context = r;
  for (const m of r.matches ?? []) for (const [path, info] of Object.entries(m.paths ?? {})) labelCache[path] = /** @type {any} */ (info).label ?? path;
  stationSays = r.stationClaim === 'other' ? (r.stationSays ?? '') : '';
  if (station && !(r.stations ?? []).some((/** @type {any} */ s) => s.stationId === station)) {
    // Say why, and never save the link's bad station over a good one saved on this tablet.
    if (stationFromUrl) stationProblem = unknownStationLine(station);
    else save('station', null);
    station = null;
  }
  stationFromUrl = false;
  // Claim the station at once, not after the first 5 s.
  if (station && !heartbeatSent) {
    heartbeatSent = true;
    void heartbeat();
  }
  reconcile();
  render();
}

/** Drops drafts from an earlier attempt and seeds from the desk's entry. Queued entries it takes out go to the held list, never away unseen. */
function reconcile() {
  if (!context) return;
  const rc = reconcileDrafts(drafts, queue, context.matches ?? [], tabletState());
  if (!rc.changed) return;
  drafts = rc.drafts;
  queue = rc.queue;
  for (const item of rc.dropped) held = holdInto(held, makeHeld(item, { status: 409, ok: false, says: EARLIER_RUN_SAYS, code: 'earlierRun' }, metaFor(item)));
  save(DRAFTS_KEY, drafts);
  save('queue', queue);
  if (rc.dropped.length > 0) save(HELD_KEY, held);
}

/** Sends a held entry again, as a new entry at the end of the queue. @param {string} key */
function retry(key) {
  const h = held.find((x) => heldKey(x) === key);
  if (!h) return;
  const s = retryHeld({ queue, held }, key, nextSeq(h.item.stationId));
  queue = s.queue;
  held = s.held;
  save('queue', queue);
  save(HELD_KEY, held);
  void flush();
}

/** The first tap asks; a second within 4 s discards. @param {string} key */
function discard(key) {
  if (confirmTimer) clearTimeout(confirmTimer);
  if (confirmDiscard === key) {
    confirmDiscard = null;
    held = discardHeld(held, key);
    save(HELD_KEY, held);
    render();
    return;
  }
  confirmDiscard = key;
  confirmTimer = setTimeout(() => {
    confirmDiscard = null;
    render();
  }, 4000);
  render();
}

/** The attempt a new value belongs to: the event and this run's start time, from the live feed. @param {string} matchKey */
function currentAttempt(matchKey) {
  const pub = tabletState();
  return pub ? attemptOf(pub.meta?.eventKey, pub.matches?.byKey?.[matchKey] ?? null) : '';
}

/** @param {string} matchKey @param {string} path @param {unknown} value */
function setValue(matchKey, path, value) {
  const attempt = currentAttempt(matchKey);
  const prev = drafts[matchKey];
  // Values from another attempt never ride along with a new tap.
  const kept = prev && sameAttempt(prev.attempt, attempt) ? prev.values : {};
  drafts[matchKey] = { attempt, values: { ...kept, [path]: value } };
  save(DRAFTS_KEY, drafts);
  pendingKey = matchKey;
  render();
  if (sendTimer) clearTimeout(sendTimer);
  sendTimer = setTimeout(() => {
    pendingKey = null;
    queueEntry(matchKey);
  }, 800);
}

/**
 * One field's control, built once; set() updates it in place on every draw, so
 * a tap on a kept button always lands and a focused box keeps its number.
 * @param {string} matchKey
 * @param {string} path
 * @param {{ label: string, kind: string, min: number | null, max: number | null, choices: string[] | null }} info
 * @returns {{ el: HTMLElement, set: (value: unknown, open: boolean) => void }}
 */
function control(matchKey, path, info) {
  if (info.kind === 'boolean') return yesNoControl((v) => setValue(matchKey, path, v), info.label);
  if (info.kind === 'choice') {
    const s = /** @type {HTMLSelectElement} */ (h('select', {}, [h('option', { value: '' }, ['None']), ...(info.choices ?? []).map((c) => h('option', { value: c }, [c]))]));
    s.addEventListener('change', () => setValue(matchKey, path, s.value === '' ? null : s.value));
    return {
      el: s,
      set(value, open) {
        if (document.activeElement !== s) s.value = typeof value === 'string' ? value : '';
        s.disabled = !open;
      },
    };
  }
  let cur = 0;
  const minus = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', 'aria-label': `One less: ${info.label}` }, ['\u2212']));
  const plus = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', 'aria-label': `One more: ${info.label}` }, ['+']));
  minus.addEventListener('click', () => setValue(matchKey, path, cur - 1));
  plus.addEventListener('click', () => setValue(matchKey, path, cur + 1));
  // A large count (FRC FUEL) also takes a typed number; it commits on change, Enter, or blur.
  const shown = typedCount(info) ? countBox({ label: info.label, path, value: 0, min: info.min, max: info.max, disabled: true, onCommit: (v) => setValue(matchKey, path, v) }) : h('output', {}, ['0']);
  const box = shown instanceof HTMLInputElement ? shown : null;
  return {
    el: h('span', { class: 'fs-count' }, [minus, shown, plus]),
    set(value, open) {
      cur = typeof value === 'number' ? value : 0;
      minus.disabled = !open || cur <= (info.min ?? 0);
      plus.disabled = !open || (info.max !== null && cur >= info.max);
      if (!box) {
        if (shown.textContent !== String(cur)) shown.textContent = String(cur);
        return;
      }
      box.disabled = !open;
      // A focused box, or one holding a number not yet committed, keeps what the scorer typed.
      if (document.activeElement === box || countHeld(box)) return;
      box.value = String(cur);
      box.dataset.committed = String(cur);
    },
  };
}

/**
 * @typedef {{ el: HTMLElement, struct: string, handles: Map<string, { set: (value: unknown, open: boolean) => void }>, title: HTMLElement, chips: HTMLElement, practice: HTMLElement, stateLine: HTMLElement, status: HTMLElement, glyph: HTMLElement, text: HTMLElement, send: HTMLButtonElement }} View
 * @typedef {{ bar: HTMLElement, pack: HTMLElement, pick: HTMLSelectElement, lock: HTMLElement, problem: HTMLElement, notices: HTMLElement, held: HTMLElement, list: HTMLElement, stationsKey: string }} Parts
 */

/** @type {Parts | null} The page's four sections, built once. */
let parts = null;
/** @type {Map<string, View>} One view per open match, kept across draws. */
const views = new Map();

/** Draws in place. Nothing a scorer is touching or typing in is rebuilt; it draws when the focus leaves. */
function render() {
  draw();
}

/** Builds the page's sections when they are missing (the first draw, or after the sign-in form replaced the page). */
function ensureParts() {
  if (parts?.bar.isConnected) return parts;
  app.replaceChildren();
  views.clear();
  const pack = h('span', { class: 'grow' }, []);
  const pick = /** @type {HTMLSelectElement} */ (h('select', { 'aria-label': 'Station' }, []));
  pick.addEventListener('change', () => {
    station = pick.value || null;
    stationProblem = '';
    save('station', station);
    void refresh();
    void heartbeat();
  });
  const lock = h('p', { class: 'fs-muted fs-hidden' }, [STATION_LOCKED]);
  const problem = h('p', { class: 'fs-line bad fs-hidden', role: 'alert' }, []);
  const bar = h('div', {}, [h('div', { class: 'fs-bar' }, [h('strong', {}, ['Scoring']), pack, pick]), lock, problem]);
  const notices = h('div', { class: 'fs-notices' }, []);
  const held = h('section', { class: 'fs-held-list fs-hidden' }, []);
  const list = h('div', {}, []);
  app.append(bar, notices, held, list);
  parts = { bar, pack, pick, lock, problem, notices, held, list, stationsKey: '' };
  return parts;
}

/**
 * True while a box or menu inside `el` has focus. A focused button does not
 * count, so Send again and Discard still change the card they are on.
 * @param {HTMLElement} el
 */
function focusIn(el) {
  const a = document.activeElement;
  return Boolean(a && el.contains(a) && /^(INPUT|SELECT|TEXTAREA)$/.test(a.tagName));
}

/**
 * Rebuilds an element's contents only when its key changed and nothing in it is being typed in.
 * @param {HTMLElement} el
 * @param {string} key
 * @param {() => Node[]} build
 */
function patch(el, key, build) {
  if (el.dataset.key === key) return;
  if (focusIn(el)) return;
  el.replaceChildren(...build());
  el.dataset.key = key;
}

/** @param {HTMLElement} el @param {string} text */
function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

function draw() {
  if (!context) return;
  const p = ensureParts();
  setBar({ station });
  setStripSide((context.stations ?? []).find((/** @type {any} */ s) => s.stationId === station)?.side ?? null);

  setText(p.pack, context.packName ?? '');
  const stations = /** @type {any[]} */ (context.stations ?? []);
  const stationsKey = JSON.stringify(stations.map((s) => [s.stationId, s.label]));
  if (stationsKey !== p.stationsKey && document.activeElement !== p.pick) {
    p.pick.replaceChildren(h('option', { value: '' }, ['Choose this tablet\'s station']), ...stations.map((s) => h('option', { value: s.stationId }, [s.label ?? s.stationId])));
    p.stationsKey = stationsKey;
  }
  if (document.activeElement !== p.pick) p.pick.value = station ?? '';
  // A station never changes under an open match: entries would go to the wrong side.
  const locked = Boolean(station) && (context.matches ?? []).some((/** @type {any} */ m) => m.state === 'running' || m.state === 'scoring');
  p.pick.disabled = locked;
  p.lock.classList.toggle('fs-hidden', !locked);
  setText(p.problem, stationProblem);
  p.problem.classList.toggle('fs-hidden', !stationProblem);

  const matches = /** @type {any[]} */ (context.matches ?? []);
  const showMatches = !context.says && Boolean(station) && matches.length > 0;
  /** @type {Array<[string, boolean]>} sentence, and whether it is an alert */
  const lines = [];
  if (offline) lines.push([`${OFFLINE} Keep scoring. Do not close this page.`, true]);
  if (stationSays) lines.push([stationSays, true]);
  if (queue.length > 0) lines.push([waitingLine(queue.length), false]);
  if (context.says) lines.push([context.says, false]);
  else if (!station) lines.push(['Choose the station this tablet scores.', false]);
  else if (matches.length === 0) lines.push(['No match is loaded yet. The desk loads the next match from the console.', false]);
  patch(p.notices, JSON.stringify(lines), () => lines.map(([text, bad]) => h('p', bad ? { class: 'fs-line bad', role: 'alert' } : { class: 'fs-line' }, [text])));

  const eventKey = tabletState()?.meta?.eventKey ?? '';
  p.held.classList.toggle('fs-hidden', held.length === 0);
  patch(p.held, JSON.stringify([held.map(heldKey), held.map((x) => x.says), confirmDiscard, eventKey]), () => heldParts(eventKey));

  const shown = showMatches ? matches : [];
  for (const [key, v] of views) {
    if (shown.some((m) => m.matchKey === key)) continue;
    v.el.remove();
    views.delete(key);
  }
  for (const m of shown) {
    const struct = JSON.stringify([m.matchKey, station, Object.entries(/** @type {Record<string, any>} */ (m.paths)).map(([path, i]) => [path, i.kind, i.label, i.min, i.max, i.choices, i.side])]);
    let v = views.get(m.matchKey);
    if (v && v.struct !== struct && !focusIn(v.el)) {
      v.el.remove();
      v = undefined;
    }
    if (!v) {
      v = buildView(m, struct);
      views.set(m.matchKey, v);
    }
    updateView(v, m);
  }
  // Re-append only when the order on the page differs from the desk's.
  const order = shown.map((m) => /** @type {View} */ (views.get(m.matchKey)).el);
  if (order.some((el, i) => p.list.children[i] !== el) || p.list.children.length !== order.length) p.list.replaceChildren(...order);
}

/** @param {any} m @param {string} struct @returns {View} */
function buildView(m, struct) {
  const title = h('h1', {}, []);
  const chips = h('div', { class: 'fs-sides' }, []);
  const practice = h('p', { class: 'fs-muted fs-hidden' }, [PRACTICE_LINE]);
  const stateLine = h('p', { class: 'fs-line fs-hidden' }, []);
  /** @type {View['handles']} */
  const handles = new Map();
  const rows = Object.entries(/** @type {Record<string, any>} */ (m.paths)).map(([path, info]) => {
    const c = control(m.matchKey, path, info);
    handles.set(path, c);
    return h('div', { class: `fs-row fs-side-${info.side ?? 'field'}` }, [h('span', {}, [info.label]), c.el]);
  });
  const glyph = h('span', { class: 'fs-glyph', 'aria-hidden': 'true' }, []);
  const text = h('span', {}, []);
  const status = h('p', { class: 'fs-status', role: 'status', 'aria-live': 'polite' }, [glyph, text]);
  const send = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', class: 'primary' }, ['Send now']));
  send.addEventListener('click', () => queueEntry(m.matchKey));
  const el = h('section', { class: 'fs-match' }, [title, chips, practice, stateLine, ...rows, status, h('div', { class: 'fs-bar' }, [h('span', { class: 'grow' }, []), send])]);
  return { el, struct, handles, title, chips, practice, stateLine, status, glyph, text, send };
}

/** @param {View} v @param {any} m */
function updateView(v, m) {
  const open = m.state === 'running' || m.state === 'scoring';
  setText(v.title, titleOf(m));
  // One chip per side, every team in it, so three-team alliances read as plainly as two.
  patch(v.chips, JSON.stringify(m.sides), () => m.sides.map((/** @type {any} */ s) => h('span', { class: 'chip', 'data-side': s.id }, [`${sideLabel(s.id)} ${s.teams.join(' \u00b7 ')}`])));
  v.practice.classList.toggle('fs-hidden', m.level !== 'practice');
  const stateText = m.state === 'loaded' ? 'Entry opens when the match starts.' : m.state === 'underReview' ? 'The head referee is reviewing this match. Entries are closed.' : '';
  setText(v.stateLine, stateText);
  v.stateLine.classList.toggle('fs-hidden', stateText === '');
  // reconcile() seeds from what the desk already has, so a reloaded tablet shows its last entry.
  const values = drafts[m.matchKey]?.values ?? {};
  for (const [path, c] of v.handles) c.set(values[path], open);
  const st = entryStatus({ matchKey: m.matchKey, stationId: station ?? '', open, queue, held, pending: pendingKey === m.matchKey, offline, why: waitWhy, myEntry: m.myEntry ?? null, values, clockText: wallClock });
  if (v.status.dataset.tone !== st.tone) v.status.dataset.tone = st.tone;
  setText(v.glyph, st.glyph);
  setText(v.text, st.text);
  v.send.disabled = !open;
}

/** The entries the desk refused, each with its reason, its values in words, Send again, and Discard. @param {string} eventKey */
function heldParts(eventKey) {
  /** @type {Node[]} */
  const out = [h('h2', {}, [HELD_HEAD]), h('p', { class: 'fs-muted' }, [HELD_NOTE])];
  for (const x of held) {
    const key = heldKey(x);
    const actions = h('div', { class: 'fs-held-actions' }, []);
    if (canRetry(x, eventKey)) {
      const again = h('button', { type: 'button', class: 'primary' }, [SEND_AGAIN]);
      again.addEventListener('click', () => retry(key));
      actions.append(again);
    } else if (x.code !== 'earlierRun') actions.append(h('p', { class: 'fs-muted' }, [OTHER_EVENT]));
    const drop = h('button', { type: 'button' }, [confirmDiscard === key ? DISCARD_CONFIRM : DISCARD]);
    drop.addEventListener('click', () => discard(key));
    actions.append(drop);
    out.push(
      h('div', { class: 'fs-held' }, [
        h('strong', {}, [x.title]),
        h('p', {}, [x.says]),
        ...(x.problems.length > 0 ? [h('ul', {}, x.problems.map((p) => h('li', {}, [p])))] : []),
        h('ul', { class: 'fs-held-values' }, x.lines.map(([label, text]) => h('li', {}, [`${label}: ${text}`]))),
        actions,
      ]),
    );
  }
  return out;
}

async function heartbeat() {
  if (station) {
    const r = await post('/api/score/presence', { stationId: station, queued: queue.length, held: held.length });
    offline = r.status === 0;
    if (r.code === 'stationTaken') stationSays = r.says ?? '';
    else if (r.ok) stationSays = '';
  }
  if (queue.length > 0) void flush();
  render();
}

// Drafts for matches that are no longer open are dropped after a day.
const DAY = 86_400_000;
const keep = load('draftsAt', Date.now());
if (Date.now() - keep > DAY) {
  drafts = {};
  save(DRAFTS_KEY, drafts);
}
save('draftsAt', Date.now());

// The live feed sees a load or a new start before the 2 s poll does.
onTabletState(() => {
  reconcile();
  render();
});

void refresh();
setInterval(() => void refresh(), 2000);
setInterval(() => void heartbeat(), 5000);
window.addEventListener('online', () => void flush());
// Anything skipped while a control had focus draws when the focus leaves.
app.addEventListener('focusout', () => setTimeout(render, 0));
