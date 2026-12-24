// @ts-check
/**
 * The alliance selection screen: roll call, every pick, and the finished
 * alliances. It covers the frame while selection is on and leaves the safety
 * plate and the reconnect band above it.
 */

import { CuePlayer } from '../shared/cues.js';
import { h, setText } from '../shared/dom.js';
import { clockSound, selectionOf, selectionPage } from './selection-view.js';

/** @typedef {import('./selection-view.js').SelectionPage} SelectionPage */

const SVG = 'http://www.w3.org/2000/svg';
/** Shapes on a 24 by 24 grid; `rise` is filled. */
const PATHS = /** @type {Record<string, string>} */ ({
  check: 'M4 13l5 5L20 6',
  clock: 'M12 3a9 9 0 1 0 .01 0M12 7v5l3.5 2.5',
  dots: 'M4.5 12h.01M12 12h.01M19.500 12h.01',
  dash: 'M7 12h10',
  down: 'M12 3v15M5.500 11.500L12 18l6.500-6.500',
  up: 'M12 20V5M5.500 11.500L12 5l6.500 6.500',
  rise: 'M12 3.500L22 20H2z',
  plus: 'M12 4v16M4 12h16',
});
const KEYS = { next: 'NEXT CAPTAIN', cap: 'CAPTAIN', no: 'SAID NO' };

/** @param {string} name */
function glyph(name) {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', `as-i g-${name}`);
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(SVG, 'path');
  path.setAttribute('d', PATHS[name] ?? '');
  svg.append(path);
  return svg;
}

/** @param {SelectionPage['rows'][number]['cells'][number]} c */
function cell(c) {
  switch (c.kind) {
    case 'team':
      return h('div', { class: 't' }, c.team, c.mark ? h('span', { class: 'mv' }, glyph(c.mark)) : null);
    case 'invited':
      return h('div', { class: 'e on iv' }, h('b', {}, c.team), h('small', {}, 'INVITED'));
    case 'next':
      return h('div', { class: 'e on' }, 'NEXT');
    case 'wait':
      return h('div', { class: 'e later' }, 'PICKS LATER');
    case 'none':
      return h('div', { class: 'e none' }, glyph('dash'));
    case 'picking':
      return h('div', { class: 'e on' }, glyph(c.glyph));
    default:
      return h('div', { class: 'e' });
  }
}

/** The numbers fill their tiles, whatever the number of teams. @param {SelectionPage} p @param {number} width */
function sizes(p, width) {
  const tile = (width - 44 - (p.cols - 1) * 10) / p.cols;
  const big = p.kind === 'backups' || p.kind === 'page' ? 58 : 42;
  // Past 50 teams the ranks go, so the numbers stay large enough to read.
  const ranks = p.teams.length <= 50;
  const font = Math.min(big, Math.floor((tile - (ranks ? (p.kind === 'page' ? 76 : 48) : 14)) / 3.5), Math.floor((690 / p.lines) * (ranks ? 0.62 : 0.72)));
  return { font, rank: Math.max(24, Math.round(font * 0.62)), ranks };
}

/** @param {SelectionPage} p */
function board(p) {
  const head = h(
    'div',
    { class: 'r hd' },
    h('div', {}),
    h('div', {}, 'CAPTAIN'),
    ...Array.from({ length: p.size - 1 }, (_, i) => h('div', { class: i + 1 === p.current ? 'cur' : undefined }, `PICK ${i + 1}`, p.done ? null : glyph(p.down[i] === false ? 'up' : 'down'))),
  );
  return h('section', { class: 'as-card as-board' }, head, ...p.rows.map((r) => h('div', { class: `r ${r.look}` }, h('div', { class: 'a' }, String(r.alliance)), ...r.cells.map(cell))));
}

/** @param {SelectionPage} p @param {number} width */
function side(p, width) {
  if (p.kind === 'picked') return h('section', { class: 'as-card as-list picked' }, glyph('check'), h('b', {}, 'ALL PICKED'));
  const z = sizes(p, width);
  const grid = h(
    'div',
    { class: 'g' },
    ...p.teams.map((t) => h('div', { class: `${t.look}${t.next ? ' nxc' : ''}` }, z.ranks ? h('small', {}, String(t.rank)) : null, h('span', {}, t.team))),
  );
  grid.style.gridTemplate = `repeat(${p.lines}, 1fr) / repeat(${p.cols}, minmax(0, 1fr))`;
  grid.style.setProperty('--f', `${z.font}px`);
  grid.style.setProperty('--r', `${z.rank}px`);
  return h('section', { class: `as-card as-list ${p.kind}` }, h('div', { class: 'hl' }, h('span', {}, p.head), ...p.keys.map((k) => h('span', { class: `key ${k}` }, KEYS[k]))), grid);
}

/** @param {SelectionPage['plate']} p */
function plate(p) {
  const bar = p.frac === undefined ? null : h('div', { class: 'br' }, h('i', {}));
  return h('div', { class: `as-plate ${p.look}${p.clock ? ' timed' : ''}` }, h('div', { class: 'to' }, p.check ? glyph('check') : null, p.top), p.clock ? h('div', { class: 'ck', role: 'timer' }, p.clock) : null, p.word ? h('div', { class: 'wd' }, p.word) : bar);
}

/** @type {HTMLElement | null} */
let root = null;
let drawn = '';
/** @type {number | null} */
let lastLeft = null;
/** @type {CuePlayer | null} */
let cues = null;

/** Laid out at 1920 by 1080 and scaled to the screen it is on. */
function fit() {
  if (!root) return;
  root.style.setProperty('--as-scale', String(Math.min(innerWidth / 1920, innerHeight / 1080)));
}

function open() {
  if (root) return root;
  root = h('div', { id: 'selection', class: 'as' }, h('div', { class: 'as-stage' }));
  document.body.append(root);
  addEventListener('resize', fit);
  fit();
  // A browser lets a page sound only after a tap, so any tap on this screen does it.
  cues = new CuePlayer();
  root.addEventListener('pointerdown', () => {
    if (cues && cues.state !== 'on') void cues.turnOn();
  });
  return root;
}

/**
 * Draws the selection when it is on.
 * @param {import('../shared/surface.js').SurfaceContext} ctx
 * @returns {boolean} True while this page holds the screen.
 */
export function renderSelection(ctx) {
  const s = selectionOf(ctx.state);
  if (!s) {
    hideSelection();
    return false;
  }
  const el = open();
  el.classList.remove('fs-hidden');
  const p = selectionPage(s, ctx.now());
  if (s.sound) {
    const due = clockSound(lastLeft, p.leftMs, s.warnSec);
    if (due) cues?.tone(due);
  }
  lastLeft = p.leftMs;

  const name = typeof ctx.state.event?.name === 'string' ? ctx.state.event.name : '';
  // The clock's own text and bar change on the drawn page; anything else draws it again.
  const key = JSON.stringify([{ ...p, leftMs: 0, plate: { ...p.plate, clock: Boolean(p.plate.clock), frac: p.plate.frac !== undefined } }, name]);
  const stage = /** @type {HTMLElement} */ (el.firstElementChild);
  if (key !== drawn) {
    drawn = key;
    const boardWidth = p.size === 2 ? 800 : p.size === 3 ? 1060 : p.teams.length > 50 ? 1100 : 1200;
    stage.style.setProperty('--board', `${boardWidth}px`);
    stage.style.setProperty('--size', String(p.size));
    stage.style.setProperty('--rows', String(p.rows.length));
    stage.replaceChildren(
      h('header', { class: 'as-head' }, h('h1', {}, p.title), h('div', {}, h('span', { class: 'ev' }, name), h('span', { class: 'brand' }, h('i', {}), 'OpenArena'))),
      board(p),
      side(p, 1800 - boardWidth),
      ...(p.kind === 'picked' ? [] : [plate(p.plate)]),
    );
  }
  const clock = /** @type {HTMLElement | null} */ (stage.querySelector('.ck'));
  if (clock && p.plate.clock) setText(clock, p.plate.clock);
  const bar = /** @type {HTMLElement | null} */ (stage.querySelector('.br i'));
  if (bar && p.plate.frac !== undefined) bar.style.width = `${(p.plate.frac * 100).toFixed(1)}%`;
  return true;
}

/** Another page has the screen. */
export function hideSelection() {
  lastLeft = null;
  root?.classList.add('fs-hidden');
}
