/**
 * What is wrong with the text on the page in the browser, in words: a line
 * that is cut by its box, off the screen, or under another part. It measures
 * the letters themselves, so an empty line top or foot never counts.
 */
import type { Display } from './browser.js';

/** Names of teams may end in an ellipsis: the number beside them never does. So may a period name longer than any season has. */
const MAY_SHORTEN = '.plist .nm, .own .nick';
/** The desk's period rail leaves out a whole label that does not fit, and never shows half of one. */
const DROPS_WHOLE = '.mc-seg-l';

const CHECK = `(() => {
  const out = [];
  const looks = document.createElement('style');
  // Hit tests see every part that is drawn, and nothing that is faded out.
  looks.textContent = '* { pointer-events: auto !important } .panel:not([data-active]) { visibility: hidden !important }';
  document.head.append(looks);
  const pen = document.createElement('canvas').getContext('2d');
  const paints = (css) => css.backgroundImage !== 'none' || !/^(transparent|rgba\\(.*, 0\\))$/.test(css.backgroundColor);
  const over = (a, b) => Math.min(a.right, b.right) - Math.max(a.left, b.left) > 1 && Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 1;
  const inside = (a, b, by) => a.left >= b.left - by && a.right <= b.right + by && a.top >= b.top - by && a.bottom <= b.bottom + by;
  const part = (el) => { const e = el.closest('[id]'); return (e && e !== el ? '#' + e.id + ' ' : '') + (el.id ? '#' + el.id : el.className ? '.' + String(el.className.baseVal ?? el.className).split(' ').join('.') : el.tagName.toLowerCase()); };
  const lines = [];
  // The emergency plate covers the page on purpose.
  const plate = document.querySelector('#emergency:not(.fs-hidden)');
  // While the feed is down the band covers what is behind it, whole.
  const band = document.querySelector('#reconnect:not(.fs-hidden)');
  // Bars drawn with ::before or ::after, each where it lies on the page. A hit test only names the box that draws one.
  const bars = [];
  for (const host of (plate ?? document.body).querySelectorAll('*')) for (const which of ['::before', '::after']) {
    const c = getComputedStyle(host, which);
    // One with a negative z-index is the ground its own box draws under the text.
    if (c.content === 'none' || Number(c.zIndex) < 0 || !/absolute|fixed/.test(c.position) || !paints(c) || !host.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    let from = host;
    while (from && getComputedStyle(from).position === 'static') from = from.parentElement;
    const b = c.position === 'fixed' || !from ? { left: 0, top: 0 } : from.getBoundingClientRect();
    const left = b.left + (from?.clientLeft ?? 0) + parseFloat(c.left);
    const top = b.top + (from?.clientTop ?? 0) + parseFloat(c.top);
    bars.push({ host, box: { left, top, right: left + parseFloat(c.width), bottom: top + parseFloat(c.height) } });
  }
  const walk = document.createTreeWalker(plate ?? document.body, NodeFilter.SHOW_TEXT);
  for (let node = walk.nextNode(); node; node = walk.nextNode()) {
    const raw = node.data;
    const el = node.parentElement;
    if (!raw.trim() || el.closest('script, style, option') || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) continue;
    const css = getComputedStyle(el);
    const long = el.matches('.per span, .tper span, .seg span') && raw.length > 14;
    const text = css.textTransform === 'uppercase' ? raw.trim().toUpperCase() : raw.trim();
    pen.font = [css.fontStyle, css.fontWeight, css.fontSize, css.fontFamily].join(' ');
    const m = pen.measureText(text);
    const range = document.createRange();
    range.setStart(node, raw.length - raw.trimStart().length);
    range.setEnd(node, raw.trimEnd().length);
    const says = part(el) + ' "' + text.slice(0, 50) + '"';
    for (const r of range.getClientRects()) {
      if (r.width < 1) continue;
      const base = r.top + m.fontBoundingBoxAscent;
      const ink = { left: r.left, right: r.right - Math.max(0, parseFloat(css.letterSpacing) || 0), top: base - m.actualBoundingBoxAscent, bottom: base + m.actualBoundingBoxDescent };
      let cut = '';
      let gone = false;
      for (let a = el; a && a !== document.body; a = a.parentElement) {
        const c = getComputedStyle(a);
        if (c.overflowX === 'visible' && c.overflowY === 'visible') continue;
        const b = a.getBoundingClientRect();
        const box = { left: b.left + a.clientLeft, top: b.top + a.clientTop, right: b.right - a.clientLeft, bottom: b.bottom - a.clientTop };
        if (inside(ink, box, 1)) continue;
        if (a.closest(${JSON.stringify(DROPS_WHOLE)}) && !over(ink, box)) { gone = true; break; }
        if (!long && !el.closest(${JSON.stringify(MAY_SHORTEN)})) { cut = part(a); break; }
        for (const k of ['left', 'top']) ink[k] = Math.max(ink[k], box[k]);
        for (const k of ['right', 'bottom']) ink[k] = Math.min(ink[k], box[k]);
        // A line past the last one that is shown: nothing of it is drawn.
        if (ink.right <= ink.left || ink.bottom <= ink.top) { gone = true; break; }
      }
      if (cut) out.push(says + ' is cut by ' + cut);
      if (cut || gone || (band && !band.contains(el) && inside(ink, band.getBoundingClientRect(), 2))) continue;
      if (!inside(ink, { left: 0, top: 0, right: innerWidth, bottom: innerHeight }, 0.5)) { out.push(says + ' is off the screen'); continue; }
      const cover = new Set();
      for (const fx of [0.03, 0.25, 0.5, 0.75, 0.97]) for (const fy of [0.1, 0.5, 0.9]) {
        for (const e of document.elementsFromPoint(ink.left + fx * (ink.right - ink.left), ink.top + fy * (ink.bottom - ink.top))) {
          if (e === el || e.contains(el)) break;
          if (!el.contains(e) && (e instanceof SVGElement || paints(getComputedStyle(e)))) { cover.add(part(e)); break; }
        }
      }
      for (const bar of bars) if (over(ink, bar.box)) cover.add('the bar of ' + part(bar.host));
      if (cover.size) out.push(says + ' is under ' + [...cover].join(' and '));
      lines.push({ el, says, ink });
    }
  }
  lines.forEach((a, i) => lines.slice(i + 1).forEach((b) => { if (a.el !== b.el && over(a.ink, b.ink)) out.push(a.says + ' and ' + b.says + ' overlap'); }));
  looks.remove();
  return [...new Set(out)];
})()`;

/** Every line of text on the open page that a person could not read in full. */
export const textProblems = (page: Display) => page.run<string[]>(CHECK);

/** The words on the page's period bar that can be read in full. */
export const barNames = (page: Display) => page.run<string[]>(`[...document.querySelectorAll('#bar span, #strip-bar span')].filter((el) => el.checkVisibility()).map((el) => el.textContent).filter(Boolean)`);

/**
 * The period names a person can read in full on the page's rail. A rail may
 * leave a name out, so a test says which ones must be there.
 */
export const periodNames = (page: Display) =>
  page.run<string[]>(`[...document.querySelectorAll('.seg-l, .mc-seg-l')].filter((el) => {
    const word = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode();
    if (!word || !el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const range = document.createRange();
    range.selectNodeContents(word);
    const [a, b] = [range.getBoundingClientRect(), el.getBoundingClientRect()];
    return a.width > 0 && a.left >= b.left - 1 && a.right <= b.right + 1 && a.top >= b.top - 1 && a.bottom <= b.bottom + 1;
  }).map((el) => el.textContent)`);

/** The names each season's rail must show. FRC may leave out its 10 second "TELEOP, transition shift". */
export const PERIOD_NAMES: Record<string, string[]> = {
  'frc-2026-rebuilt': ['AUTO', 'SHIFT 1', 'SHIFT 2', 'SHIFT 3', 'SHIFT 4', 'END GAME'],
  'ftc-2026-27-biobuzz': ['AUTO', 'TELEOP', 'TELEOP, FLOWERS open'],
};
