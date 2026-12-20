/**
 * Where the keyboard focus goes back to when a menu, dialog, or toast that
 * held it closes. Ported from Kinetic (Apache-2.0, Copyright 2026 Eric Dean).
 */

/** Popup menu element to the element that had the focus when it opened. */
export const menuOpeners = new WeakMap<Element, HTMLElement>();

/** The element to give the focus back to later, read now (during render). */
export function captureReturnFocus(): HTMLElement | null {
  if (typeof document === 'undefined') return null;
  const a = document.activeElement;
  if (!(a instanceof HTMLElement) || a === document.body) return null;
  const menu = a.closest('.menu');
  if (menu) return menuOpeners.get(menu) ?? null;
  return a;
}

export function canFocus(el: HTMLElement | null | undefined): el is HTMLElement {
  return !!el && el.isConnected && el.getClientRects().length > 0 && !(el as HTMLButtonElement).disabled;
}

/** Gives the focus back to `target`, else `fallback()`, else the page content. */
export function restoreFocus(target: HTMLElement | null, fallback?: () => HTMLElement | null | undefined): void {
  if (canFocus(target)) return target.focus({ preventScroll: true });
  const alt = fallback?.();
  if (canFocus(alt)) return alt.focus({ preventScroll: true });
  document.querySelector<HTMLElement>('main.page')?.focus({ preventScroll: true });
}

/** True when the focus is nowhere useful (on <body>, or inside `inside`, which is closing). */
export function focusIsLost(inside?: Element | null): boolean {
  const a = document.activeElement;
  return !a || a === document.body || (!!inside && inside.contains(a));
}
