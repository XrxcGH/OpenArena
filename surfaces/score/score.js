// @ts-check
/**
 * Scorer tablet shell. Shows the station, the match on the field, the link
 * state, and a line that says why entry is not open. `?preview=1` lays out
 * this station's end-of-match entry from the season's scoring fields so the
 * look can be checked on the tablet itself; nothing entered there is saved
 * or sent. Otherwise scorer.js runs entry, sending, and acknowledgment in
 * the same page, and this shell keeps the bar and the emergency band.
 *
 * URL settings: `station=<id>` (such as red1), `field=<id>`, `preview=1`.
 */

import { fetchSeason } from '../shared/client.js';
import { h } from '../shared/dom.js';
import { matchOnField, matchShort, sideLabel, stationLabel } from '../shared/model.js';
import { LINKED_STANDBY, SAYS } from '../shared/says.js';
import { card, counter, emptyState, fieldRow, segmented, setBar, startTablet, yesNo } from '../shared/tablet.js';

const params = new URLSearchParams(location.search);
const station = params.get('station');
const preview = params.get('preview') === '1';
const page = /** @type {HTMLElement} */ (document.getElementById('app'));
const actions = /** @type {HTMLElement} */ (document.getElementById('actions'));

/** @type {import('../shared/surface.js').Season} */
let season = { pack: null, profile: null };
let shownKey = '';

/** Which part of the match a field is entered for, in words. */
const ENTRY_WORDS = /** @type {Record<string, string>} */ ({ endOfAuto: 'End of AUTO', endOfMatch: 'End of match', live: 'During the match' });

/**
 * @typedef {{ id: string, label: string, scope: 'robot' | 'side' | 'field', kind: 'boolean' | 'count' | 'choice', min?: number, max?: number, choices?: string[], instances?: number, entry: string }} PublicField
 */

/**
 * One control for a field.
 * @param {PublicField} f
 * @param {import('../shared/model.js').SideLabel[]} labels
 */
function control(f, labels) {
  if (f.kind === 'boolean') return yesNo();
  if (f.kind === 'choice') return segmented((f.choices ?? []).map((c) => ({ value: c, label: c === 'none' ? 'None' : sideLabel(c, labels) })), { value: 'none' });
  return counter({ min: f.min ?? 0, ...(f.max !== undefined ? { max: f.max } : {}) });
}

/** @param {import('../shared/model.js').SideLabel[]} labels */
function renderPreview(labels) {
  const fields = /** @type {PublicField[]} */ (/** @type {unknown} */ (season.pack?.scoringFields ?? []));
  const side = /^(.*?)\d*$/.exec(station ?? '')?.[1] ?? '';
  const stations = (season.pack?.stations ?? []).filter((s) => !side || s.startsWith(side));
  const sections = [];
  for (const entry of ['endOfAuto', 'endOfMatch', 'live']) {
    const rows = [];
    for (const f of fields.filter((x) => x.entry === entry)) {
      if (f.scope === 'robot') for (const s of stations) rows.push(fieldRow(f.label, control(f, labels), stationLabel(s, labels)));
      else if (f.scope === 'side') rows.push(fieldRow(f.label, control(f, labels), side ? sideLabel(side, labels) : undefined));
      else for (let i = 0; i < (f.instances ?? 1); i += 1) rows.push(fieldRow(f.label, control(f, labels), (f.instances ?? 1) > 1 ? `Number ${i + 1}` : undefined));
    }
    if (rows.length) sections.push(card(ENTRY_WORDS[entry] ?? entry, ...rows));
  }
  page.replaceChildren(h('p', { class: 'tb-note', role: 'note' }, `${SAYS.preview.what} ${SAYS.preview.todo}`), ...(sections.length ? sections : [emptyState({ what: 'This season has no scoring fields to enter.', todo: '' })]));
  actions.classList.remove('fs-hidden');
  /** @type {HTMLElement} */ (document.getElementById('hint')).textContent = 'Preview: sending is off.';
}

/** @type {any} */
let lastState = null;

/** @param {any} state */
function paint(state) {
  lastState = state;
  const labels = season.profile?.sides ?? [];
  const record = matchOnField(state, params.get('field'));
  setBar({ ...(preview ? { station } : {}), match: record ? matchShort(record.match) : null, labels });
  // Live entry belongs to scorer.js, which draws the page itself.
  if (!preview) return;
  const linked = state.mode.fieldMode === 'linked';
  const key = `${linked}|${preview}|${season.pack?.packId ?? ''}`;
  if (key === shownKey) return;
  shownKey = key;
  if (linked) {
    actions.classList.add('fs-hidden');
    page.replaceChildren(emptyState(LINKED_STANDBY, '\u2298'));
    return;
  }
  if (preview) {
    renderPreview(labels);
    return;
  }
  actions.classList.add('fs-hidden');
  page.replaceChildren(emptyState(SAYS.tabletClosed));
}

startTablet({ onState: paint });
if (!preview) void import('./scorer.js');

fetchSeason()
  .then((s) => {
    season = s;
    if (lastState) paint(lastState);
  })
  .catch(() => {
    // Keep the shell; the preview waits for the season.
  });
