// @ts-check
/** The pictures of the crowd features, for the audience display and the pit. Styles in crowd.css. */

import { same } from './board.js';
import { h } from './dom.js';
import { icon } from './icons.js';

/** Seconds the list stands still at its top and at its end. */
const STILL_SEC = 3;
/** Rows that never scroll away. */
const TOP = 3;

/** A thank-you card. @param {HTMLElement} el @param {{ title: string, line: string } | null} card */
export function renderThanks(el, card) {
  if (same(el, card)) return;
  el.replaceChildren(...(card ? [h('b', { 'data-long': card.title.length > 12, 'data-longest': card.title.length > 15 }, card.title), ...(card.line ? [h('p', {}, card.line)] : [])] : []));
}

/** @param {HTMLElement} el @param {import('./crowd.js').TeamCard[]} cards @param {number} columns */
export function renderTeams(el, cards, columns) {
  if (same(el, [cards, columns])) return;
  const rows = 24 / columns;
  el.style.setProperty('--columns', String(columns));
  el.style.setProperty('--rows', String(rows));
  el.replaceChildren(
    ...cards.map((c) =>
      h(
        'div',
        { class: 'tc', 'data-side': c.side || undefined, 'data-now': c.now },
        h('b', { class: 'n' }, c.team),
        c.code
          ? h('div', {}, h('span', { class: 'mt', 'data-long': c.code.length > 4 }, c.code, h('small', {}, c.word)), h('span', { class: 'when', 'data-long': c.time.length > 8 }, c.about ? h('small', {}, 'ABOUT') : null, c.time))
          : h('div', { class: 'no' }, 'NO MORE MATCHES SCHEDULED'),
      ),
    ),
  );
}

/**
 * The full rankings in one pass: the top 3 stay, the rest goes up under them.
 * @param {HTMLElement} el
 * @param {Array<{ rank: number, team: string, score: string, record: string }>} rows
 * @param {{ from: number, ms: number, now: number, jump: boolean, word?: string }} pass `jump`: whole pages instead of a movement. `word`: the heading of the score.
 */
export function renderRoll(el, rows, { from, ms, now, jump, word = 'RP' }) {
  if (!same(el, [rows, word, from, ms, jump, innerWidth, el.clientHeight])) {
    const row = (/** @type {typeof rows[number]} */ r) => h('div', { class: 'rr' }, h('span', { class: 'rk' }, String(r.rank)), h('span', { class: 'tn' }, r.team), h('span', {}, r.score), h('span', {}, r.record));
    const list = h('div', { class: 'list' }, ...rows.slice(TOP).map(row));
    const box = h('div', { class: 'box' }, list);
    el.replaceChildren(h('div', { class: 'rr h' }, ...['RANK', 'TEAM', word, 'W-L-T'].map((t) => h('span', {}, t))), h('div', { class: 'top' }, ...rows.slice(0, TOP).map(row)), box);
    const far = Math.max(0, list.offsetHeight - box.clientHeight);
    if (far > 0 && !jump) {
      const still = Math.min(0.2, (STILL_SEC * 1000) / ms);
      const move = list.animate([{ transform: 'translateY(0)' }, { transform: 'translateY(0)', offset: still }, { transform: `translateY(${-far}px)`, offset: 1 - still }, { transform: `translateY(${-far}px)` }], { duration: ms, fill: 'both' });
      move.currentTime = Math.max(0, now - from);
    }
  }
  if (!jump) return;
  const box = /** @type {HTMLElement} */ (el.lastElementChild);
  const list = /** @type {HTMLElement} */ (box.firstElementChild);
  const each = /** @type {HTMLElement | null} */ (list.firstElementChild)?.offsetHeight ?? 0;
  if (!each) return;
  const page = Math.max(1, Math.floor(box.clientHeight / each));
  const count = Math.ceil((rows.length - TOP) / page);
  const at = Math.min(count - 1, Math.max(0, Math.floor(((now - from) / ms) * count)));
  list.style.transform = `translateY(${-Math.min(at * page * each, Math.max(0, list.offsetHeight - box.clientHeight))}px)`;
}

/** The first thing that comes, with its time. @param {HTMLElement} el @param {ReturnType<typeof import('./crowd.js').firstWords>} v */
export function renderFirst(el, v) {
  if (same(el, v)) return;
  el.replaceChildren(
    h('h2', { 'data-long': v.event.length > 28 }, v.event),
    h('div', { class: 'band' }, ...(v.time ? [h('b', { class: 'n', 'data-long': v.time.length > 5 }, v.about ? h('small', {}, 'ABOUT') : null, v.time)] : []), h('p', { 'data-alone': !v.time, 'data-long': !v.time && v.words.length > 28 }, v.words)),
  );
}

/** Best of the day: the highest score with its matches, and the biggest climb. @param {HTMLElement} el @param {NonNullable<ReturnType<typeof import('./crowd.js').bestView>>} v */
export function renderBest(el, v) {
  if (same(el, v)) return;
  el.toggleAttribute('data-one', !v.climb);
  el.replaceChildren(
    h('section', {}, h('h2', {}, icon('cup'), 'HIGHEST SCORE'), h('b', { class: 'n' }, v.score), h('div', { class: 'who' }, ...v.rows.map((r) => h('p', { class: 'n', 'data-side': r.side }, h('span', {}, r.code), h('span', { class: 'ts', 'data-many': r.teams.length > 3 }, ...r.teams.map((t) => h('i', {}, t)))))), h('small', {}, [v.more, v.note].filter(Boolean).join('  \u00b7  '))),
    ...(v.climb ? [h('section', {}, h('h2', {}, icon('up'), 'BIGGEST CLIMB'), h('b', { class: 'n' }, v.climb.team), h('div', { class: 'who' }, h('p', { class: 'up n' }, h('span', {}, icon('up'), v.climb.up), h('span', { class: 'ts' }, v.climb.ranks))), h('small', {}, ''))] : []),
  );
}
