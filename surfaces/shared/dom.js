// @ts-check
/**
 * Small element builders the display surfaces share. Text always goes in as
 * text, never as markup, so a team name can never inject anything.
 */

import { eventFormat, timeText } from './event-time.js';

/**
 * Makes an element.
 * @param {string} tag
 * @param {Record<string, string | boolean | undefined>} [attrs] `class`, `data-*`, `aria-*`, and the like. False and undefined are left off.
 * @param {...(Node | string | null | undefined | false)} children
 * @returns {HTMLElement}
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === false || v === undefined) continue;
    el.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    el.append(typeof c === 'string' ? document.createTextNode(c) : c);
  }
  return el;
}

/** Sets text only when it changed, so a 4 Hz tick does not churn the page. @param {HTMLElement} el @param {string} text */
export function setText(el, text) {
  if (el.textContent !== text) el.textContent = text;
}

/** Sets text and marks it `data-long` past `max` letters, so its style can step down a size or take two lines. @param {HTMLElement} el @param {string} text @param {number} max */
export function setFitText(el, text, max) {
  setText(el, text);
  el.toggleAttribute('data-long', text.length > max);
}

/**
 * Sets a line of mono type and its length in letters (--n), so its style can
 * size it to the room it has. Past `one` letters it may take two lines, and
 * --n is the longer of them.
 * @param {HTMLElement} el
 * @param {string} text
 * @param {number} [one]
 */
export function setMono(el, text, one = Infinity) {
  if (el.textContent === text && el.style.getPropertyValue('--n')) return;
  setText(el, text);
  const cuts = text.length > one ? [...text.matchAll(/ /g)].map((m) => Math.max(m.index, text.length - m.index - 1)) : [];
  el.style.setProperty('--n', String(Math.max(1, Math.min(text.length, ...cuts))));
}

const SVG = 'http://www.w3.org/2000/svg';

/** The Groundwork mark: the ground symbol, a stem over three bars, one color, butt caps. */
export function groundworkMark() {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('class', 'gw-mark');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  for (const d of ['M50,18 V46', 'M5,46 H95', 'M20,64 H80', 'M35,82 H65']) {
    const path = document.createElementNS(SVG, 'path');
    path.setAttribute('d', d);
    path.setAttribute('stroke', 'currentColor');
    path.setAttribute('stroke-width', '10');
    path.setAttribute('stroke-linecap', 'butt');
    path.setAttribute('fill', 'none');
    svg.append(path);
  }
  return svg;
}

/** The software credit line, product name first so it reads as software, not as who runs the event. */
export const CREDIT_LINE = 'OPENARENA \u00b7 A GROUNDWORK ROBOTICS PROJECT';

/** The name-only line standby screens carry instead of the mark and the caps line (the domain's STARTUP_CREDIT). */
export const STARTUP_CREDIT = 'OpenArena by Groundwork Robotics';

/**
 * Whether the credit shows: on unless the host turned it off (Setup >
 * Displays), and `?credit=off` turns it off on one screen.
 * @param {{ display?: { credit?: boolean } } | null} state
 * @param {URLSearchParams} params
 */
export function creditOn(state, params) {
  return Boolean(state) && state?.display?.credit !== false && params.get('credit') !== 'off';
}

/** The software credit: the Groundwork mark, then the line, in one color and never in a container. */
export function groundworkCredit() {
  return h('div', { class: 'gw-credit', role: 'img', 'aria-label': 'OpenArena, a Groundwork Robotics project' }, groundworkMark(), h('span', { class: 'gw-credit-line' }, CREDIT_LINE));
}

/**
 * Puts the credit in a slot, or takes it out, when the setting changes.
 * @param {HTMLElement} slot
 * @param {boolean} on
 * @param {() => HTMLElement} [make] What to draw; the board screens have a short one.
 */
export function syncCredit(slot, on, make = groundworkCredit) {
  const want = on ? 'on' : 'off';
  if (slot.dataset.credit === want) return;
  slot.dataset.credit = want;
  slot.replaceChildren(...(on ? [make()] : []));
}

/** Wall time as "12:30 PM". @param {number} ms */
export function wallClock(ms) {
  return timeText(ms);
}

/**
 * Wall time with no AM or PM, as "10:42", for tight venue rows where the
 * time of day is plain from the event. A 24-hour locale reads "14:42".
 * @param {number} ms
 */
export function shortClock(ms) {
  const parts = eventFormat([], { hour: 'numeric', minute: '2-digit' }).formatToParts(ms);
  const from = parts.findIndex((p) => p.type === 'hour');
  const to = parts.findIndex((p) => p.type === 'minute');
  return from >= 0 && to >= from ? parts.slice(from, to + 1).map((p) => p.value).join('') : wallClock(ms);
}
