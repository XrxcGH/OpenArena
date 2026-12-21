// @ts-check
/**
 * Pieces the venue surfaces share: alliance plates, the rankings board, and
 * the panel rotation for screens nobody operates.
 */

import { h } from './dom.js';

/**
 * Fills an alliance plate: the side word, its teams, and the score when there
 * is one. The plate's outer bar and the word carry the side; color is never
 * the only cue.
 * @param {HTMLElement} el
 * @param {import('./model.js').SideView} side
 * @param {{ showScore: boolean }} options
 */
export function renderPlate(el, side, options) {
  el.dataset.side = side.id;
  el.dataset.word = side.word;
  // Three teams a side (FRC) lay each team on one line, so the plate fits.
  el.dataset.teams = String(side.teams.length);
  const key = JSON.stringify([side, options.showScore]);
  if (el.dataset.key === key) return;
  el.dataset.key = key;
  const head = h('div', { class: 'side-head' }, h('span', { class: 'side-word' }, side.label), h('span', { class: 'verdict' }, side.word));
  const teams = side.teams.map((t) =>
    h('div', { class: 'team' }, h('span', { class: 'team-number' }, t.number), t.name ? h('span', { class: 'team-name' }, t.name) : null, t.surrogate ? h('span', { class: 'team-sub' }, 'Surrogate') : null),
  );
  const score = options.showScore && side.score !== null ? h('div', { class: 'score-row' }, h('span', { class: 'score' }, String(side.score))) : null;
  el.replaceChildren(head, ...teams, ...(score ? [score] : []));
}

/**
 * Fills a rankings table with one page of rows.
 * @param {HTMLTableElement} table
 * @param {Array<{ rank: number, team: string, name: string, score: string, record: string, matchesCounted: number }>} rows
 */
export function renderRankTable(table, rows) {
  const key = JSON.stringify(rows);
  if (table.dataset.key === key) return;
  table.dataset.key = key;
  const cols = h('colgroup', {}, h('col', { class: 'c-rank' }), h('col', { class: 'c-team' }), h('col', { class: 'c-name' }), h('col', { class: 'c-score' }), h('col', { class: 'c-record' }), h('col', { class: 'c-played' }));
  const head = h(
    'thead',
    {},
    h('tr', {}, h('th', { class: 'num', scope: 'col' }, 'Rank'), h('th', { class: 'num', scope: 'col' }, 'Team'), h('th', { scope: 'col' }, 'Name'), h('th', { class: 'num', scope: 'col' }, 'Score'), h('th', { class: 'num', scope: 'col' }, 'W-L-T'), h('th', { class: 'num', scope: 'col' }, 'Played')),
  );
  const body = h(
    'tbody',
    {},
    ...rows.map((r) =>
      h('tr', {}, h('td', { class: 'num' }, String(r.rank)), h('td', { class: 'num' }, r.team), h('td', { class: 'name' }, r.name), h('td', { class: 'num' }, r.score), h('td', { class: 'num' }, r.record), h('td', { class: 'num' }, String(r.matchesCounted))),
    ),
  );
  table.replaceChildren(cols, head, body);
}

/**
 * Turns through a list of panels, one every `dwellMs`. The list can change
 * between turns; the rotation keeps its place when it can.
 */
export class Rotator {
  /** @param {number} dwellMs */
  constructor(dwellMs) {
    this.dwellMs = dwellMs;
    /** @type {string[]} */
    this.list = [];
    this.index = 0;
    this.since = 0;
  }

  /**
   * The panel to show now.
   * @param {string[]} list
   * @param {number} nowMs
   */
  current(list, nowMs) {
    if (list.length === 0) {
      this.list = [];
      return null;
    }
    const was = this.list[this.index];
    if (list.join('|') !== this.list.join('|')) {
      const keep = was ? list.indexOf(was) : -1;
      this.list = list;
      this.index = keep >= 0 ? keep : 0;
      if (keep < 0) this.since = nowMs;
    }
    if (nowMs - this.since >= this.dwellMs) {
      this.index = (this.index + 1) % this.list.length;
      this.since = nowMs;
    }
    return this.list[this.index] ?? null;
  }
}

/**
 * Shows one panel and hides the rest.
 * @param {Record<string, HTMLElement>} panels
 * @param {string | null} active
 */
export function showPanel(panels, active) {
  for (const [id, el] of Object.entries(panels)) el.toggleAttribute('data-active', id === active);
}
