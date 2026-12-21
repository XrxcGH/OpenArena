// @ts-check
/**
 * Scorer tablet. One station enters its own side's end-of-match breakdown.
 * Every change is saved on the tablet first, then sent in order with a
 * per-station sequence number, so a dropped connection loses nothing and a
 * resend is never counted twice.
 */
import { restartOnError } from '../shared/client.js';
import { get, h, post, signInForm } from '../shared/act.js';
import { setBar } from '../shared/tablet.js';
import { countBox, redraw, typedCount } from '../shared/count.js';
import { PRACTICE_LINE } from '../shared/says.js';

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

/** @type {string | null} A ?station= link wins when it names a station; refresh() checks it. */
let station = new URLSearchParams(location.search).get('station') ?? load('station', null);
/** @type {Array<{ matchKey: string, stationId: string, device: string, seq: number, values: Record<string, unknown>, enteredAt: string }>} */
let queue = load('queue', []);
/** @type {Record<string, Record<string, unknown>>} values by match key */
let drafts = load('drafts', {});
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
  queue.push({ matchKey, stationId: station, device, seq: nextSeq(), values: { ...(drafts[matchKey] ?? {}) }, enteredAt: new Date().toISOString() });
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
    station = null;
    save('station', null);
  }
  render();
}

/** @param {string} matchKey @param {string} path @param {unknown} value */
function setValue(matchKey, path, value) {
  drafts[matchKey] = { ...(drafts[matchKey] ?? {}), [path]: value };
  save('drafts', drafts);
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
    const b = h('button', { type: 'button', class: 'fs-toggle', 'aria-pressed': value === true ? 'true' : 'false' }, [value === true ? 'Yes' : 'No']);
    b.disabled = !open;
    b.addEventListener('click', () => setValue(matchKey, path, value !== true));
    return b;
  }
  if (info.kind === 'choice') {
    const s = h('select', {}, [h('option', { value: '' }, ['None']), ...(info.choices ?? []).map((c) => h('option', { value: c }, [c]))]);
    s.value = typeof value === 'string' ? value : '';
    s.disabled = !open;
    s.addEventListener('change', () => setValue(matchKey, path, s.value === '' ? null : s.value));
    return s;
  }
  const n = typeof value === 'number' ? value : 0;
  const minus = h('button', { type: 'button', 'aria-label': `One less: ${info.label}` }, ['-']);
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
  const shape = JSON.stringify([context, offline, queue.length, lastProblem, station, drafts]);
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
    save('station', station);
    void refresh();
  });
  bar.append(pick);
  app.append(bar);

  if (offline) app.append(h('p', { class: 'fs-line bad', role: 'alert' }, [OFFLINE, ' Keep scoring. Do not close this page.']));
  if (queue.length > 0) app.append(h('p', { class: 'fs-line' }, [`${queue.length} entry waiting to send.`]));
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
    const sideWords = m.sides.map((/** @type {any} */ s) => `${s.id} ${s.teams.join(' ')}`).join(', ');
    const practice = m.level === 'practice';
    app.append(h('h1', {}, [practice ? `Practice ${m.number}` : `Match ${m.matchKey}`]), h('p', { class: 'fs-muted' }, [sideWords]));
    if (practice) app.append(h('p', { class: 'fs-muted' }, [PRACTICE_LINE]));
    if (m.state === 'loaded') app.append(h('p', { class: 'fs-line' }, ['Waiting for the match to start.']));
    if (m.state === 'underReview') app.append(h('p', { class: 'fs-line' }, ['The head referee is reviewing this match. Entries are closed.']));
    // Start from what the desk already has, so a reloaded tablet shows its last entry.
    if (!drafts[m.matchKey] && m.myEntry?.flat) drafts[m.matchKey] = { ...m.myEntry.flat };
    const values = drafts[m.matchKey] ?? {};
    for (const [path, info] of Object.entries(/** @type {Record<string, any>} */ (m.paths))) {
      const row = h('div', { class: `fs-row fs-side-${info.side ?? 'field'}` }, [h('span', {}, [info.label]), control(m.matchKey, path, info, values[path], open)]);
      app.append(row);
    }
    const acked = m.myEntry ? `Desk has revision ${m.myEntry.rev}.` : 'Nothing sent yet.';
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
  save('drafts', drafts);
}
save('draftsAt', Date.now());

void refresh();
setInterval(() => void refresh(), 2000);
setInterval(() => void heartbeat(), 5000);
window.addEventListener('online', () => void flush());
