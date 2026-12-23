// @ts-check
/**
 * The icons of the scorer, referee, and head referee tablets, as data: a box
 * that fits each drawing, and its shapes. Class f is filled, the rest is a line.
 */

/** @typedef {{ w: number, box: string, turn?: true, shapes: Array<[string, Record<string, string>]> }} Shape */

/** @satisfies {Record<string, Shape>} */
const SHAPES = /** @type {const} */ ({
  ball: { w: 0.83, box: '2 0 20 24', shapes: [['circle', {class: 'f', cx: '12', cy: '12', r: '10'}], ['path', {class: 'w', d: 'M6.5 11a6 6 0 0 1 4.5-4.5'}]] },
  climb: { w: 0.52, box: '5.8 0 12.4 24', shapes: [['path', {d: 'M7 2v20M17 2v20M7 7h10M7 12h10M7 17h10'}]] },
  flag: { w: 0.64, box: '3.8 0.5 15.4 24', shapes: [['path', {d: 'M5 22V3h13l-3 5 3 5H5'}]] },
  check: { w: 0.77, box: '2.8 0 18.4 24', shapes: [['path', {d: 'M4 13l5 5L20 6'}]] },
  x: { w: 0.6, box: '4.8 0 14.4 24', shapes: [['path', {d: 'M6 6l12 12M18 6L6 18'}]] },
  dash: { w: 0.52, box: '5.8 0 12.4 24', shapes: [['path', {d: 'M7 12h10'}]] },
  minus: { w: 0.77, box: '2.8 0 18.4 24', shapes: [['path', {d: 'M4 12h16'}]] },
  list: { w: 0.77, box: '2.8 0 18.4 24', shapes: [['path', {d: 'M4 5h16M4 12h16M4 19h16'}]] },
  redo: { w: 0.76, box: '2.88 1.47 18.33 24', shapes: [['path', {d: 'M20 5v6h-6M19.5 11A8 8 0 1 0 20 15'}]] },
  clock: { w: 0.85, box: '1.8 0 20.4 24', shapes: [['circle', {cx: '12', cy: '12', r: '9'}], ['path', {d: 'M12 7v5l3.5 2.5'}]] },
  stop: { w: 0.89, box: '1.3 0 21.4 24', shapes: [['path', {d: 'M8 2.5h8l5.5 5.5v8L16 21.5H8L2.5 16V8z'}], ['path', {d: 'M12 7v6'}], ['circle', {class: 'f', cx: '12', cy: '16.6', r: '1.5'}]] },
  link: { w: 0.89, box: '1.3 0.64 21.4 24', shapes: [['path', {d: 'M2.5 9.5a14 14 0 0 1 19 0M6.5 14a8 8 0 0 1 11 0'}], ['circle', {class: 'f', cx: '12', cy: '18.5', r: '2.2'}]] },
  nolink: { w: 0.89, box: '1.3 0 21.4 24', shapes: [['path', {d: 'M2.5 9.5a14 14 0 0 1 19 0M6.5 14a8 8 0 0 1 11 0M4 21L20 3'}], ['circle', {class: 'f', cx: '12', cy: '18.5', r: '2.2'}]] },
  lock: { w: 0.68, box: '3.8 0 16.4 24', shapes: [['rect', {x: '5', y: '11', width: '14', height: '10', rx: '2'}], ['path', {d: 'M8 11V7a4 4 0 0 1 8 0v4'}]] },
  undo: { w: 0.73, box: '2.8 0.5 17.4 24', shapes: [['path', {d: 'M9 5L4 10l5 5M4 10h10a5 5 0 0 1 0 10h-3'}]] },
  pen: { w: 0.77, box: '2.8 0 18.4 24', shapes: [['path', {d: 'M4 20l1-4.5L16.5 4l3.5 3.5L8.5 19z'}]] },
  plus: { w: 0.77, box: '2.8 0 18.4 24', shapes: [['path', {d: 'M12 4v16M4 12h16'}]] },
  send: { w: 0.73, box: '2.8 0 17.4 24', shapes: [['path', {d: 'M4 12h15M13 6l6 6-6 6'}]] },
  talk: { w: 0.85, box: '1.8 0.25 20.4 24', shapes: [['path', {d: 'M3 4h18v12H11l-5 4.5V16H3z'}]] },
  warn: { w: 0.85, box: '1.8 0 20.4 24', shapes: [['circle', {cx: '12', cy: '12', r: '9'}], ['path', {d: 'M12 7v6'}], ['circle', {class: 'f', cx: '12', cy: '16.5', r: '1.5'}]] },
  back: { w: 0.43, box: '5.8 0 10.4 24', shapes: [['path', {d: 'M15 4l-8 8 8 8'}]] },
  ppl: { w: 0.93, box: '0.8 0.5 22.4 24', shapes: [['circle', {cx: '9', cy: '8', r: '4'}], ['path', {d: 'M2 21a7 7 0 0 1 14 0M16 4.5a4 4 0 0 1 0 7M18.5 15a7 7 0 0 1 3.5 6'}]] },
  swap: { w: 0.77, box: '2.8 0 18.4 24', shapes: [['path', {d: 'M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4'}]] },
  dnar: { w: 0.6, box: '4.8 -0.5 14.4 24', shapes: [['path', {d: 'M12 4v15M6 13l6 6 6-6'}]] },
  up: { w: 0.89, box: '1.3 0 21.35 24', shapes: [['path', {d: 'M2.5 10.5h4v10.5h-4z'}], ['path', {d: 'M6.5 11.5L11 3c1.9 0 3 1.3 3 3v3.5h5.2c1.5 0 2.5 1.2 2.2 2.7l-1.3 6.7c-.3 1.3-1.2 2.1-2.5 2.1H6.5'}]] },
  down: { w: 0.89, box: '1.35 0 21.35 24', turn: true, shapes: [['path', {d: 'M2.5 10.5h4v10.5h-4z'}], ['path', {d: 'M6.5 11.5L11 3c1.9 0 3 1.3 3 3v3.5h5.2c1.5 0 2.5 1.2 2.2 2.7l-1.3 6.7c-.3 1.3-1.2 2.1-2.5 2.1H6.5'}]] },
});

/** @typedef {keyof typeof SHAPES} CrewIcon */

const SVG = 'http://www.w3.org/2000/svg';

/** An icon in the color of the text beside it. The words carry the meaning, so a screen reader skips it. @param {CrewIcon} name */
export function icon(name) {
  const s = /** @type {Shape} */ (SHAPES[name]);
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('class', 'i');
  svg.setAttribute('viewBox', s.box);
  svg.setAttribute('style', `width:${s.w}em`);
  svg.setAttribute('aria-hidden', 'true');
  /** @type {Element} */
  let into = svg;
  if (s.turn) {
    into = document.createElementNS(SVG, 'g');
    into.setAttribute('transform', 'rotate(180 12 12)');
    svg.append(into);
  }
  for (const [tag, attrs] of s.shapes) {
    const el = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
    into.append(el);
  }
  return svg;
}
