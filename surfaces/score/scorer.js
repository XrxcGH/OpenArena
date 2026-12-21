// @ts-check
/**
 * Scorer tablet. One station enters its own side's end-of-match breakdown.
 * Every change is saved on the tablet first, then sent in order with a
 * per-station sequence number, so a dropped connection loses nothing and a
 * resend is never counted twice.
 */
import { restartOnError } from '../shared/client.js';
import { get, h, post, signInForm } from '../shared/act.js';
import { onTabletState, setBar, tabletState, yesNoControl } from '../shared/tablet.js';
import { countBox, redraw, typedCount } from '../shared/count.js';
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
/** What was last drawn; the page redraws only when it changes, so a menu stays open. */
let drawn = '';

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
 * @param {string} matchKey
 * @param {string} path
 * @param {{ label: string, kind: string, min: number | null, max: number | null, choices: string[] | null }} info
 * @param {unknown} value
 * @param {boolean} open
 */
function control(matchKey, path, info, value, open) {
  if (info.kind === 'boolean') {
    const yn = yesNoControl((v) => setValue(matchKey, path, v), info.label);
    yn.set(value, open);
    return yn.el;
  }
  if (info.kind === 'choice') {
    const s = h('select', {}, [h('option', { value: '' }, ['None']), ...(info.choices ?? []).map((c) => h('option', { value: c }, [c]))]);
    s.value = typeof value === 'string' ? value : '';
    s.disabled = !open;
    s.addEventListener('change', () => setValue(matchKey, path, s.value === '' ? null : s.value));
    return s;
  }
  const n = typeof value === 'number' ? value : 0;
  const minus = h('button', { type: 'button', 'aria-label': `One less: ${info.label}` }, ['\u2212']);
  const plus = h('button', { type: 'button', 'aria-label': `One more: ${info.label}` }, ['+']);
  minus.disabled = !open || n <= (info.min ?? 0);
  plus.disabled = !open || (info.max !== null && n >= info.max);
  minus.addEventListener('click', () => setValue(matchKey, path, n - 1));
  plus.addEventListener('click', () => setValue(matchKey, path, n + 1));
  // A large count (FRC FUEL) also takes a typed number; it commits on change, Enter, or blur.
  const shown = typedCount(info) ? countBox({ label: info.label, path, value: n, min: info.min, max: info.max, disabled: !open, onCommit: (v) => setValue(matchKey, path, v) }) : h('output', {}, [String(n)]);
  return h('span', { class: 'fs-count' }, [minus, shown, plus]);
}

/** Redraws, but never while a count box holds a half-typed number; the focus stays in the box. */
function render() {
  redraw(document, app, draw);
}

function draw() {
  if (!context) return;
  const shape = JSON.stringify([context, offline, queue, held, waitWhy, stationSays, pendingKey, confirmDiscard, station, stationProblem, drafts]);
  if (shape === drawn) return;
  drawn = shape;
  setBar({ station });
  app.replaceChildren();
  const bar = h('div', { class: 'fs-bar' }, [h('strong', {}, ['Scoring']), h('span', { class: 'grow' }, [context.packName ?? ''])]);
  const pick = h('select', { 'aria-label': 'Station' }, [h('option', { value: '' }, ['Choose this tablet\'s station'])]);
  for (const s of context.stations ?? []) pick.append(h('option', { value: s.stationId }, [s.label ?? s.stationId]));
  pick.value = station ?? '';
  pick.addEventListener('change', () => {
    station = pick.value || null;
    stationProblem = '';
    save('station', station);
    void refresh();
    void heartbeat();
  });
  // A station never changes under an open match: entries would go to the wrong side.
  const locked = Boolean(station) && (context.matches ?? []).some((/** @type {any} */ m) => m.state === 'running' || m.state === 'scoring');
  pick.disabled = locked;
  bar.append(pick);
  app.append(bar);
  if (locked) app.append(h('p', { class: 'fs-muted' }, [STATION_LOCKED]));
  if (stationProblem) app.append(h('p', { class: 'fs-line bad', role: 'alert' }, [stationProblem]));

  if (offline) app.append(h('p', { class: 'fs-line bad', role: 'alert' }, [OFFLINE, ' Keep scoring. Do not close this page.']));
  if (stationSays) app.append(h('p', { class: 'fs-line bad', role: 'alert' }, [stationSays]));
  if (queue.length > 0) app.append(h('p', { class: 'fs-line' }, [waitingLine(queue.length)]));
  if (held.length > 0) app.append(heldList());
  if (context.says) {
    app.append(h('p', { class: 'fs-line' }, [context.says]));
    return;
  }
  if (!station) {
    app.append(h('p', { class: 'fs-line' }, ['Choose the station this tablet scores.']));
    return;
  }
  const matches = /** @type {any[]} */ (context.matches ?? []);
  if (matches.length === 0) {
    app.append(h('p', { class: 'fs-line' }, ['No match is loaded yet. The desk loads the next match from the console.']));
    return;
  }
  for (const m of matches) {
    const open = m.state === 'running' || m.state === 'scoring';
    const practice = m.level === 'practice';
    // One chip per side, every team in it, so three-team alliances read as plainly as two.
    const chips = m.sides.map((/** @type {any} */ s) => h('span', { class: 'chip', 'data-side': s.id }, [`${sideLabel(s.id)} ${s.teams.join(' \u00b7 ')}`]));
    app.append(
      h('h1', {}, [titleOf(m)]),
      h('div', { class: 'fs-sides' }, chips),
    );
    if (practice) app.append(h('p', { class: 'fs-muted' }, [PRACTICE_LINE]));
    if (m.state === 'loaded') app.append(h('p', { class: 'fs-line' }, ['Entry opens when the match starts.']));
    if (m.state === 'underReview') app.append(h('p', { class: 'fs-line' }, ['The head referee is reviewing this match. Entries are closed.']));
    // reconcile() seeds from what the desk already has, so a reloaded tablet shows its last entry.
    const values = drafts[m.matchKey]?.values ?? {};
    for (const [path, info] of Object.entries(/** @type {Record<string, any>} */ (m.paths))) {
      const row = h('div', { class: `fs-row fs-side-${info.side ?? 'field'}` }, [h('span', {}, [info.label]), control(m.matchKey, path, info, values[path], open)]);
      app.append(row);
    }
    const st = entryStatus({ matchKey: m.matchKey, stationId: station, open, queue, held, pending: pendingKey === m.matchKey, offline, why: waitWhy, myEntry: m.myEntry ?? null, values, clockText: wallClock });
    const send = h('button', { type: 'button', class: 'primary' }, ['Send now']);
    send.disabled = !open;
    send.addEventListener('click', () => queueEntry(m.matchKey));
    app.append(statusLine(st), h('div', { class: 'fs-bar' }, [h('span', { class: 'grow' }), send]));
  }
}

/** One match's status: a glyph and a sentence, read out when it changes. @param {{ tone: string, glyph: string, text: string }} st */
function statusLine(st) {
  const p = h('p', { class: 'fs-status', role: 'status', 'aria-live': 'polite' }, [h('span', { class: 'fs-glyph', 'aria-hidden': 'true' }, [st.glyph]), h('span', {}, [st.text])]);
  p.dataset.tone = st.tone;
  return p;
}

/** The entries the desk refused, each with its reason, its values in words, Send again, and Discard. */
function heldList() {
  const eventKey = tabletState()?.meta?.eventKey ?? '';
  const list = h('section', { class: 'fs-held-list' }, [h('h2', {}, [HELD_HEAD]), h('p', { class: 'fs-muted' }, [HELD_NOTE])]);
  for (const x of held) {
    const key = heldKey(x);
    const actions = h('div', { class: 'fs-held-actions' }, []);
    if (canRetry(x, eventKey)) {
      const again = h('button', { type: 'button', class: 'primary' }, [SEND_AGAIN]);
      again.addEventListener('click', () => retry(key));
      actions.append(again);
    } else actions.append(h('p', { class: 'fs-muted' }, [OTHER_EVENT]));
    const drop = h('button', { type: 'button' }, [confirmDiscard === key ? DISCARD_CONFIRM : DISCARD]);
    drop.addEventListener('click', () => discard(key));
    actions.append(drop);
    list.append(
      h('div', { class: 'fs-held' }, [
        h('strong', {}, [x.title]),
        h('p', {}, [x.says]),
        ...(x.problems.length > 0 ? [h('ul', {}, x.problems.map((p) => h('li', {}, [p])))] : []),
        h('ul', { class: 'fs-held-values' }, x.lines.map(([label, text]) => h('li', {}, [`${label}: ${text}`]))),
        actions,
      ]),
    );
  }
  return list;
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
