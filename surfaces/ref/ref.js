// @ts-check
/**
 * Head referee tablet shell. Shows the match on the field, its state in
 * words, the link state, and a line that says why review is not open.
 * `?preview=1` lays out the review page in its own look (the score tiles,
 * the fouls grid, and the stations table) so it can be checked on the
 * tablet; nothing entered there is saved or sent. Otherwise referee.js runs
 * review, adjust, send back, and commit in the same page, and this shell
 * keeps the bar and the emergency band.
 *
 * URL settings: `field=<id>`, `preview=1`.
 */

import { followSeason, scriptLost } from '../shared/client.js';
import { h } from '../shared/dom.js';
import { icon } from '../shared/icons.js';
import { matchOnField, matchShort, matchStatusLine, sideLabel, stationLabel } from '../shared/model.js';
import { LINKED_STANDBY, SAYS } from '../shared/says.js';
import { emptyState, setBar, startTablet } from '../shared/tablet.js';
import { PREVIEW_WORDS, finalCount } from '../score/words.js';
import { leadWords, refCells, stationRow } from './review-words.js';

const params = new URLSearchParams(location.search);
const preview = params.get('preview') === '1';
const page = /** @type {HTMLElement} */ (document.getElementById('app'));
const actions = /** @type {HTMLElement} */ (document.getElementById('actions'));

/** @type {import('../shared/surface.js').Season} */
let season = { pack: null, profile: null };
let shownKey = '';
/** @type {any} */
let lastState = null;

/**
 * @typedef {{ id: string, label: string, scope: string, kind: string, min?: number, max?: number, choices?: string[], instances?: number, entry: string, points?: number, credit?: { to: string } }} PublicField
 */

/** A card with its head, and a sum at the head's right, as the review page draws it. @param {string} title @param {string | null} sum @param {...Node} body */
function card(title, sum, ...body) {
  return h('section', { class: 'card' }, h('div', { class: 'card-head' }, title, sum ? h('span', { class: 'sum' }, sum) : null), ...body);
}

/** Minus, count, plus; a tap changes only this page. @param {string} label @param {number} min @param {number | null} max */
function previewCount(label, min, max) {
  let n = min;
  const out = h('output', {}, String(n));
  const minus = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', 'aria-label': `One less: ${label}` }, '\u2212'));
  const plus = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', 'aria-label': `One more: ${label}` }, '+'));
  const set = (/** @type {number} */ v) => {
    n = Math.max(min, max === null ? v : Math.min(v, max));
    out.textContent = String(n);
    minus.disabled = n <= min;
    plus.disabled = max !== null && n >= max;
  };
  minus.addEventListener('click', () => set(n - 1));
  plus.addEventListener('click', () => set(n + 1));
  set(min);
  return h('span', { class: 'fs-count' }, minus, out, plus);
}

/**
 * The head referee's own paths, as the review view names them: one per side
 * for a side field, one per instance for a shared field.
 * @param {PublicField[]} fields
 * @param {string[]} sideIds
 */
function refPaths(fields, sideIds) {
  /** @type {Record<string, { label: string, kind: string, side: string | null, entry: string, min?: number | null, max?: number | null }>} */
  const out = {};
  for (const f of fields) {
    if (f.entry !== 'headReferee') continue;
    const info = (/** @type {string | null} */ side) => ({ label: f.label, kind: f.kind, side, entry: f.entry, min: f.min ?? 0, max: f.max ?? null });
    if (f.scope === 'side') for (const id of sideIds) out[`s.${id}.${f.id}`] = info(id);
    else if (f.scope === 'field') for (let i = 0; i < (f.instances ?? 1); i += 1) out[`f.${f.id}.${i}`] = info(null);
  }
  return out;
}

/**
 * The review page as the head referee sees it, from the season alone: the
 * score tiles with who leads (every side at 0), the fouls as a grid of
 * counters, and the stations table. Nothing here is sent; commit stays off.
 * @param {any} state
 * @param {import('../shared/model.js').MatchRecord | null} record
 * @param {import('../shared/model.js').SideLabel[]} labels
 */
function renderPreview(state, record, labels) {
  const fields = /** @type {PublicField[]} */ (/** @type {unknown} */ (season.pack?.scoringFields ?? []));
  const sides = record ? record.match.sides.map((s) => ({ id: s.id, teams: [...s.teams] })) : (season.profile?.sides ?? []).map((s) => ({ id: s.id, teams: /** @type {string[]} */ ([]) }));
  const sideIds = sides.map((s) => s.id);
  const word = (/** @type {string} */ id) => sideLabel(id, labels);

  const totals = Object.fromEntries(sideIds.map((id) => [id, 0]));
  const lead = leadWords(totals, word);
  const tiles = h('div', { class: 'totals' }, ...sides.map((s) => h('div', { class: 'tside', 'data-side': s.id }, h('span', { class: 'label' }, lead[s.id] ?? word(s.id)), h('span', { class: 'n' }, '0'), h('span', { class: 'tm' }, s.teams.join(' \u00b7 ')))));

  const cells = refCells(refPaths(fields, sideIds), /** @type {any} */ (fields), sideIds, labels);
  const grid = cells.map((c) => h('div', { class: 'frow', ...(c.side ? { 'data-side': c.side } : {}) }, h('span', { class: 'fl' }, c.label, c.hint ? h('small', {}, c.hint) : null), previewCount(c.label, c.min, c.max)));

  // The stations the desk sets up: one per side, and one for the shared field when the pack has one.
  const field = fields.some((f) => f.scope === 'field' && f.entry !== 'headReferee');
  const stations = [...sideIds.map((id) => ({ stationId: id, side: id })), ...(field ? [{ stationId: 'field', side: 'field' }] : [])];
  const rows = stations.map((s) => {
    const row = stationRow({ lastSeenMsAgo: null }, undefined, undefined, () => '');
    const tone = s.side === 'red' || s.side === 'blue' ? s.side : '';
    return h(
      'tr',
      {},
      h('td', {}, h('span', { class: `chip${tone ? ` ${tone}` : ''}`, ...(tone ? { 'data-side': tone } : {}) }, stationLabel(s.stationId, labels))),
      h('td', { class: row.tablet.ok ? 'st-ok' : 'st-warn' }, icon(row.tablet.ok ? 'check' : 'bang'), ' ', row.tablet.text),
      h('td', {}, row.entry),
      h('td', { class: 'r' }, h('span', { class: 'sent' }, row.sent)),
    );
  });
  const table = h(
    'table',
    { class: 'ttable tight' },
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, PREVIEW_WORDS.station), h('th', { scope: 'col' }, PREVIEW_WORDS.tablet), h('th', { scope: 'col' }, PREVIEW_WORDS.entry), h('th', { scope: 'col', class: 'r' }, PREVIEW_WORDS.sentFinal))),
    h('tbody', {}, ...rows),
  );

  page.replaceChildren(
    h('p', { class: 'tb-note', role: 'note' }, `${SAYS.preview.what} ${SAYS.preview.todo}`),
    tiles,
    ...(grid.length ? [card(PREVIEW_WORDS.fouls, null, h('div', { class: 'card-body fgrid' }, ...grid))] : []),
    card(PREVIEW_WORDS.stations, finalCount(0, stations.length), table),
  );
  actions.classList.remove('fs-hidden');
  /** @type {HTMLElement} */ (document.getElementById('hint')).textContent = PREVIEW_WORDS.commitOff;
}

/** @type {boolean | null} Whether the crew pages are open; null before the first state says so. */
let withCrew = null;
/** Opens the pages of this event: one for each referee and the head referee with a crew, else the one panel. @param {boolean} crew */
function openLive(crew) {
  // A crew set up while this page is open brings its own pages.
  if (withCrew !== null && withCrew !== crew && !withCrew) location.reload();
  if (withCrew !== null) return;
  withCrew = crew;
  (crew ? import('./crew.js') : import('./referee.js')).catch(scriptLost);
}

/** @param {any} state */
function paint(state) {
  lastState = state;
  // Yellow cards of the crew are in every public state of an event that has one.
  if (!preview) openLive(Boolean(state.cards));
  const labels = season.profile?.sides ?? [];
  const record = matchOnField(state, params.get('field'));
  // Live review belongs to referee.js, which draws the page and names the match in review in the bar itself.
  if (!preview) return;
  setBar({ match: record ? matchShort(record.match) : null, labels });
  const linked = state.mode.fieldMode === 'linked';
  const key = `${linked}|${preview}|${season.pack?.packId ?? ''}|${record?.match.matchKey ?? ''}|${record?.state ?? ''}`;
  if (key === shownKey) return;
  shownKey = key;
  if (linked) {
    actions.classList.add('fs-hidden');
    page.replaceChildren(emptyState(LINKED_STANDBY, 'x'));
    return;
  }
  if (preview) {
    renderPreview(state, record, labels);
    return;
  }
  actions.classList.add('fs-hidden');
  const line = record ? matchStatusLine(record) : SAYS.noMatch;
  page.replaceChildren(emptyState(line));
}

// Keep the shell without it; the preview waits for the season.
const takeSeason = followSeason((s) => {
  season = s;
  if (lastState) {
    shownKey = '';
    paint(lastState);
  }
});

startTablet({
  onState: (state) => {
    takeSeason(state);
    paint(state);
  },
});
if (!preview && location.hash?.startsWith('#join=')) openLive(true);
