// @ts-check
/**
 * Head referee panel. Shows every station's entry for the match in review,
 * where they differ, and what is missing. The head referee sets fouls and
 * settles differences with a reason, marks a station lost, sends the match
 * back, or commits it. Before commit, scores say Leading or Level.
 */
import { restartOnError } from '../shared/client.js';
import { get, h, post, signInForm } from '../shared/act.js';
import { countBox, redraw, typedCount } from '../shared/count.js';
import { tabletState, yesNoControl } from '../shared/tablet.js';
import { matchTitle } from '../shared/model.js';
import { SCORES_CHANGED, commitSummary, dqLabel, stateWord } from './review-words.js';
import { touchGuard } from '../shared/guard.js';

restartOnError();

const app = /** @type {HTMLElement} */ (document.getElementById('app'));
// No rebuild under a finger or a keyboard; the held one runs when the touch or the focus ends.
const guard = touchGuard(app, document, () => {
  lastShape = '';
  render();
});
/** @type {string | null} */
let chosen = null;
/** @type {Record<string, unknown>} */
let pending = {};
let reason = '';
/** @type {Set<string>} */
const dq = new Set();
let line = '';
let lineBad = false;
let signingIn = false;
/** @type {any} */
let last = null;
/** @type {string} */
let lastShape = '';
/** @type {{ matchKey: string, totals: string, dq: string[] } | null} The commit sheet, open after the first tap on Commit. */
let confirming = null;

/** @param {string} id */
const sideWord = (id) => id.charAt(0).toUpperCase() + id.slice(1);

async function refresh() {
  if (signingIn) return;
  const r = await get(`/api/review${chosen ? `?match=${encodeURIComponent(chosen)}` : ''}`);
  if (r.status === 401 || r.status === 403) {
    signingIn = true;
    signInForm(app, [['official', 'Official (head referee)'], ['desk', 'Desk']], () => {
      signingIn = false;
      void refresh();
    });
    return;
  }
  if (!r.ok) {
    app.replaceChildren(h('p', { class: 'fs-line bad' }, [r.says ?? 'OpenArena did not answer.']));
    return;
  }
  // Redraw only when something changed, so a half-typed reason is not lost.
  const shape = JSON.stringify([r.matchKey, r.view?.flat, r.view?.blockers, r.view?.entries, r.view?.lost, r.view?.record?.state, r.stations?.map((/** @type {any} */ s) => s.lastSeenMsAgo !== null && s.lastSeenMsAgo < 20000), r.candidates]);
  last = r;
  if (shape !== lastShape) {
    lastShape = shape;
    render();
  }
}

/** @param {string} path @param {unknown} value */
function stage(path, value) {
  pending = { ...pending, [path]: value };
  lastShape = '';
  render();
}

/** @param {string} what @param {Promise<import('../shared/act.js').Reply>} p */
async function act(what, p) {
  const r = await p;
  line = r.ok ? what : [r.says, ...(r.problems ?? [])].filter(Boolean).join(' ');
  lineBad = !r.ok;
  if (r.ok) pending = {};
  lastShape = '';
  await refresh();
  render();
}

/**
 * @param {string} path
 * @param {any} info
 * @param {unknown} value
 */
function control(path, info, value) {
  if (info.kind === 'boolean') {
    const yn = yesNoControl((v) => stage(path, v), info.label);
    yn.set(value, true);
    return yn.el;
  }
  if (info.kind === 'choice') {
    const s = h('select', {}, [h('option', { value: '' }, ['None']), ...(info.choices ?? []).map((/** @type {string} */ c) => h('option', { value: c }, [c]))]);
    s.value = typeof value === 'string' ? value : '';
    s.addEventListener('change', () => stage(path, s.value === '' ? null : s.value));
    return s;
  }
  const n = typeof value === 'number' ? value : 0;
  const minus = h('button', { type: 'button', 'aria-label': `One less: ${info.label}` }, ['\u2212']);
  const plus = h('button', { type: 'button', 'aria-label': `One more: ${info.label}` }, ['+']);
  minus.disabled = n <= (info.min ?? 0);
  plus.disabled = info.max !== null && n >= info.max;
  minus.addEventListener('click', () => stage(path, n - 1));
  plus.addEventListener('click', () => stage(path, n + 1));
  // A large count (FRC FUEL) also takes a typed number; it commits on change, Enter, or blur.
  const shown = typedCount(info) ? countBox({ label: info.label, path, value: n, min: info.min ?? null, max: info.max ?? null, disabled: false, onCommit: (v) => stage(path, v) }) : h('output', {}, [String(n)]);
  return h('span', { class: 'fs-count' }, [minus, shown, plus]);
}

/** Redraws, but never while a count box holds a half-typed number; a skipped poll draws on the next one. */
function render() {
  if (guard.busy()) {
    lastShape = '';
    return;
  }
  if (!redraw(document, app, draw)) lastShape = '';
}

function draw() {
  const r = last;
  if (!r) return;
  app.replaceChildren();
  const pick = h('select', { 'aria-label': 'Match' }, [h('option', { value: '' }, ['Match waiting for review'])]);
  for (const c of r.candidates ?? []) {
    const rec = tabletState()?.matches?.byKey?.[c.matchKey];
    pick.append(h('option', { value: c.matchKey }, [`${rec ? matchTitle(rec.match) : c.matchKey}, ${stateWord(c.state).toLowerCase()}`]));
  }
  pick.value = chosen ?? '';
  pick.addEventListener('change', () => {
    chosen = pick.value || null;
    pending = {};
    dq.clear();
    confirming = null;
    lastShape = '';
    void refresh();
  });
  app.append(h('div', { class: 'fs-bar' }, [h('strong', { class: 'grow' }, ['Head referee']), pick]));
  if (r.restoredAwaitingConfirm) {
    const b = h('button', { type: 'button', class: 'primary' }, [`Confirm the next match is ${r.nextUnplayed ?? 'the first unplayed match'}`]);
    b.addEventListener('click', () => void act('Next match confirmed.', post('/api/review/confirm-restore', { nextMatch: r.nextUnplayed })));
    app.append(h('p', { class: 'fs-line bad', role: 'alert' }, ['This event was rebuilt from a backup. Confirm the next match before anything starts. ', b]));
  }
  const v = r.view;
  // The commit sheet stands only for the scores and disqualifications it showed.
  if (confirming) {
    const open = v && (v.record.state === 'scoring' || v.record.state === 'underReview') && !v.result;
    if (!open || confirming.matchKey !== r.matchKey || Object.keys(pending).length > 0) confirming = null;
    else if (confirming.totals !== JSON.stringify(v.totals)) {
      confirming = null;
      line = SCORES_CHANGED;
      lineBad = true;
    }
  }
  if (line) app.append(h('p', { class: `fs-line ${lineBad ? 'bad' : 'ok'}`, role: lineBad ? 'alert' : 'status' }, [line]));
  if (!v) {
    app.append(h('p', { class: 'fs-line' }, ['No match is waiting for review.']));
    return;
  }
  const state = v.record.state;
  const committed = v.result;
  const open = state === 'scoring' || state === 'underReview';

  app.append(h('h1', {}, [`${matchTitle(v.record.match)} `, h('span', { class: 'chip' }, [stateWord(state)])]));
  const totals = committed ? Object.fromEntries(committed.sides.map((/** @type {any} */ s) => [s.id, s.score])) : v.totals;
  const scores = Object.values(totals).map(Number);
  const sorted = [...scores].sort((a, b) => b - a);
  const word = committed ? 'Committed' : sorted.length > 1 && sorted[0] === sorted[1] ? 'Level' : 'Leading';
  app.append(
    h('div', { class: 'fs-bar' }, [
      ...Object.entries(totals).map(([side, score]) => h('span', { class: `fs-big fs-side-${side}` }, [`${sideWord(side)} ${score}`])),
      h('span', { class: 'grow' }, [word]),
    ]),
  );

  app.append(h('h2', {}, ['Stations']));
  for (const s of r.stations) {
    const entry = v.entries[s.stationId];
    const lost = v.lost[s.stationId];
    const here = s.lastSeenMsAgo !== null && s.lastSeenMsAgo < 20000;
    const status = entry ? `entry received, revision ${entry.rev}` : lost ? `marked lost: ${lost}` : 'waiting';
    const row = h('div', { class: 'fs-row' }, [h('span', {}, [`${s.label ?? s.stationId}: ${status}${here ? '' : ', tablet not seen'}`])]);
    if (open && !entry && !lost) {
      const b = h('button', { type: 'button' }, ['Mark lost']);
      b.addEventListener('click', () => {
        const why = reason.trim();
        if (!why) {
          line = 'Type a reason below first, such as "Tablet battery died."';
          lineBad = true;
          render();
          return;
        }
        void act(`${s.stationId} marked lost.`, post('/api/review/lost', { matchKey: r.matchKey, stationId: s.stationId, reason: why }));
      });
      row.append(b);
    }
    app.append(row);
  }

  // A lost station's values are never committed as zero by default: set them, or score them as zero on purpose.
  for (const l of /** @type {Array<{ stationId: string, paths: string[], zeros: Record<string, unknown> }>} */ (v.lostUnset ?? [])) {
    const row = h('div', { class: 'fs-row' }, [h('span', {}, [`${l.stationId} was lost: ${l.paths.length} of its values are not set.`])]);
    if (open) {
      const b = h('button', { type: 'button' }, ['Score them as zero']);
      b.addEventListener('click', () => {
        const why = reason.trim();
        if (why.length < 3) {
          line = 'Type a reason below first, such as "Red tablet lost; head referee saw no scoring."';
          lineBad = true;
          render();
          return;
        }
        void act(`${l.stationId}'s values scored as zero.`, post('/api/review/adjust', { matchKey: r.matchKey, values: l.zeros, reason: why }));
      });
      row.append(b);
    }
    app.append(row);
  }

  if (v.differences.length > 0) {
    app.append(h('h2', {}, ['Differences']));
    for (const d of v.differences) {
      app.append(h('p', { class: `fs-line ${d.settled ? 'ok' : 'bad'}` }, [`${d.label}: ${d.values.map((/** @type {any} */ x) => `${x.stationId} says ${String(x.value)}`).join(', ')}${d.settled ? ' (settled by the head referee)' : ''}`]));
    }
  }

  app.append(h('h2', {}, [open ? 'Breakdown (set a value to override it, then save with a reason)' : 'Breakdown']));
  const diffPaths = new Set(v.differences.filter((/** @type {any} */ d) => !d.settled).map((/** @type {any} */ d) => d.path));
  for (const [path, info] of Object.entries(/** @type {Record<string, any>} */ (v.paths))) {
    const value = path in pending ? pending[path] : v.flat[path];
    const cells = [h('span', {}, [`${info.label}${v.adjusted.includes(path) ? ' (set by the head referee)' : ''}${path in pending ? ' (not saved)' : ''}`])];
    cells.push(open ? control(path, info, value) : h('span', {}, [String(value ?? '')]));
    app.append(h('div', { class: `fs-row fs-side-${info.side ?? 'field'}${diffPaths.has(path) ? ' diff' : ''}` }, cells));
  }

  if (!open) return;
  const reasonInput = h('input', { type: 'text', placeholder: 'Reason, kept in the log', size: '40' });
  reasonInput.value = reason;
  reasonInput.addEventListener('input', () => {
    reason = reasonInput.value;
  });
  const saveBtn = h('button', { type: 'button' }, ['Save changes']);
  saveBtn.disabled = Object.keys(pending).length === 0;
  saveBtn.addEventListener('click', () => void act('Changes saved.', post('/api/review/adjust', { matchKey: r.matchKey, values: pending, reason })));
  app.append(h('div', { class: 'fs-bar' }, [reasonInput, saveBtn]));

  // A disqualification takes effect only through the commit sheet, which lists it in the stop color.
  app.append(h('h2', {}, ['Disqualify a team']));
  for (const side of v.record.match.sides) {
    for (const t of side.teams) {
      const b = h('button', { type: 'button', class: 'fs-dq', 'aria-pressed': dq.has(t) ? 'true' : 'false' }, [dqLabel(t, dq.has(t))]);
      // The sheet lists the disqualifications it will commit; they hold still while it is open.
      b.disabled = confirming !== null;
      b.addEventListener('click', () => {
        if (dq.has(t)) dq.delete(t);
        else dq.add(t);
        render();
      });
      app.append(b, ' ');
    }
  }

  for (const b of v.blockers) app.append(h('p', { class: 'fs-line bad' }, [b]));
  const back = h('button', { type: 'button' }, ['Send back to scorers']);
  back.addEventListener('click', () => void act('Sent back to scorers.', post('/api/review/return', { matchKey: r.matchKey })));
  const commit = h('button', { type: 'button', class: 'primary' }, ['Commit result']);
  commit.disabled = v.blockers.length > 0 || Object.keys(pending).length > 0 || confirming !== null;
  // The first tap opens the sheet; only the sheet commits.
  commit.addEventListener('click', () => {
    confirming = { matchKey: r.matchKey, totals: JSON.stringify(v.totals), dq: [...dq] };
    line = '';
    render();
    // The tapped button is now disabled: focus moves to the sheet so its buttons are announced. Only on this first open.
    document.getElementById('commit-title')?.focus();
  });
  app.append(h('div', { class: 'fs-bar' }, [h('span', { class: 'grow' }, []), back, commit]));
  if (confirming) app.append(commitSheet(r.matchKey, v.totals, confirming.dq));
}

/**
 * The commit sheet: inline, never a full-screen modal, so the emergency band
 * above stays in view. It lists the final scores and any disqualified team.
 * @param {string} matchKey
 * @param {Record<string, number>} totals
 * @param {string[]} dqList
 */
function commitSheet(matchKey, totals, dqList) {
  const words = commitSummary(totals, sideWord, dqList);
  const title = h('h2', { id: 'commit-title', tabindex: '-1' }, [words.title]);
  const yes = h('button', { type: 'button', class: 'primary' }, ['Commit result']);
  yes.addEventListener('click', () => {
    const list = confirming?.dq ?? dqList;
    confirming = null;
    void act('Committed. This result is now the event record.', post('/api/review/commit', { matchKey, dq: list }));
  });
  const cancel = h('button', { type: 'button' }, ['Cancel']);
  cancel.addEventListener('click', () => {
    confirming = null;
    render();
  });
  // Inline and not modal, so a group, not a dialog.
  return h('div', { class: 'fs-confirm', role: 'group', 'aria-labelledby': 'commit-title' }, [
    title,
    h('p', {}, [words.scores]),
    h('p', { class: dqList.length ? 'fs-line bad' : 'fs-muted' }, [words.dq]),
    h('div', { class: 'fs-confirm-actions' }, [cancel, yes]),
  ]);
}

void refresh();
setInterval(() => void refresh(), 1000);
