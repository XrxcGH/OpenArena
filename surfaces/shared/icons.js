// @ts-check
/**
 * The glyphs the match surfaces draw: a small inline SVG set, never a font
 * fallback. The bundled mono font has no check or clock, and a system
 * fallback draws the check as a root sign. Each icon is stroked or filled in
 * currentColor, so it takes the color of the text beside it.
 */

const SVG = 'http://www.w3.org/2000/svg';

/** @typedef {'check' | 'clock' | 'x' | 'star' | 'dot' | 'up' | 'arrow' | 'bang' | 'lock' | 'equal'} IconName */

/** Shapes on a 24 by 24 grid: [tag, attributes]. Filled shapes say so; the rest are 2.6 strokes. */
/** @type {Record<IconName, Array<[string, Record<string, string>]>>} */
export const ICON_SHAPES = {
  check: [['polyline', { points: '4,12.5 9.5,18 20,6.5' }]],
  clock: [
    ['circle', { cx: '12', cy: '12', r: '9' }],
    ['polyline', { points: '12,7 12,12 15.5,14' }],
  ],
  x: [
    ['line', { x1: '6', y1: '6', x2: '18', y2: '18' }],
    ['line', { x1: '18', y1: '6', x2: '6', y2: '18' }],
  ],
  star: [['path', { d: 'M12 3.2l2.6 5.6 6.1.7-4.5 4.2 1.2 6-5.4-3-5.4 3 1.2-6-4.5-4.2 6.1-.7z', fill: 'currentColor', stroke: 'none' }]],
  dot: [['circle', { cx: '12', cy: '12', r: '6', fill: 'currentColor', stroke: 'none' }]],
  up: [['path', { d: 'M12 5l8 13H4z', fill: 'currentColor', stroke: 'none' }]],
  arrow: [
    ['line', { x1: '4', y1: '12', x2: '19', y2: '12' }],
    ['polyline', { points: '13,6 19,12 13,18' }],
  ],
  bang: [
    ['line', { x1: '12', y1: '4', x2: '12', y2: '14' }],
    ['circle', { cx: '12', cy: '19.5', r: '1.3', fill: 'currentColor', stroke: 'none' }],
  ],
  lock: [
    ['rect', { x: '5', y: '11', width: '14', height: '10', rx: '2' }],
    ['path', { d: 'M8 11V8a4 4 0 0 1 8 0v3' }],
  ],
  equal: [
    ['line', { x1: '5', y1: '9', x2: '19', y2: '9' }],
    ['line', { x1: '5', y1: '15', x2: '19', y2: '15' }],
  ],
};

/**
 * An icon as an inline SVG element with class `ic`, hidden from screen
 * readers (the word beside it carries the meaning).
 * @param {IconName} name
 * @returns {SVGSVGElement}
 */
export function icon(name) {
  const svg = /** @type {SVGSVGElement} */ (document.createElementNS(SVG, 'svg'));
  svg.setAttribute('class', 'ic');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2.6');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  for (const [tag, attrs] of ICON_SHAPES[name]) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    svg.append(el);
  }
  return svg;
}
