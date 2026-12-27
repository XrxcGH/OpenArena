// @ts-check
/**
 * The glyphs the match surfaces draw: a small inline SVG set, never a font
 * fallback. The bundled mono font has no check or clock, and a system
 * fallback draws the check as a root sign. Each icon is stroked or filled in
 * currentColor, so it takes the color of the text beside it.
 */

const SVG = 'http://www.w3.org/2000/svg';

/** @typedef {'check' | 'clock' | 'x' | 'star' | 'dot' | 'up' | 'arrow' | 'bang' | 'lock' | 'equal' | 'auto' | 'swap' | 'tele' | 'stop' | 'noscreen' | 'cup' | 'flag' | 'to' | 'down' | 'redo' | 'aim' | 'dash' | 'climb' | 'goal' | 'hive' | 'flower' | 'garden' | 'park' | 'dots' | 'plus' | 'arrowDown' | 'arrowUp'} IconName */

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
  // The board screens.
  auto: [['rect', { x: '4', y: '8', width: '16', height: '10', rx: '2' }], ['path', { d: 'M12 8V4M8 21h0M16 21h0' }], ['circle', { cx: '9', cy: '13', r: '1.6', fill: 'currentColor', stroke: 'none' }], ['circle', { cx: '15', cy: '13', r: '1.6', fill: 'currentColor', stroke: 'none' }], ['circle', { cx: '12', cy: '3.5', r: '1.7', fill: 'currentColor', stroke: 'none' }]],
  swap: [['path', { d: 'M4 8h14l-4-4M20 16H6l4 4' }]],
  tele: [['path', { d: 'M7 7h10a5 5 0 0 1 5 6l-.8 3.5a2.3 2.3 0 0 1-4 1L15 15H9l-2.2 2.5a2.3 2.3 0 0 1-4-1L2 13a5 5 0 0 1 5-6z' }], ['path', { d: 'M8 9.5v3M6.5 11h3' }], ['circle', { cx: '16', cy: '11', r: '1.4', fill: 'currentColor', stroke: 'none' }]],
  stop: [['path', { d: 'M8 2.5h8l5.5 5.5v8L16 21.5H8L2.5 16V8z' }], ['path', { d: 'M12 7v6' }], ['circle', { cx: '12', cy: '16.6', r: '1.5', fill: 'currentColor', stroke: 'none' }]],
  noscreen: [['path', { d: 'M9 5h12v11h-2M15 16H3V5h2M9 20.5h6M4 2l16 18' }]],
  cup: [['path', { d: 'M7 3h10v7a5 5 0 0 1-10 0z', fill: 'currentColor', stroke: 'none' }], ['path', { d: 'M7 5H3.5c0 4 1.5 6 4 6M17 5h3.5c0 4-1.5 6-4 6M12 15v4M8 20.5h8' }]],
  flag: [['path', { d: 'M5 22V3h13l-3 5 3 5H5' }]],
  to: [['path', { d: 'M4 12h15M13 6l6 6-6 6' }]],
  down: [['path', { d: 'M5 4v9h13M13 8l5 5-5 5' }]],
  redo: [['path', { d: 'M20 5v6h-6M19.5 11A8 8 0 1 0 20 15' }]],
  dash: [['path', { d: 'M7 12h10' }]],
  climb: [['path', { d: 'M7 2v20M17 2v20M7 7h10M7 12h10M7 17h10' }]],
  goal: [['circle', { cx: '12', cy: '4.5', r: '3', fill: 'currentColor', stroke: 'none' }], ['path', { d: 'M3 11h18l-3.5 10.5h-11z' }]],
  hive: [['path', { d: 'M12 2.5l8 4.7v9.6l-8 4.7-8-4.7V7.2z' }], ['path', { d: 'M8 13.5l3.5 3 4.5-6' }]],
  flower: [['circle', { cx: '12', cy: '8.5', r: '2.2', fill: 'currentColor', stroke: 'none' }], ['path', { d: 'M12 2.5a3 3 0 0 1 3 3 3 3 0 0 1 0 6 3 3 0 0 1-6 0 3 3 0 0 1 0-6 3 3 0 0 1 3-3zM12 14.5V22M12 21c3 0 5-1.5 5.5-4' }]],
  garden: [['path', { d: 'M3 21h18M12 21v-9M12 12c0-4 2.5-6.5 7-6.5 0 4-2.5 6.5-7 6.5zM12 15.5c0-3-2-5-6-5 0 3 2 5 6 5z' }]],
  park: [['rect', { x: '3.5', y: '3.5', width: '17', height: '17', rx: '2' }], ['path', { d: 'M9.5 17V7.5h3.5a3 3 0 0 1 0 6H9.5' }]],
  aim: [['path', { d: 'M12 3v15M5.5 11.5L12 18l6.5-6.5' }]],
  // Alliance selection.
  dots: [['path', { d: 'M4.5 12h.01M12 12h.01M19.5 12h.01', 'stroke-width': '5.2' }]],
  plus: [['path', { d: 'M12 4v16M4 12h16' }]],
  arrowDown: [['path', { d: 'M12 3v15M5.5 11.5L12 18l6.5-6.5' }]],
  arrowUp: [['path', { d: 'M12 20V5M5.5 11.5L12 5l6.5 6.5' }]],
};

/** The part of the grid a narrow glyph fills, so it stands close to its number. @type {Partial<Record<IconName, string>>} */
const TIGHT_BOX = { aim: '4.3 -1.5 15.4 24' };

/**
 * An icon as an inline SVG element with class `ic`, hidden from screen
 * readers (the word beside it carries the meaning).
 * @param {IconName} name
 * @returns {SVGSVGElement}
 */
export function icon(name) {
  const svg = /** @type {SVGSVGElement} */ (document.createElementNS(SVG, 'svg'));
  svg.setAttribute('class', 'ic');
  svg.dataset.icon = name;
  svg.setAttribute('viewBox', TIGHT_BOX[name] ?? '0 0 24 24');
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
