// @ts-check
/** Draws the playoff bracket (bracket-view.js) as boxes and lines on the board. */

import { cardMark, ink, same } from '../shared/board.js';
import { BOX } from '../shared/bracket-view.js';
import { h } from '../shared/dom.js';
import { icon } from '../shared/icons.js';

const SVG = 'http://www.w3.org/2000/svg';

/** Puts an element at a place on the 1920 by 1080 board. @param {HTMLElement} el @param {number} x @param {number} y @param {number} [w] @param {number} [height] */
function at(el, x, y, w, height) {
  el.style.left = `calc(${x} * var(--px))`;
  el.style.top = `calc(${y} * var(--px))`;
  if (w !== undefined) el.style.width = `calc(${w} * var(--px))`;
  if (height !== undefined) el.style.height = `calc(${height} * var(--px))`;
  return el;
}

/** @param {import('../shared/bracket-view.js').BracketBox['scores'][number]} s */
function scoreEl(s) {
  return h('span', { class: 'sco' }, h('span', { 'data-low': s.winner !== 'red' }, String(s.red)), h('span', { 'data-low': true }, '-'), h('span', { 'data-low': s.winner !== 'blue' }, String(s.blue)));
}

/** @param {import('../shared/bracket-view.js').BoxRow} row @param {'red' | 'blue'} side */
function rowEl(row, side) {
  return h(
    'div',
    { class: 'row', 'data-side': side, 'data-won': row.won, 'data-lost': row.lost },
    h('div', { class: 'no' }, row.alliance === null ? '' : String(row.alliance)),
    row.alliance === null ? h('div', { class: 'from' }, row.from) : h('div', { class: 'tms', 'data-count': String(row.teams.length) }, ...row.teams.map((t) => h('span', {}, t))),
    row.card ? cardMark('yellow') : null,
  );
}

/**
 * @param {HTMLElement} el
 * @param {import('../shared/bracket-view.js').BracketBoard} view
 */
export function renderBracket(el, view) {
  if (same(el, view)) return;
  const { layout } = view;
  // Finals alone (two alliances) are one box: the board draws it larger.
  el.toggleAttribute('data-single', !layout && view.boxes.length === 1);
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'wires');
  svg.setAttribute('viewBox', '0 0 1920 1080');
  svg.setAttribute('aria-hidden', 'true');
  for (const line of view.lines) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', line.d);
    path.setAttribute('data-tone', line.tone);
    svg.append(path);
  }
  const { champion } = view;
  el.replaceChildren(
    ...(layout ? [h('div', { class: 'rounds' }), h('div', { class: 'low' })] : []),
    svg,
    ...(layout ? layout.rounds.map((word, i) => at(h('div', { class: 'ab round' }, word), layout.x[i] ?? 0, 84, BOX.w, 40)) : []),
    ...(layout?.upper ? [at(h('div', { class: 'ab zone' }, 'UPPER', h('br'), 'BRACKET'), ...layout.upper, BOX.w, 100)] : []),
    ...(layout?.lower ? [at(h('div', { class: 'ab zone' }, 'LOWER', h('br'), 'BRACKET'), ...layout.lower, BOX.w, 100)] : []),
    ...view.boxes.map((b) =>
      at(
        h(
          'div',
          { class: 'mb', 'data-next': b.next, 'data-champion': b.champion },
          // Two finals: each has its own line over the box. So has the one still to play, after the score of the ones before it.
          ...(b.scores.length > 1 || b.more
            ? [
                ...b.scores.map((s, i) => at(h('div', { class: 'tt' }, h('span', {}, s.name), b.more && b.note ? h('span', { class: 'drop' }, b.note) : null, scoreEl(s)), 0, -(38 + 32 * (b.scores.length - 1 - i + (b.more ? 1 : 0))))),
                b.more ? h('div', { class: 'tt' }, h('span', { class: b.next ? 'tag' : undefined }, b.next ? `NEXT ${b.more}` : b.more)) : null,
              ]
            : [h('div', { class: 'tt' }, b.next ? h('span', { class: 'tag' }, `NEXT ${b.name}`) : h('span', {}, b.name), b.note ? h('span', { class: 'drop' }, b.note) : null, b.scores[0] ? scoreEl(b.scores[0]) : null)]),
          rowEl(b.red, 'red'),
          rowEl(b.blue, 'blue'),
        ),
        b.x,
        b.y - BOX.h,
      ),
    ),
    ...(champion
      ? [
          at(h('div', { class: 'ab stem' }), champion.x + BOX.w / 2 - 3, 470, 6, 168),
          at(h('div', { class: 'ab cupbar' }, icon('cup')), champion.x, 144, BOX.w, 90),
          at(h('div', { class: 'ab winner', 'data-side': champion.side }, h('span', {}, 'CHAMPIONS'), h('b', { class: 'n' }, ink(champion.alliance)), h('div', { class: 'ct n' }, ...champion.teams.map((t) => h('span', {}, t)))), champion.x, 234, BOX.w, 246),
        ]
      : view.cup !== null
        ? [at(h('div', { class: 'ab bigcup' }, icon('cup')), view.cup, 270, BOX.w, 260)]
        : []),
  );
}
