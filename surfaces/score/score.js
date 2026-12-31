// @ts-check
/**
 * Scorer tablet shell. Shows the station, the match on the field, the link
 * state, and a line that says why entry is not open. `?preview=1` lays out
 * this station's entry from the season's scoring fields, as the scorer's
 * period cards, so the look can be checked on the tablet itself; nothing
 * entered there is saved or sent. Otherwise scorer.js runs entry, sending, and acknowledgment in
 * the same page, and this shell keeps the bar and the emergency band.
 *
 * URL settings: `station=<id>` (such as red1), `field=<id>`, `preview=1`.
 */

import { callStrip } from '../shared/call-desk.js';
import { fetchPublicState, followSeason, opens } from '../shared/client.js';
import { h } from '../shared/dom.js';
import { matchOnField, matchShort, matchTitle } from '../shared/model.js';
import { LINKED_STANDBY, SAYS, STRIP_WORDS } from '../shared/says.js';
import { emptyState, segmented, setBar, startTablet, yesNoControl } from '../shared/tablet.js';
import { cardTotal, clockAt, entryTotal, previewPaths, scorerCards, stripWho } from './cards.js';
import { load, save } from './entry.js';
import { PREVIEW_WORDS, SCORER_WORDS } from './words.js';

const params = new URLSearchParams(location.search);
const station = params.get('station');
const preview = params.get('preview') === '1';
const page = /** @type {HTMLElement} */ (document.getElementById('app'));
const actions = /** @type {HTMLElement} */ (document.getElementById('actions'));

/** @type {import('../shared/surface.js').Season} */
let season = { pack: null, profile: null };
let shownKey = '';

/**
 * One preview control, the same kinds the scorer enters with: Yes and No, the
 * pack's choices as a segmented control, or minus, count, plus. A tap changes
 * only this page.
 * @param {import('./cards.js').Row} row
 * @param {string} aria
 * @param {(value: unknown) => void} onSet
 */
function previewControl(row, aria, onSet) {
  if (row.kind === 'boolean') {
    const yn = yesNoControl((v) => {
      yn.set(v, true);
      onSet(v);
    }, aria);
    yn.set(false, true);
    return yn.el;
  }
  if (row.kind === 'choice') {
    const seg = segmented(row.choices, { value: row.choices.some((c) => c.value === 'none') ? 'none' : '', onChange: onSet });
    seg.setAttribute('aria-label', aria);
    return seg;
  }
  const min = row.min ?? 0;
  let n = min;
  const out = h('output', {}, String(n));
  const minus = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', 'aria-label': `One less: ${aria}` }, '\u2212'));
  const plus = /** @type {HTMLButtonElement} */ (h('button', { type: 'button', 'aria-label': `One more: ${aria}` }, '+'));
  const set = (/** @type {number} */ v) => {
    n = Math.max(min, row.max === null ? v : Math.min(v, row.max));
    out.textContent = String(n);
    minus.disabled = n <= min;
    plus.disabled = row.max !== null && n >= row.max;
    onSet(n);
  };
  minus.addEventListener('click', () => set(n - 1));
  plus.addEventListener('click', () => set(n + 1));
  minus.disabled = true;
  return h('span', { class: 'fs-count' }, minus, out, plus);
}

/**
 * This station's entry laid out from the season alone, in the scorer's own
 * look: the side strip, then one card per period with its subtotal. Values
 * stay on this page; the preview never posts.
 * @param {any} state
 * @param {import('../shared/model.js').MatchRecord | null} record
 * @param {import('../shared/model.js').SideLabel[]} labels
 */
function renderPreview(state, record, labels) {
  const pack = season.pack;
  const fields = /** @type {import('./cards.js').SeasonField[]} */ (/** @type {unknown} */ (pack?.scoringFields ?? []));
  const stations = pack?.stations ?? [];
  const side = station ? (/^(.*?)\d*$/.exec(station)?.[1] ?? station) : null;
  const sides = record ? record.match.sides.map((s) => ({ id: s.id, teams: [...s.teams] })) : (season.profile?.sides ?? []).map((s) => ({ id: s.id, teams: /** @type {string[]} */ ([]) }));
  const teams = state?.teams ?? {};
  const cards = scorerCards(previewPaths(fields, { side, stations }), { fields, periods: pack?.periods ?? [], sides, stations, labels, teams });
  /** @type {Record<string, unknown>} */
  const values = {};

  const who = stripWho({ side, sides, labels, teams, title: record ? matchTitle(record.match) : (pack?.gameName ?? '') });
  const total = h('span', { class: 'mono' }, '0');
  const strip = h(
    'div',
    { class: 'mstrip', 'data-side': side ?? '' },
    h('div', { class: 'who' }, who.label ? h('span', { class: 'tlabel' }, who.label) : null, h('b', {}, who.big), who.small ? h('span', {}, who.small) : null),
    h('div', { class: 'right' }, h('div', { class: 'when' }, h('span', { class: 'tlabel' }, STRIP_WORDS.pre), h('span', { class: 'mono' }, pack ? clockAt(pack, 0) : '0:00')), h('div', { class: 'total' }, h('span', { class: 'tlabel' }, SCORER_WORDS.yourEntry), total)),
  );
  /** @type {Array<{ card: import('./cards.js').Card, sum: HTMLElement }>} */
  const sums = [];
  const repaint = () => {
    for (const x of sums) x.sum.textContent = String(cardTotal(x.card, values));
    total.textContent = String(entryTotal(cards, values));
  };
  const sections = cards.map((card) => {
    const rows = card.rows.map((row) => {
      const aria = row.tag ? `${row.tag.big} ${row.label}` : row.label;
      const ctl = previewControl(row, aria, (v) => {
        values[row.path] = v;
        repaint();
      });
      return h(
        'div',
        { class: row.tag ? 'frow sided' : 'frow', 'data-mode': 'edit' },
        row.tag ? h('span', { class: 'side-tag' }, h('b', {}, row.tag.big), h('span', {}, row.tag.small)) : null,
        h('span', { class: 'fl' }, row.label, row.hint ? h('small', {}, row.hint) : null),
        h('span', { class: 'ctl' }, ctl),
      );
    });
    const sum = h('span', { class: 'sum' }, '0');
    sums.push({ card, sum });
    return h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('span', { class: 'ph' }, card.label), sum), h('div', { class: 'card-body' }, ...rows));
  });
  repaint();
  const note = h('p', { class: 'tb-note', role: 'note' }, `${SAYS.preview.what} ${SAYS.preview.todo}`);
  page.replaceChildren(note, sections.length ? h('section', { class: 'sc-match' }, strip, ...sections) : emptyState({ what: PREVIEW_WORDS.noFields, todo: '' }));
  actions.classList.remove('fs-hidden');
  /** @type {HTMLElement} */ (document.getElementById('hint')).textContent = PREVIEW_WORDS.sendingOff;
}

/** @type {any} */
let lastState = null;

/** Seasons counted by hand on pages drawn for them. */
const DRAWN = ['frc-2026-rebuilt', 'ftc-2026-27-biobuzz'];
let live = false;
/** Two fields and no crew: one scorer serves both, so the list that shows every open match. */
let list = load('list', false);
/** @param {any} state */
function openFor(state) {
  const pack = state.event?.seasonPackId ?? '';
  const now = (state.event?.fields?.length ?? 0) > 1 && !state.cards;
  save('list', now);
  // Opened from what was saved before the desk answered: the drawn page would count into either field's match.
  if (live && now !== list && DRAWN.includes(pack) && params.get('look') !== 'list') return location.reload();
  list = now;
  openLive(pack);
}
/** Opens entry: the drawn pages for a season that has them, else the list of values. @param {string} pack */
function openLive(pack) {
  if (live) return;
  live = true;
  save('pack', pack);
  if (DRAWN.includes(pack) && params.get('look') !== 'list' && !list) opens(import('./hand.js').then((m) => m.startHand()));
  else opens(import('./scorer.js'));
}

/** @param {any} state */
function paint(state) {
  lastState = state;
  if (!preview) openFor(state);
  const labels = season.profile?.sides ?? [];
  const record = matchOnField(state, params.get('field'));
  setBar({ ...(preview ? { station } : {}), match: record ? matchShort(record.match) : null, labels });
  // Live entry belongs to scorer.js, which draws the page itself.
  if (!preview) return;
  const linked = state.mode.fieldMode === 'linked';
  const key = `${linked}|${preview}|${season.pack?.packId ?? ''}|${record?.match.matchKey ?? ''}`;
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
  page.replaceChildren(emptyState(SAYS.tabletClosed));
}

// Without a season the shell stays, and the preview waits for it.
const takeSeason = followSeason((s) => {
  season = s;
  if (lastState) paint(lastState);
});
startTablet({
  onState: (state) => {
    paint(state);
    takeSeason(state);
  },
});
if (location.hash?.startsWith('#join=')) location.replace(`/s/ref/${location.hash}`);
else if (!preview) {
  callStrip(() => station ?? load('station', null));
  if (params.get('look') === 'list') openLive('');
  // A page that never hears from the desk still opens what was saved on it. With nothing saved it asks once, as only its live link may be missing.
  else setTimeout(async () => {
    const kept = load('pack', '');
    if (kept) return openLive(kept);
    const state = await fetchPublicState().catch(() => null);
    if (state) openFor(state);
    else openLive('');
  }, 4000);
}
