/**
 * UI scale: 90, 100, 110, 125, and 150 percent by CSS zoom on <html>, with
 * Ctrl+=, Ctrl+-, and Ctrl+0. Ported from Kinetic (Apache-2.0, Copyright 2026
 * Eric Dean). Values follow the Groundwork product UI guide.
 */

import { createStore, readLS, useStore, writeLS } from './store.js';

export const UI_SCALES = [0.9, 1, 1.1, 1.25, 1.5] as const;
const KEY = 'openarena.uiScale';

/** The UI scale nearest to `z` (1 when `z` is not a finite number). */
export function nearestUiScale(z: number): number {
  if (typeof z !== 'number' || !Number.isFinite(z)) return 1;
  let best: number = UI_SCALES[0];
  for (const s of UI_SCALES) if (Math.abs(s - z) < Math.abs(best - z)) best = s;
  return best;
}

/** The next scale up (1), down (-1), or the nearest (0); clamps at both ends. */
export function stepUiScale(current: number, dir: -1 | 0 | 1): number {
  const z = typeof current === 'number' && Number.isFinite(current) ? current : 1;
  if (dir === 0) return nearestUiScale(z);
  const eps = 1e-6;
  if (dir > 0) {
    for (const s of UI_SCALES) if (s > z + eps) return s;
    return UI_SCALES[4];
  }
  for (let i = UI_SCALES.length - 1; i >= 0; i--) if (UI_SCALES[i]! < z - eps) return UI_SCALES[i]!;
  return UI_SCALES[0];
}

const scaleStore = createStore<number>(nearestUiScale(Number(readLS(KEY) ?? '1')));

function apply(scale: number): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('zoom', scale === 1 ? '' : String(scale));
  root.style.setProperty('--css-zoom', String(scale));
}

export function initUiScale(): void {
  apply(scaleStore.get());
}

export function setUiScale(scale: number): void {
  const s = nearestUiScale(scale);
  writeLS(KEY, String(s));
  scaleStore.set(s);
  apply(s);
}

export function useUiScale(): number {
  return useStore(scaleStore);
}

/** Viewport px per CSS px: menus divide pointer and rectangle positions by it. */
export function cssZoomFactor(): number {
  return scaleStore.get() || 1;
}
