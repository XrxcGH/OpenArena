// @ts-check
/**
 * Small element builders the display surfaces share. Text always goes in as
 * text, never as markup, so a team name can never inject anything.
 */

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

/** The software credit for a venue footer. Hidden with `?credit=off`. */
export const CREDIT_LINE = 'Fieldside \u00b7 A Groundwork Robotics project';

/** @param {URLSearchParams} params */
export function groundworkCredit(params) {
  if (params.get('credit') === 'off') return null;
  return h('div', { class: 'gw-credit', role: 'img', 'aria-label': 'Fieldside, a Groundwork Robotics project' }, groundworkMark(), h('span', { class: 'gw-credit-line' }, CREDIT_LINE));
}

/** Wall time as "12:30 PM". @param {number} ms */
export function wallClock(ms) {
  return new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
}
