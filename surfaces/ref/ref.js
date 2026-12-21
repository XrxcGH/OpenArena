// @ts-check
/**
 * Head referee tablet shell. Shows the match on the field, its state in
 * words, the link state, and a line that says why review is not open.
 * `?preview=1` lays out the review page (each side's teams and entry state,
 * and the head referee's own fields) so the look can be checked on the
 * tablet; nothing entered there is saved or sent. Otherwise referee.js runs
 * review, adjust, send back, and commit in the same page, and this shell
 * keeps the bar and the emergency band.
 *
 * URL settings: `field=<id>`, `preview=1`.
 */

import { fetchSeason } from '../shared/client.js';
import { h } from '../shared/dom.js';
import { matchOnField, matchShort, matchStatusLine, matchTitle, plainSides, sideLabel } from '../shared/model.js';
import { LINKED_STANDBY, SAYS } from '../shared/says.js';
import { card, counter, emptyState, fieldRow, setBar, startTablet } from '../shared/tablet.js';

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
 * @param {any} state
 * @param {import('../shared/model.js').MatchRecord | null} record
 * @param {import('../shared/model.js').SideLabel[]} labels
 */
function renderPreview(state, record, labels) {
  const fields = /** @type {Array<{ id: string, label: string, scope: string, kind: string, min?: number, max?: number, entry: string }>} */ (/** @type {unknown} */ (season.pack?.scoringFields ?? [])).filter((f) => f.entry === 'headReferee' && f.kind === 'count');
  const sideIds = record ? record.match.sides.map((s) => s.id) : (season.profile?.sides ?? []).map((s) => s.id);
  const sides = record ? plainSides(state, record, labels) : sideIds.map((id) => ({ id, label: sideLabel(id, labels), teams: [], score: null, word: '' }));

  const review = h(
    'table',
    { class: 'table' },
    h('thead', {}, h('tr', {}, h('th', { scope: 'col' }, 'Side'), h('th', { scope: 'col' }, 'Teams'), h('th', { scope: 'col' }, 'Scorer entry'), h('th', { class: 'num', scope: 'col' }, 'Score'))),
    h(
      'tbody',
      {},
      ...sides.map((s) =>
        h('tr', {}, h('td', {}, h('span', { class: 'chip', 'data-side': s.id }, s.label)), h('td', { class: 'num' }, s.teams.map((t) => t.number).join('  ')), h('td', {}, h('span', { class: 'badge warn' }, '! Waiting')), h('td', { class: 'num' }, '0')),
      ),
    ),
  );
  const fouls = sideIds.flatMap((id) => fields.map((f) => fieldRow(f.label, counter({ min: f.min ?? 0, ...(f.max !== undefined ? { max: f.max } : {}) }), sideLabel(id, labels))));
  page.replaceChildren(
    h('p', { class: 'tb-note', role: 'note' }, `${SAYS.preview.what} ${SAYS.preview.todo}`),
    card(record ? `Review: ${matchTitle(record.match)}` : 'Review', review),
    ...(fouls.length ? [card('Head referee entries', ...fouls)] : []),
  );
  actions.classList.remove('fs-hidden');
  /** @type {HTMLElement} */ (document.getElementById('hint')).textContent = 'Preview: commit is off.';
}

/** @param {any} state */
function paint(state) {
  lastState = state;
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
    page.replaceChildren(emptyState(LINKED_STANDBY, '\u2298'));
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

startTablet({ onState: paint });
if (!preview) void import('./referee.js');

fetchSeason()
  .then((s) => {
    season = s;
    if (lastState) {
      shownKey = '';
      paint(lastState);
    }
  })
  .catch(() => {
    // Keep the shell; the preview waits for the season.
  });
