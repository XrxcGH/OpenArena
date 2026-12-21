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
import { countBox, redraw, typedCount } from '../shared/count.js';
import { PRACTICE_LINE } from '../shared/says.js';
import { wallClock } from '../shared/dom.js';
import { matchTitle, sideLabel } from '../shared/model.js';
import { DRAFTS_KEY, STATION_LOCKED, attemptOf, reconcileDrafts, sameAttempt, sentLine, unknownStationLine, waitingLine } from './drafts.js';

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
/** @type {any} */
let context = null;
/** @type {string} */
let lastProblem = '';
/** @type {ReturnType<typeof setTimeout> | null} */
let sendTimer = null;
let signingIn = false;
/** What was last drawn; the page redraws only when it changes, so a menu stays open. */
let drawn = '';

function nextSeq() {
  const key = `seq.${station}`;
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
  queue.push({ matchKey, stationId: station, device, seq: nextSeq(), values: { ...(d?.values ?? {}) }, enteredAt: new Date().toISOString(), ...(startedAt ? { startedAt } : {}) });
  save('queue', queue);
  void flush();
}

let flushing = false;
async function flush() {
  if (flushing) return;
  flushing = true;
  try {
    while (queue.length > 0) {
      const item = /** @type {typeof queue[number]} */ (queue[0]);
      const r = await post('/api/score/entry', item);
      if (r.status === 0 || r.status >= 500) {
        offline = true;
        break;
      }
      offline = false;
      if (r.status === 401) {
        render();
        break;
      }
      // Accepted, a duplicate, or refused for good (the match was committed): either way it leaves the queue.
      lastProblem = r.ok ? '' : [r.says, ...(r.problems ?? [])].filter(Boolean).join(' ');
      queue.shift();
      save('queue', queue);
    }
  } finally {
    flushing = false;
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
  if (station && !(r.stations ?? []).some((/** @type {any} */ s) => s.stationId === station)) {
    // Say why, and never save the link's bad station over a good one saved on this tablet.
    if (stationFromUrl) stationProblem = unknownStationLine(station);
    else save('station', null);
    station = null;
  }
  stationFromUrl = false;
  reconcile();
  render();
}

/** Drops drafts and queued entries from an earlier attempt, and seeds from the desk's entry. */
function reconcile() {
  if (!context) return;
  const rc = reconcileDrafts(drafts, queue, context.matches ?? [], tabletState());
  if (!rc.changed) return;
  drafts = rc.drafts;
  queue = rc.queue;
  save(DRAFTS_KEY, drafts);
  save('queue', queue);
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
  render();
  if (sendTimer) clearTimeout(sendTimer);
  sendTimer = setTimeout(() => queueEntry(matchKey), 800);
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
  const shape = JSON.stringify([context, offline, queue.length, lastProblem, station, stationProblem, drafts]);
  if (shape === drawn) return;
  drawn = shape;
  setBar({ station });
  setStripSide((context.stations ?? []).find((/** @type {any} */ s) => s.stationId === station)?.side ?? null);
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
  });
  // A station never changes under an open match: entries would go to the wrong side.
  const locked = Boolean(station) && (context.matches ?? []).some((/** @type {any} */ m) => m.state === 'running' || m.state === 'scoring');
  pick.disabled = locked;
  bar.append(pick);
  app.append(bar);
  if (locked) app.append(h('p', { class: 'fs-muted' }, [STATION_LOCKED]));
  if (stationProblem) app.append(h('p', { class: 'fs-line bad', role: 'alert' }, [stationProblem]));

  if (offline) app.append(h('p', { class: 'fs-line bad', role: 'alert' }, [OFFLINE, ' Keep scoring. Do not close this page.']));
  if (queue.length > 0) app.append(h('p', { class: 'fs-line' }, [waitingLine(queue.length)]));
  if (lastProblem) app.append(h('p', { class: 'fs-line bad', role: 'alert' }, [lastProblem]));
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
      h('h1', {}, [matchTitle({ level: m.level, number: m.number, fieldId: m.fieldId ?? '', matchKey: m.matchKey, scheduledStart: '', sides: m.sides, ...(m.set !== undefined ? { set: m.set } : {}) })]),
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
    const acked = m.myEntry ? sentLine(m.myEntry.enteredAt ?? '', wallClock) : 'Nothing sent yet.';
    const send = h('button', { type: 'button', class: 'primary' }, ['Send now']);
    send.disabled = !open;
    send.addEventListener('click', () => queueEntry(m.matchKey));
    app.append(h('div', { class: 'fs-bar' }, [h('span', { class: 'grow fs-muted' }, [acked]), send]));
  }
}

async function heartbeat() {
  if (station) {
    const r = await post('/api/score/presence', { stationId: station });
    offline = r.status === 0;
  }
  if (queue.length > 0) void flush();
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
