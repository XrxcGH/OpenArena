// @ts-check
/**
 * The typed count box, for counts too large to tap (FRC FUEL, an alliance
 * score). It sits between the minus and plus buttons on the scorer tablet and
 * the head referee panel.
 *
 * - Shown only when the field has no max or a max of at least 100, so no FTC
 *   or fictional field changes (their counts stop at 99 or less).
 * - Commits on change, Enter, or blur, never on each keystroke.
 * - Both pages rebuild every control on a poll (2 s and 1 s). redraw() skips a
 *   rebuild while the box holds a number not yet committed, and puts the focus
 *   and caret back in the new box after a rebuild. A button marked with
 *   data-stays or data-repeat keeps the keyboard in the same way.
 */

export const TYPED_COUNT_AT = 100;

/** @param {{ max?: number | null }} info */
export function typedCount(info) {
  return info.max == null || info.max >= TYPED_COUNT_AT;
}

/**
 * A typed number, clamped to the field's limits. Anything that is not a whole
 * number keeps the previous value.
 * @param {string} text
 * @param {number} prev
 * @param {number | null | undefined} min
 * @param {number | null | undefined} max
 */
export function clampCount(text, prev, min, max) {
  const t = String(text).trim();
  if (!/^-?\d+$/.test(t)) return prev;
  let n = Number(t);
  const lo = min ?? 0;
  if (n < lo) n = lo;
  if (max != null && n > max) n = max;
  return n;
}

/**
 * @param {{ label: string, path: string, value: number, min: number | null, max: number | null, disabled: boolean, onCommit: (n: number) => void }} o
 * @returns {HTMLInputElement}
 */
export function countBox(o) {
  const box = document.createElement('input');
  box.type = 'text';
  box.className = 'fs-count-input';
  box.setAttribute('inputmode', 'numeric');
  box.setAttribute('pattern', '[0-9]*');
  box.setAttribute('autocomplete', 'off');
  box.setAttribute('aria-label', `Type a number: ${o.label}`);
  box.dataset.countPath = o.path;
  box.dataset.committed = String(o.value);
  box.value = String(o.value);
  box.disabled = o.disabled;
  const commit = () => {
    const n = clampCount(box.value, Number(box.dataset.committed), o.min, o.max);
    box.value = String(n);
    if (String(n) === box.dataset.committed) return;
    box.dataset.committed = String(n);
    o.onCommit(n);
  };
  box.addEventListener('change', commit);
  box.addEventListener('blur', commit);
  box.addEventListener('keydown', (e) => {
    if (/** @type {KeyboardEvent} */ (e).key !== 'Enter') return;
    e.preventDefault();
    commit();
  });
  // A tap selects the number, so typing replaces it.
  box.addEventListener('focus', () => box.select());
  return box;
}

/**
 * True while the focused element is a count box holding a number not yet committed.
 * @param {Element | null | undefined} active
 */
export function countHeld(active) {
  const box = /** @type {HTMLInputElement | null | undefined} */ (active);
  return Boolean(box && box.dataset && box.dataset.countPath !== undefined && box.value !== box.dataset.committed);
}

/**
 * @param {Element | null | undefined} active
 * @returns {{ path: string, start: number | null, end: number | null } | null}
 */
function focusMark(active) {
  const box = /** @type {HTMLInputElement | null | undefined} */ (active);
  if (!box || !box.dataset || box.dataset.countPath === undefined) return null;
  return { path: box.dataset.countPath, start: box.selectionStart, end: box.selectionEnd };
}

/** The button the keyboard is on, if it says that it is the same one after a rebuild. @param {Element | null | undefined} active */
function buttonMark(active) {
  if (!active?.matches?.('button:focus-visible')) return null;
  for (const name of ['data-stays', 'data-repeat']) if (active.hasAttribute(name)) return `button[${name}="${CSS.escape(active.getAttribute(name) ?? '')}"]`;
  return null;
}

/**
 * Rebuilds a page with draw(), unless a count box holds an uncommitted number.
 * Returns false when it skipped, so the caller draws again on its next poll.
 * @param {{ activeElement: Element | null }} doc
 * @param {{ querySelectorAll: (selector: string) => Iterable<Element> }} root
 * @param {() => void} draw
 */
export function redraw(doc, root, draw) {
  if (countHeld(doc.activeElement)) return false;
  const mark = focusMark(doc.activeElement);
  const button = buttonMark(doc.activeElement);
  draw();
  if (button) for (const el of root.querySelectorAll(button)) /** @type {HTMLElement} */ (el).focus({ preventScroll: true });
  if (!mark) return true;
  for (const el of root.querySelectorAll('input.fs-count-input')) {
    const box = /** @type {HTMLInputElement} */ (el);
    if (box.dataset.countPath !== mark.path) continue;
    if (doc.activeElement !== box) box.focus();
    try {
      if (mark.start !== null && mark.end !== null) box.setSelectionRange(mark.start, mark.end);
    } catch {
      // Not every input type keeps a caret.
    }
    break;
  }
  return true;
}
