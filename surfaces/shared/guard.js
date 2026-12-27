// @ts-check
/**
 * Holds a page's rebuild while a finger is down or a text box has focus, so a
 * tap lands on the button it started on and a half-typed reason keeps its
 * keyboard. The rebuild that was skipped runs once the touch ends or the focus
 * leaves. No DOM types beyond what it reads; tests pass fake objects.
 */

/** Wait after a touch ends, so the click lands on the same button before any rebuild. */
export const SETTLE_MS = 60;

const TYPING = ['text', 'search', 'number', 'password', 'tel', 'email'];

/**
 * True for a box that takes typing. A select does not count, so choosing a match redraws at once.
 * @param {{ tagName?: string, type?: string } | null | undefined} el
 */
export function isTyping(el) {
  if (!el || !el.tagName) return false;
  if (el.tagName === 'TEXTAREA') return true;
  return el.tagName === 'INPUT' && TYPING.includes(String(el.type ?? 'text').toLowerCase());
}

/**
 * @typedef {{ addEventListener: (type: string, fn: () => void) => void }} Target
 * @param {Target & { contains: (el: any) => boolean }} root the page's root element
 * @param {Target & { activeElement: any }} doc the document
 * @param {() => void} redraw runs the rebuild that was held
 * @param {(fn: () => void, ms: number) => unknown} [later]
 * @returns {{ busy: () => boolean }}
 */
export function touchGuard(root, doc, redraw, later = setTimeout) {
  let down = false;
  let owed = false;
  const busy = () => {
    const active = doc.activeElement;
    if (down || (active && root.contains(active) && isTyping(active))) {
      owed = true;
      return true;
    }
    return false;
  };
  const settle = () => {
    if (!owed) return;
    if (busy()) return;
    owed = false;
    redraw();
  };
  root.addEventListener('pointerdown', () => {
    down = true;
  });
  for (const type of ['pointerup', 'pointercancel']) {
    doc.addEventListener(type, () => {
      down = false;
      later(settle, SETTLE_MS);
    });
  }
  root.addEventListener('focusout', () => {
    later(settle, SETTLE_MS);
  });
  return { busy };
}

/** A second tap this soon is the second half of a double tap. */
export const TWICE_MS = 600;
/** A finger lands this close to its last tap, in px. */
const NEAR_PX = 40;

/** On the steady clock, so a tablet that sets its clock back does not ignore taps for an hour. */
let shutUntil = 0;
/** Ignores every tap for a while, except STOP and EMERGENCY. @param {number} ms */
export function shut(ms) {
  shutUntil = Math.max(shutUntil, performance.now() + ms);
}
/** Whether a tap counts now. */
export const tapOk = () => performance.now() >= shutUntil;
/** For tests. */
export const openTaps = () => {
  shutUntil = 0;
};

/** @typedef {{ x: number, y: number, at: number, again: string }} Tap `again`: the counter it was on, or '' for every other button */

/**
 * Whether a tap is the second half of a double tap: on the same spot, soon after the last one. The same counter may count again,
 * and so may the counter beside it while the last one still stands where it was: the number keys on a phone are small.
 * @param {Tap | null} last @param {Tap} now @param {boolean} [stands]
 */
export function isDouble(last, now, stands = false) {
  if (!last || now.at - last.at >= TWICE_MS || Math.hypot(now.x - last.x, now.y - last.y) >= NEAR_PX) return false;
  return !(now.again && (now.again === last.again || (last.again && stands)));
}

/** Marks a button that counts, so quick taps on it all count. @template {HTMLElement} T @param {T} b @param {string} id the same after each drawing, and no other button's */
export function repeats(b, id) {
  b.setAttribute('data-repeat', id);
  return b;
}

/**
 * A question opens under the finger that asked for it, and a list moves up
 * under the finger that took a row away. So on every tablet page a double tap
 * is one tap, whatever it lands on. STOP and EMERGENCY always answer.
 * @param {Document} doc
 */
export function guardPresses(doc) {
  /** @type {Tap | null} */
  let last = null;
  doc.addEventListener('click', (e) => {
    const el = /** @type {Element | null} */ (/** @type {Element} */ (e.target)?.closest?.('button, .scrim'));
    if (!el) return;
    // When the finger tapped, not when a slow tablet got to it.
    const at = e.timeStamp || performance.now();
    let { clientX: x, clientY: y } = e;
    // A key on the keyboard has no spot: the middle of its button.
    if (e.detail === 0) {
      const r = el.getBoundingClientRect();
      x = r.left + r.width / 2;
      y = r.top + r.height / 2;
    }
    const now = { x, y, at, again: el.getAttribute('data-repeat') ?? '' };
    const stands = Boolean(last?.again) && doc.elementFromPoint(last?.x ?? 0, last?.y ?? 0)?.closest('[data-repeat]')?.getAttribute('data-repeat') === last?.again;
    const double = isDouble(last, now, stands);
    const ok = at >= shutUntil;
    // A tap that came too soon after the page moved did nothing, so the next one is no second half.
    if (double || ok) last = now;
    if (el.matches('.stm, .cs-call') || (!double && ok)) return;
    e.stopImmediatePropagation();
    e.preventDefault();
  }, true);
}
