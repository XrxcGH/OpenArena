// @ts-check
/**
 * Draws the board screens' shared parts (board.css): the header, the two
 * alliance halves, the clock plate, the period bar, and the big bands. Each
 * renderer redraws only when its input changed, so a 4 Hz tick does not churn
 * the page. Text always goes in as text.
 */

import { AGAIN } from './board-view.js';
import { h, setFitText, setText } from './dom.js';
import { icon } from './icons.js';

/**
 * @typedef {import('./board-view.js').BoardSide} BoardSide
 * @typedef {import('./board-view.js').BoardTeam} BoardTeam
 * @typedef {import('./board-view.js').PlateView} PlateView
 * @typedef {import('./board-view.js').BarPart} BarPart
 * @typedef {import('./icons.js').IconName} IconName
 */

/** True when `el` already shows `input`; else remembers it. @param {HTMLElement} el @param {unknown} input */
export function same(el, input) {
  const key = JSON.stringify(input);
  if (el.dataset.key === key) return true;
  el.dataset.key = key;
  return false;
}

/** The sides in the order they stand on this screen, left to right. @template T @param {T[]} sides @returns {T[]} */
export function leftToRight(sides) {
  return document.documentElement.hasAttribute('data-reversed') ? [...sides].reverse() : sides;
}

/** Empty space beside each drawn digit in the display font, so a number can be centered by what the eye sees. */
const LEFT = [0.047, 0.094, 0.047, 0.031, 0.031, 0.031, 0.047, 0.047, 0.031, 0.031];
const RIGHT = [0.033, 0.033, 0.049, 0.033, 0.018, 0.033, 0.033, 0.033, 0.033, 0.033];
const FIRST = /** @type {Record<string, number>} */ ({ M: 0.071, Q: 0.041 });
const TIGHT = 0.02;

/**
 * A number or a match code moved so its drawn shape is in the middle, or
 * touches the edge.
 * @param {string | number} n
 * @param {'left' | 'right' | ''} [edge]
 * @param {number} [tight] How much closer than normal the page sets the digits, in em.
 */
export function ink(n, edge = '', tight = TIGHT) {
  const s = String(n);
  const l = FIRST[s[0] ?? ''] ?? LEFT[Number(s[0])] ?? 0;
  const r = (RIGHT[Number(s[s.length - 1])] ?? 0.033) - tight;
  const el = h('span', { class: 'ink' }, s);
  el.style.left = `${(edge === 'left' ? -l : edge === 'right' ? r : (r - l) / 2).toFixed(3)}em`;
  return el;
}

/** "2 - 0" with its hyphen drawn as wide as the dash of a score. @param {string} text @returns {Array<Node | string>} */
export const scoreText = (text) => text.split(/( - )/).map((x) => (x === ' - ' ? h('i', { class: 'to' }, x) : x));

/** A card mark. The letter says which card it is, never color alone. @param {'yellow' | 'red'} color */
export function cardMark(color) {
  return h('i', { class: 'cd', 'data-card': color, role: 'img', 'aria-label': `${color} card` }, h('b', {}, color === 'yellow' ? 'Y' : 'R'));
}

/**
 * A team number with its card. The number itself stands on yellow or a card stands beside it, as the program profile says.
 * @param {string} number
 * @param {'yellow' | 'red' | null} card
 */
export function teamNumber(number, card) {
  const ground = card === 'yellow' && document.documentElement.dataset.cardOn === 'number';
  return h('span', { class: 'tn', 'data-yellow': ground, 'aria-label': ground ? `${number}, yellow card` : undefined }, number, card && !ground ? cardMark(card) : null);
}

/** A card from this match, in words. @param {'yellow' | 'red'} color */
export function cardWord(color) {
  return h('i', { class: 'cw', 'data-card': color }, `${color.toUpperCase()} CARD`);
}

/** "RED ALLIANCE 2", with the alliance's card on its inner side, so the name stays over the team numbers. @param {BoardSide} side */
export function sideName(side) {
  return h('span', { class: 'lab side-alliance' }, h('span', {}, side.alliance === null ? side.word : `${side.word} ALLIANCE ${side.alliance}`), !side.card ? null : side.given ? cardWord(side.card) : cardMark(side.card));
}

/** The game pieces of a side: "58 FUEL". Gold while its goal counts, with an arrow on the inner side while it is active. @param {import('./board-view.js').PieceChip} p @param {boolean} right */
function pieceChip(p, right) {
  const count = [icon(p.icon), h('span', { class: 'n', 'data-one': String(p.count).startsWith('1') }, String(p.count)), h('span', { class: 'wd' }, p.word)];
  const aim = p.aim ? [icon('aim')] : [];
  return h('span', { class: 'goal', 'data-open': p.open, 'data-unknown': !p.known, 'data-word': p.word }, ...(right ? [...aim, ...count] : [...count, ...aim]));
}

/**
 * The header bar: the match, its round, a tag, then the event and the credit.
 * @param {{ title: HTMLElement, round: HTMLElement, tag: HTMLElement, event: HTMLElement }} els
 * @param {{ title: string, round?: string, tag?: { word: string, tone?: 'late' | 'ok', icon?: IconName } | null, event?: string }} head
 */
export function renderHead(els, head) {
  setText(els.title, head.title);
  if (!same(els.tag, head.tag ?? null)) els.tag.replaceChildren(...(head.tag?.icon ? [icon(head.tag.icon)] : []), head.tag?.word ?? '');
  els.tag.dataset.tone = head.tag?.tone ?? '';
  // A long event name, or the long name of a pit area, takes two smaller lines.
  // A match played again says so in a label of its own, as up next does.
  const round = head.round ?? '';
  const again = round.endsWith(AGAIN);
  if (!els.tag.previousElementSibling?.classList.contains('again')) els.tag.before(h('span', { class: 'tag again', 'data-tone': 'late' }));
  setText(/** @type {HTMLElement} */ (els.tag.previousElementSibling), again ? AGAIN : '');
  setFitText(els.round, again ? round.slice(0, -AGAIN.length).replace(/, $/, '') : round, 26);
  setFitText(els.event, head.event ?? '', 28);
}

/**
 * The clock plate. Its digits sit on the middle line of the board; the icon
 * hangs over them and the period under them. The sizes are in the drawing's
 * pixels; board.css scales them.
 * @param {HTMLElement} el
 * @param {PlateView} v
 * @param {{ w: number, h: number, p: number, cs?: number, gap?: number, bare?: boolean, chars?: number }} o `p` is the size of the period word; `bare` leaves out the icon; `chars` keeps room for that many letters, so two words have one size.
 */
export function renderPlate(el, v, o) {
  if (same(el, [v, o])) return;
  el.classList.add('plate');
  el.toggleAttribute('data-dark', v.dark);
  const gap = o.gap ?? 0.065;
  let f = Math.round(o.h * (o.cs ?? 0.42));
  // A code or a clock wider than the plate's middle steps down, so it never runs into the slanted ends.
  const chars = v.dead ? 4 : Math.max(v.clock.length, o.chars ?? 0);
  const room = o.w - o.h * 0.5;
  f = Math.min(f, Math.floor(room / Math.max(1, chars * 0.62)));
  // Beside a time a long word gets smaller, so both keep the space to the slanted ends that SHIFT 1 has. People look for the seconds: their box keeps its size, and gives up some only when the word is down to two thirds. A plate with small words keeps one size.
  const fits = Boolean(v.sec) && o.p > 26;
  // In heights of their letters: an I, a digit and a space are half as wide as the others.
  const word = [...v.per].reduce((w, c) => w + (/[I\d ]/.test(c) ? 0.36 : 0.722), 0.5);
  const box = v.sec.length * 0.62 + 0.37;
  const size = fits ? Math.min(o.p, Math.max(Math.ceil((o.p * 2) / 3), Math.floor((o.p * (6.72 - box)) / word))) : o.p;
  const p = Math.min(size, Math.floor(room / Math.max(1, (v.per.length + (v.sec ? v.sec.length + 1.6 : 0)) * 0.62)));
  // A lower box ends higher on the slant, where the plate is wider.
  const s = fits ? Math.max(p, Math.min(o.p, Math.floor((o.p * 8.28 - p * word) / (box + 1.56)))) : p;
  const top = o.bare ? -0.353 * f : -(0.36 * f + 0.195 * o.h);
  const bottom = !v.per || v.dead ? 0.353 * f : 0.36 * f + gap * o.h + (v.sec ? s * 1.14 : p * 0.853);
  const dy = !o.bare && !v.dead ? 0 : -(top + bottom) / 2;
  el.setAttribute('style', `--w: ${o.w}; --h: ${o.h}; --f: ${f}; --p: ${p}; --s: ${s}; --g: ${gap}; --dy: ${dy.toFixed(1)}`);
  const digits = v.dead ? h('span', { class: 'none', 'aria-label': 'No time' }, h('i', {}, '-'), h('b', {}, ':'), h('i', {}, '-'), h('i', {}, '-')) : /^\d:\d\d$/.test(v.clock) ? h('span', { 'data-one': v.clock.startsWith('1') }, v.clock) : ink(v.clock);
  el.replaceChildren(
    ...(o.bare ? [] : [h('div', { class: 'pic' }, icon(v.icon))]),
    h('div', { class: 'n clock-digits' }, digits),
    ...(v.per && !v.dead ? [h('div', { class: 'per' }, h('span', {}, v.per), v.sec ? h('b', {}, v.sec) : null)] : []),
  );
}

/**
 * The period bar. `off` is a screen with no link: no part is marked.
 * @param {HTMLElement} el
 * @param {BarPart[]} parts
 * @param {boolean} [off]
 */
export function renderBar(el, parts, off = false) {
  el.classList.add('seg');
  el.setAttribute('aria-hidden', 'true');
  el.toggleAttribute('data-off', off);
  // The fill moves every tick: the parts are drawn again only when one changes its state.
  if (!same(el, [parts.map((s) => [s.id, s.label, s.icon, s.flex, s.state, s.half]), off])) {
    el.replaceChildren(
      ...parts.map((s) => {
        const part = h('div', { 'data-state': off ? undefined : s.state, 'data-half': Boolean(s.half) }, !off && s.state === 'now' ? h('i', {}) : null, h('span', {}, s.icon ? icon(s.icon) : s.label), s.half ? h('span', {}, s.half) : null);
        // A short part keeps room for its word.
        part.style.flex = `${s.flex + 6} 0 0`;
        return part;
      }),
    );
  }
  if (off) return;
  parts.forEach((s, i) => {
    const fill = /** @type {HTMLElement | null | undefined} */ (el.children[i]?.querySelector('i'));
    const pct = `${(s.fill * 100).toFixed(2)}%`;
    if (fill && fill.style.width !== pct) fill.style.width = pct;
  });
}

/** A team that sits out: always on the inner side, beside the clock. @param {string} team @param {string} word */
export function outBox(team, word) {
  return h('span', { class: 'out' }, h('small', {}, word), h('span', {}, team));
}

/** @param {BoardTeam} t */
const teamNo = (t) => teamNumber(t.number, t.card);

/**
 * The two alliance halves of a live match, left to right.
 * @param {HTMLElement} el
 * @param {BoardSide[]} sides
 * @param {{ outWord: string, stale?: boolean }} opts `stale` greys them: the numbers are the last ones this screen knew.
 */
export function renderHalves(el, sides, opts) {
  const order = leftToRight(sides);
  el.classList.add('halves');
  el.toggleAttribute('data-stale', Boolean(opts.stale));
  if (same(el, [order, opts])) return;
  el.replaceChildren(
    ...order.map((side, i) => {
      const at = i ? 'right' : 'left';
      const wide = side.score !== null && String(side.score).length > 3;
      const out = side.out ? outBox(side.out, opts.outWord) : null;
      const teams = side.teams.map(teamNo);
      return h(
        'section',
        { class: 'half', 'data-side': side.id, 'data-at': at, 'aria-label': side.word },
        h('div', { class: 'sc' }, h('div', { class: 'side' }, sideName(side), side.pieces ? pieceChip(side.pieces, i > 0) : null), h('span', { class: 'n pts', 'data-wide': wide }, side.score === null ? '' : ink(side.score))),
        h('div', { class: 'tm n', 'data-count': String(side.teams.length + (out ? 1 : 0)) }, ...(i && out ? [out] : []), ...teams, ...(!i && out ? [out] : [])),
      );
    }),
  );
}

/** What the wide band says, by state. */
const ALARMS = { stop: { icon: /** @type {IconName} */ ('stop'), word: 'MATCH STOPPED' }, link: { icon: /** @type {IconName} */ ('noscreen'), word: 'SCREEN OFFLINE' } };

/** The wide band of a stop or a lost link, or nothing. @param {HTMLElement} el @param {'stop' | 'link' | ''} which @param {string} [second] */
export function renderAlarm(el, which, second = '') {
  el.classList.add('alarm');
  el.classList.toggle('fs-hidden', !which);
  el.dataset.kind = which;
  if (!which || same(el, [which, second])) return;
  el.replaceChildren(h('span', {}, icon(ALARMS[which].icon), ALARMS[which].word), ...(second ? [h('b', {}, second)] : []));
}

/**
 * A match's teams in one slanted or square bar: the alliance number in the
 * playoffs, then the team numbers, each with the card it carries, or the words
 * for a side not known yet.
 * @param {{ alliance: number | null, teams: string[], from?: string, card?: 'yellow' | 'red' | null, cards?: string[] }} side `card` is the alliance's, `cards` are the teams with a yellow one.
 */
export function lineCells(side) {
  if (!side.teams.length) return [h('span', { class: 'q' }, side.from ?? '')];
  return [side.alliance === null ? null : h('span', { class: 'an' }, String(side.alliance), side.card ? cardMark(side.card) : null), h('span', { class: 'tts', 'data-count': String(side.teams.length) }, ...side.teams.map((t) => (side.cards?.includes(t) ? teamNumber(t, 'yellow') : h('span', {}, t))))].filter((x) => x !== null);
}

const MARK = 'http://www.w3.org/2000/svg';

/** The software credit on the board: the mark and the name, at the end of the header. */
export function boardCredit() {
  const svg = document.createElementNS(MARK, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('aria-hidden', 'true');
  const corners = document.createElementNS(MARK, 'path');
  corners.setAttribute('d', 'M5 32V5h27M68 5h27v27M95 68v27H68M32 95H5V68');
  corners.setAttribute('fill', 'none');
  corners.setAttribute('stroke', 'currentColor');
  corners.setAttribute('stroke-width', '11');
  const dot = document.createElementNS(MARK, 'rect');
  for (const [k, v] of Object.entries({ x: '37', y: '37', width: '26', height: '26', fill: 'currentColor' })) dot.setAttribute(k, v);
  svg.append(corners, dot);
  return h('span', { class: 'brand' }, svg, h('span', {}, 'OpenArena'));
}
