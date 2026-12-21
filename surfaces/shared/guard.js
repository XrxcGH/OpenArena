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
