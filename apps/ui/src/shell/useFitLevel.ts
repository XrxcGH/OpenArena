/**
 * Fits a one-line bar to its width by levels instead of clipping or wrapping:
 * level 0 shows everything, and each higher level is a more compact form the
 * component renders. After each render, while the bar's content is wider than
 * the bar, the level goes up one step; a new width or new content starts again
 * at 0. Media queries are not used because they cannot see the UI scale.
 * Ported from Kinetic (Apache-2.0, Copyright 2026 Eric Dean).
 */

import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';

/** True when the bar's in-flow parts reach past its content box. */
export function overflows(el: HTMLElement): boolean {
  if (el.scrollWidth > el.clientWidth + 1) return true;
  const box = el.getBoundingClientRect();
  if (!el.offsetWidth || box.width <= 0) return false;
  const z = box.width / el.offsetWidth;
  const s = getComputedStyle(el);
  const inLeft = box.left + (parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft)) * z;
  const inRight = box.right - (parseFloat(s.borderRightWidth) + parseFloat(s.paddingRight)) * z;
  for (const child of Array.from(el.children)) {
    const cs = getComputedStyle(child);
    if (cs.position === 'absolute' || cs.position === 'fixed' || cs.display === 'none') continue;
    const r = child.getBoundingClientRect();
    if (r.width > 0 && (r.right - inRight > 0.5 * z || inLeft - r.left > 0.5 * z)) return true;
  }
  return false;
}

export function useFitLevel(ref: RefObject<HTMLElement | null>, max: number, contentKey: string): number {
  const [level, setLevel] = useState(0);
  const [width, setWidth] = useState(0);

  useEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => setWidth(Math.round(el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);

  // A new width or new content: start from the full form.
  useLayoutEffect(() => {
    setLevel(0);
  }, [width, contentKey]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (el && level < max && overflows(el)) setLevel(level + 1);
  });

  return level;
}
